// The shim's source, written to `~/.pi-agent-launcher/pi-bridge.mjs`: an MCP server over stdio that hands each
// JSON-RPC line to the bridge over HTTP with its terminal's key. Plain Node, no packages: any agent starts it as
// `<node> pi-bridge.mjs <block>` (or with REX_BLOCK set, as in every Rex terminal).

export const SHIM_SOURCE = `// pi-bridge: Pi Roam's agent bridge over stdio. Written by the agent-launcher plugin; edits are overwritten.
// Also, as "pi-bridge.mjs hook <event> <block> [agent]", an agent's hook: its turn starting, settling or waiting on a person
// told to Pi (agy, Claude Code and Codex run it as their hooks; Pi CLI's extension runs it on its events).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

const hooking = process.argv[2] === "hook";
// "-" (a hook shared by every terminal): the terminal it runs in, which Rex names in REX_BLOCK.
const given = hooking ? process.argv[4] : process.argv[2];
const block = (given && given !== "-" ? given : "") || process.env.REX_BLOCK || "";
const id = block.replace(/^block:/, "").replace(/[^A-Za-z0-9-]/g, "");
const root = join(homedir(), ".pi-agent-launcher");
const file = join(root, "keys", id + ".json");
const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const fail = (id, message) => write({ jsonrpc: "2.0", id, error: { code: -32001, message } });
const keyOf = () => {
	try {
		return JSON.parse(readFileSync(file, "utf8"));
	} catch {
		return undefined;
	}
};
// Only a Pi on this computer gets a key.
const local = (url) => {
	try {
		const { protocol, hostname } = new URL(url);
		return protocol === "http:" && ["127.0.0.1", "localhost", "[::1]", "::1"].includes(hostname);
	} catch {
		return false;
	}
};
const post = (key, body, signal) =>
	fetch(key.url, {
		method: "POST",
		redirect: "error",
		signal,
		headers: { "content-type": "application/json", accept: "application/json", authorization: "Bearer " + key.token },
		body,
	});

if (hooking) await hook(process.argv[3] ?? "", process.argv[5] || "agy");
else serve();

// The agents' hooks: what each event tells Pi, and the answer the agent waits for (given whatever happens, so a Pi away
// never holds a turn up). Claude Code's notifications count only when one asks for a person's answer.
async function hook(event, agent) {
	const states = { PreInvocation: "working", UserPromptSubmit: "working", agent_start: "working", Stop: "done", agent_settled: "done" };
	let input = "";
	await new Promise((resolve) => {
		process.stdin.on("data", (chunk) => (input += chunk)).on("end", resolve).on("error", resolve);
		setTimeout(resolve, 1500);
	});
	let payload = {};
	try {
		payload = JSON.parse(input) ?? {};
	} catch {}
	const asks = /permission_prompt|elicitation_dialog/.test(String(payload.notification_type ?? ""));
	const state = event === "Notification" ? (asks ? "needs_you" : undefined) : states[event];
	let told = false;
	const key = keyOf();
	if (key !== undefined && local(key.url) && state !== undefined) {
		// agy (conversationId) and Codex (session_id) tell their conversation too: what brings each terminal back with its own after Rex restarts.
		const said = typeof payload.conversationId === "string" ? payload.conversationId : payload.session_id;
		const conversation = typeof said === "string" ? { conversation: said } : {};
		const call = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "pi_status", arguments: { state, ...conversation } } };
		try {
			told = (await post(key, JSON.stringify(call), AbortSignal.timeout(5000))).ok;
		} catch {}
	}
	try {
		const folder = join(root, "hooks", id);
		mkdirSync(folder, { recursive: true });
		writeFileSync(join(folder, "last-hook.json"), JSON.stringify({ agent, event, state: state ?? null, told, at: Date.now() }));
	} catch {}
	// Antigravity reads an answer from every hook; the others take silence as "carry on".
	if (agent === "agy") write(event === "Stop" ? { decision: "" } : {});
	process.exit(0);
}

// Outside a terminal of Pi's (no key): a server with no tools, so an agent that has it configured everywhere starts fine.
function keyless(message, id) {
	if (id === null) return;
	if (message.method === "initialize")
		return write({ jsonrpc: "2.0", id, result: { protocolVersion: message.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "pi", version: "0.2.0" } } });
	if (message.method === "tools/list") return write({ jsonrpc: "2.0", id, result: { tools: [] } });
	if (message.method === "ping") return write({ jsonrpc: "2.0", id, result: {} });
	return fail(id, "This terminal is not one of Pi's: " + (block || "no REX_BLOCK"));
}

function serve() {
	let queue = Promise.resolve();
	createInterface({ input: process.stdin }).on("line", (line) => {
		if (line.trim() === "") return;
		queue = queue.then(async () => {
			let message;
			try {
				message = JSON.parse(line);
			} catch {
				return;
			}
			const id = Array.isArray(message) ? null : (message.id ?? null);
			const key = keyOf();
			if (key === undefined) return keyless(message, id);
			if (!local(key.url)) return id === null ? undefined : fail(id, "The key's address is not on this computer: " + key.url);
			try {
				const response = await post(key, line);
				if (response.status === 202) return;
				if (!response.ok) return id === null ? undefined : fail(id, "Pi refused the call (" + response.status + ")");
				const text = (await response.text()).trim();
				if (text !== "") process.stdout.write(text + "\\n");
			} catch (error) {
				if (id !== null) fail(id, "Pi is not reachable: " + (error?.message ?? error));
			}
		});
	});
}
`;

/** The Pi CLI's extension, written to `~/.pi-agent-launcher/pi-mcp.mjs`: `pi -e <it> --pi-roam-block <block>` adds the
 * shim as the MCP server `pi_roam` for that run only (Pi has no MCP config flag). */
export const PI_EXTENSION_SOURCE = `// pi-mcp: connects this Pi CLI run to Pi Roam's agent bridge. Written by the agent-launcher plugin; edits are overwritten.
// Its state goes as the other agents' does: its run starting and settling told through the bridge's hook mode.
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";

const SHIM = join(homedir(), ".pi-agent-launcher", "pi-bridge.mjs");

export default function (pi) {
	pi.registerFlag("pi-roam-block", { type: "string" });
	const block = () => pi.getFlag("pi-roam-block") || process.env.REX_BLOCK;
	// One after another, so a quick run's "done" never lands before its "working".
	let last = Promise.resolve();
	const tell = (event) => {
		const terminal = block();
		if (!terminal) return;
		last = last.then(
			() =>
				new Promise((resolve) => {
					const child = spawn(process.execPath, [SHIM, "hook", event, terminal, "pi"], { stdio: "ignore", windowsHide: true });
					child.on("exit", resolve).on("error", resolve);
				}),
		);
	};
	pi.on("session_start", () => {
		const terminal = block();
		if (!terminal) return;
		pi.registerMcpServer("pi_roam", { command: process.execPath, args: [SHIM, terminal] });
	});
	pi.on("agent_start", () => tell("agent_start"));
	pi.on("agent_settled", () => tell("agent_settled"));
}
`;
