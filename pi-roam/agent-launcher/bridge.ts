// The bridge: an MCP server (Streamable HTTP, `/x/tp.agent-launcher/mcp`) for the agents the launcher starts, so they
// can use Pi. Each terminal gets a key of its own, kept in a file of the person's home folder (bridge-files.ts); agents
// reach it through the stdio shim (`pi-bridge.mjs <block>`), so nothing is typed into the shell. Stateless: every
// request is answered alone.

import { randomUUID } from "node:crypto";
import {
	contribute,
	type FacetHost,
	type JsonValue,
	type PiRoamPrincipal,
	reportError,
	type SessionId,
} from "@earendil-works/pi-roam/v1";
import { WIDGET_BYTES_MAX } from "@earendil-works/pi-roam/v1/html-widgets";
import { Http, type HttpResponse, ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { SessionControl } from "@earendil-works/pi-roam/v1/sessions";
import { readChat } from "./bridge-chat.ts";
import { keepAgyEntry, PI_EXTENSION, SHIM, writeShim } from "./bridge-files.ts";
import { publishWidget, type WidgetInput, type WidgetOutput } from "./bridge-widget.ts";
import { agentLauncherPlugin } from "./plugin.ts";
import { isConversationId } from "./resume.ts";
import { toMain } from "./talk.ts";
import type { AgentState } from "./track.ts";
import { AgentWatch } from "./watch.ts";

export const MCP_PATH = agentLauncherPlugin.route("mcp");
const SERVER_NAME = "pi";
const PROTOCOL = "2025-06-18";

/** What an agent may tell, as the tool takes it, and the state each is. */
const STATES = { working: "working", needs_you: "needs", done: "done" } as const satisfies Record<string, AgentState>;

/** What the calling agent's terminal can do in Pi; each answers false once the key is no terminal's. */
export type Caller = {
	status(state: AgentState): Promise<boolean>;
	/** The agent's conversation, which brings it back after Rex restarts (agy's hooks send it with their state). */
	conversation(id: string): Promise<boolean>;
	tellMain(text: string): Promise<boolean>;
	/** The session's newest chat messages, oldest first; undefined once the key is no terminal's. */
	readChat(limit: number): Promise<readonly { author: string; text: string }[] | undefined>;
	/** Creates or updates an HTML widget in the session; undefined once the key is no terminal's. */
	widget(input: WidgetInput): Promise<WidgetOutput | undefined>;
};

type Args = Readonly<Record<string, unknown>>;
type Tool = {
	readonly description: string;
	readonly inputSchema: JsonValue;
	/** The answer's text, and whether it is an error. */
	run(args: Args, caller: Caller): Promise<readonly [string, boolean]>;
};

const GONE = ["This terminal is no longer Pi's.", true] as const;

/** The bridge's tools, by name. */
const TOOLS: Readonly<Record<string, Tool>> = {
	pi_status: {
		description:
			"Call this at the start and at the end of every task the person gives you, and whenever you wait for them: `working` when you start, `needs_you` when you wait for the person (a question, an approval), `done` when you finish. You run inside Pi Roam, which shows the person your state from this; without it they can't tell you are done.",
		inputSchema: {
			type: "object",
			properties: { state: { type: "string", enum: Object.keys(STATES) } },
			required: ["state"],
			additionalProperties: false,
		},
		run: async (args, caller) => {
			const state = STATES[args.state as keyof typeof STATES];
			if (state === undefined) return [`state must be one of ${Object.keys(STATES).join(", ")}`, true];
			// Not in the schema: only the launcher's hooks send it.
			if (isConversationId(args.conversation)) await caller.conversation(args.conversation);
			return (await caller.status(state)) ? [`Pi shows you as ${String(args.state)}.`, false] : GONE;
		},
	},
	pi_read_chat: {
		description:
			"Read the newest messages of the Pi Roam session your terminal belongs to: what the person and the session's main agent said (and the other agents' messages), oldest first. Use it to catch up on what was decided before you act.",
		inputSchema: {
			type: "object",
			properties: { limit: { type: "integer", minimum: 1, maximum: 50, description: "How many messages, 20 when left out." } },
			additionalProperties: false,
		},
		run: async (args, caller) => {
			const asked = typeof args.limit === "number" && Number.isInteger(args.limit) ? args.limit : 20;
			const lines = await caller.readChat(Math.min(50, Math.max(1, asked)));
			if (lines === undefined) return GONE;
			if (lines.length === 0) return ["The session's chat has no messages yet.", false];
			return [lines.map(({ author, text }) => `${author}: ${text}`).join("\n\n"), false];
		},
	},
	pi_tell_main: {
		description:
			"Send a message to the main agent of the Pi Roam session your terminal belongs to: to answer a message it sent you, report what you finished, or ask it for something. It reads it as a message from you and answers in your terminal.",
		inputSchema: {
			type: "object",
			properties: { text: { type: "string", minLength: 1, maxLength: 8000 } },
			required: ["text"],
			additionalProperties: false,
		},
		run: async (args, caller) => {
			const text = typeof args.text === "string" ? args.text.trim() : "";
			if (text === "") return ["text must not be empty", true];
			return (await caller.tellMain(text.slice(0, 8000))) ? ["Sent to Pi's main agent.", false] : GONE;
		},
	},
	pi_widget: {
		description:
			"Create or update an interactive HTML widget in your Pi Roam session and open it beside the chat/terminal (no LLM call needed). Pass `name` and full HTML `html` (inline CSS/JS; https CDN resources allowed) to create a new widget, or pass `widget` (id from an earlier call) and `html` to write a new version.",
		inputSchema: {
			type: "object",
			properties: {
				name: { type: "string", minLength: 1, maxLength: 200, description: "Widget title (required when creating a new widget)." },
				html: { type: "string", minLength: 1, maxLength: WIDGET_BYTES_MAX, description: "Complete HTML document." },
				widget: { type: "string", minLength: 1, maxLength: 120, description: "Existing widget id to update; omit to create a new widget." },
				open: { type: "boolean", description: "Open the widget beside the session (default true)." },
			},
			required: ["html"],
			additionalProperties: false,
		},
		run: async (args, caller) => {
			const html = typeof args.html === "string" ? args.html : "";
			if (html.trim() === "") return ["html must not be empty", true];
			if (Buffer.byteLength(html, "utf8") > WIDGET_BYTES_MAX) return ["html exceeds 2 MiB limit", true];
			const widget = typeof args.widget === "string" && args.widget.trim() !== "" ? args.widget.trim() : undefined;
			const name = typeof args.name === "string" && args.name.trim() !== "" ? args.name.trim().slice(0, 200) : undefined;
			if (widget === undefined && name === undefined) return ["name is required when creating a new widget", true];
			const open = typeof args.open === "boolean" ? args.open : true;
			try {
				const result = await caller.widget({ html, open, ...(name === undefined ? {} : { name }), ...(widget === undefined ? {} : { widget }) });
				if (result === undefined) return GONE;
				const shown = result.opened ? " and opened beside the session" : "";
				return [`Widget ${result.widget} (v${result.version}) saved${shown}.`, false];
			} catch (error) {
				return [`Widget failed: ${String((error as Error)?.message ?? error)}`, true];
			}
		},
	},
};

type Id = string | number | null;
type Rpc = { readonly id?: Id; readonly method?: unknown; readonly params?: unknown };

const reply = (id: Id, result: JsonValue): JsonValue => ({ jsonrpc: "2.0", id, result });
const failure = (id: Id, code: number, message: string): JsonValue => ({ jsonrpc: "2.0", id, error: { code, message } });

/** The answer to one JSON-RPC message, or undefined for a notification. */
export async function answer(rpc: Rpc | null, caller: Caller): Promise<JsonValue | undefined> {
	if (typeof rpc !== "object" || rpc === null || Array.isArray(rpc)) return failure(null, -32600, "invalid request");
	if (rpc.id === undefined || rpc.id === null) return undefined;
	const params = (typeof rpc.params === "object" && rpc.params !== null ? rpc.params : {}) as Args;
	switch (rpc.method) {
		case "initialize":
			return reply(rpc.id, {
				protocolVersion: typeof params.protocolVersion === "string" ? params.protocolVersion : PROTOCOL,
				capabilities: { tools: {} },
				serverInfo: { name: SERVER_NAME, version: "0.2.0" },
				instructions:
					"You run in a terminal inside a Pi Roam session. Call pi_status with `working` when you start a task, `needs_you` when you wait for the person, and `done` when you finish. pi_read_chat reads the session's chat. pi_widget creates or updates an interactive HTML widget in the session and opens it beside the chat. Messages from the session's main agent are typed into your terminal; answer one with pi_tell_main only when it needs a reply, never just to acknowledge.",
			});
		case "ping":
			return reply(rpc.id, {});
		case "tools/list":
			return reply(rpc.id, {
				tools: Object.entries(TOOLS).map(([name, { description, inputSchema }]) => ({ name, description, inputSchema })),
			});
		case "tools/call": {
			const tool = typeof params.name === "string" && Object.hasOwn(TOOLS, params.name) ? TOOLS[params.name] : undefined;
			if (tool === undefined) return failure(rpc.id, -32602, `no tool ${String(params.name)}`);
			const [text, isError] = await tool.run((params.arguments ?? {}) as Args, caller);
			return reply(rpc.id, { content: [{ type: "text", text }], isError });
		}
		default:
			return failure(rpc.id, -32601, `no method ${String(rpc.method)}`);
	}
}

/** Serves the bridge on `host`. */
export function serveBridge(host: FacetHost<PiRoamPrincipal>): void {
	contribute(host, agentLauncherPlugin.id("bridge"), (self) => {
		void writeShim()
			.then(() => keepAgyEntry(process.execPath, SHIM))
			.then((done) => {
				if (done === "unreadable") reportError("agent launcher: Antigravity's mcp_config.json is no JSON; the bridge is not in it", done);
			})
			.catch((error: unknown) => reportError("agent launcher: the bridge's files were not written", error));
		const watch = self.get(AgentWatch, {});
		const runtime = self.registry(ServerRuntime);
		const refuse: HttpResponse = { kind: "json", status: 401, value: failure(null, -32001, "no Pi terminal key") };
		self.contribute(Http, {
			routes: {
				// Public to Pi's sign-in: the caller is an agent, known by its terminal's key alone.
				[`POST ${MCP_PATH}`]: {
					public: true,
					handler: async (request, ctx) => {
						const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
						if (token === "" || !(await watch.holds({ token }, ctx)).held) return refuse;
						const body = (await request.json()) as Rpc | null | (Rpc | null)[];
						const caller: Caller = {
							status: async (state) => (await watch.told({ token, state }, ctx)).held,
							conversation: async (id) => (await watch.conversation({ token, id }, ctx)).held,
							tellMain: async (text) => {
								// The session and name are the key's, never the request's.
								const { terminal, session, name } = await watch.whose({ token }, ctx);
								if (session === "" || terminal === "") return false;
								const { deliver } = await watch.markSubagentDelivered({ terminal: terminal as never }, ctx);
								if (!deliver) return true;
								await runtime.value.host.root(
									async (root) =>
										(await root.get(SessionControl, { session: session as SessionId })).send(
											{
												text: toMain(name, text),
												author: { kind: "plugin", plugin: agentLauncherPlugin.name, name },
												requestId: randomUUID(),
											},
											root,
										),
									ctx,
								);
								return true;
							},
							readChat: async (limit) => {
								// The session is the key's, never the request's.
								const { session } = await watch.whose({ token }, ctx);
								return session === "" ? undefined : readChat(runtime, session as SessionId, limit, ctx);
							},
							widget: async (input) => {
								const { session } = await watch.whose({ token }, ctx);
								return session === "" ? undefined : publishWidget(runtime, session as SessionId, input, ctx);
							},
						};
						const answers = (
							await Promise.all((Array.isArray(body) ? body : [body]).map((rpc) => answer(rpc, caller)))
						).filter((each) => each !== undefined);
						if (answers.length === 0) return { kind: "html", body: "", status: 202 };
						return { kind: "json", value: Array.isArray(body) ? answers : answers[0] };
					},
				},
				// No stream from the server: a client asking for one is told so.
				[`GET ${MCP_PATH}`]: { public: true, handler: async () => ({ kind: "error", status: 405 }) },
			},
		});
	});
}

/** How the shim starts: Pi's own Node, the shim, the terminal. */
export type Stdio = { readonly command: string; readonly args: readonly string[] };
/** What a terminal's agent may have written for it: an MCP config file, its hooks' commands, Antigravity's hooks folder. */
export type Files = {
	config(agent: string, config: object): Promise<string>;
	hooks(agent: string, events: readonly string[], form?: "direct" | "shared"): Promise<Record<string, string>>;
	agyHooks(): Promise<string>;
};

/** Each agent's state comes from its own hooks, not from its model choosing to call pi_status. */
const CLAUDE_EVENTS = ["UserPromptSubmit", "Stop", "Notification"] as const;
const CODEX_EVENTS = ["UserPromptSubmit", "Stop"] as const;
const HOOK_TIMEOUT = 30;

/** A shell word in single quotes: the same in PowerShell, bash, zsh and fish (paths hold no quote). */
const quoted = (text: string) => {
	if (text.includes("'")) throw new Error(`agent launcher: ${text} holds a quote, which the shells can't take`);
	return `'${text}'`;
};
const slashed = (path: string) => path.replaceAll("\\", "/");

/** The agents that take an MCP server for one run: what goes after their program, by program. */
const CONNECT: Readonly<Record<string, (shim: Stdio, files: Files) => Promise<string>>> = {
	// Its MCP server is the kept entry (keepAgyEntry); its hooks are in a folder of their own.
	agy: async (_shim, files) => ` --add-dir ${quoted(await files.agyHooks())}`,
	claude: async (shim, files) => {
		const commands = await files.hooks("claude", CLAUDE_EVENTS, "direct");
		const hooks = Object.fromEntries(
			Object.entries(commands).map(([event, command]) => [event, [{ hooks: [{ type: "command", command, timeout: HOOK_TIMEOUT }] }]]),
		);
		const mcp = await files.config("claude", { mcpServers: { [SERVER_NAME]: { type: "stdio", ...shim } } });
		return ` --mcp-config ${quoted(mcp)} --settings ${quoted(await files.config("claude-settings", { hooks }))}`;
	},
	// Pi has no MCP config flag: its extension adds the shim for the run, and tells its events.
	pi: async (shim) => ` -e ${quoted(slashed(PI_EXTENSION))} --pi-roam-block ${quoted(shim.args[1] ?? "")}`,
	codex: async (shim, files) => {
		const commands = await files.hooks("codex", CODEX_EVENTS, "shared");
		return [
			`mcp_servers.${SERVER_NAME}.command=${JSON.stringify(slashed(shim.command))}`,
			`mcp_servers.${SERVER_NAME}.args=${JSON.stringify(shim.args.map(slashed))}`,
			...Object.entries(commands).map(
				([event, command]) => `hooks.${event}=[{hooks=[{type="command",command=${JSON.stringify(command)},timeout=${HOOK_TIMEOUT}}]}]`,
			),
		]
			.map((setting) => ` -c ${quoted(setting)}`)
			.join("");
	},
};

/** Where the bridge is reached on this computer, Pi listening at `at`; none while it does not listen. */
export function bridgeUrl(at: { readonly host: string; readonly port: number } | undefined): string | undefined {
	if (at === undefined) return undefined;
	const host = at.host === "0.0.0.0" || at.host === "::" || at.host === "" ? "127.0.0.1" : at.host;
	return `http://${host.includes(":") ? `[${host}]` : host}:${at.port}${MCP_PATH}`;
}

/** `command` with what connects its agent to the bridge through `shim`, if the agent takes it for one run. */
export async function connected(command: string, shim: Stdio, files: Files): Promise<string> {
	const [program = "", ...rest] = command.trim().split(/(\s+)/);
	const extra = (await CONNECT[program]?.(shim, files)) ?? "";
	return [program, extra, ...rest].join("");
}
