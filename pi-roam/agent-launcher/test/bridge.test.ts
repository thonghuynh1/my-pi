// The bridge: its MCP answers, and the command lines that connect an agent to it.
import assert from "node:assert/strict";
import { it } from "node:test";
import { answer, bridgeUrl, type Caller, connected } from "../bridge.ts";
import type { AgentState } from "../track.ts";

const URL = "http://127.0.0.1:8799/x/tp.agent-launcher/mcp";
const told: AgentState[] = [];
const toldMain: string[] = [];
const conversations: string[] = [];
const widgets: { name?: string; html: string; widget?: string; open: boolean }[] = [];
const tell: Caller = {
	status: async (state) => {
		told.push(state);
		return true;
	},
	tellMain: async (text) => {
		toldMain.push(text);
		return true;
	},
	readChat: async (limit) => [{ author: "Me", text: `read ${limit}` }],
	conversation: async (id) => {
		conversations.push(id);
		return true;
	},
	widget: async (input) => {
		widgets.push(input);
		return { widget: input.widget ?? "w-1", version: input.widget ? 2 : 1, opened: input.open };
	},
};

it("answers initialize with the client's protocol and lists pi_status", async () => {
	const init = (await answer({ id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } }, tell)) as {
		result: { protocolVersion: string; capabilities: object };
	};
	assert.equal(init.result.protocolVersion, "2025-03-26");
	assert.deepEqual(init.result.capabilities, { tools: {} });
	const list = (await answer({ id: 2, method: "tools/list" }, tell)) as { result: { tools: { name: string }[] } };
	assert.deepEqual(
		list.result.tools.map((tool) => tool.name),
		["pi_status", "pi_read_chat", "pi_tell_main", "pi_widget"],
	);
	assert.equal(await answer({ method: "notifications/initialized" }, tell), undefined);
});

it("tells the state a pi_status call names, and refuses one it does not know", async () => {
	told.length = 0;
	const call = (state: string) =>
		answer({ id: 3, method: "tools/call", params: { name: "pi_status", arguments: { state } } }, tell) as Promise<{
			result: { isError: boolean };
		}>;
	assert.equal((await call("needs_you")).result.isError, false);
	assert.equal((await call("done")).result.isError, false);
	assert.equal((await call("sleeping")).result.isError, true);
	assert.deepEqual(told, ["needs", "done"]);
	const gone = (await answer(
		{ id: 4, method: "tools/call", params: { name: "pi_status", arguments: { state: "working" } } },
		{
			status: async () => false,
			tellMain: async () => false,
			readChat: async () => undefined,
			conversation: async () => false,
			widget: async () => undefined,
		},
	)) as { result: { isError: boolean } };
	assert.equal(gone.result.isError, true);
});

it("starts claude and codex with the shim as their MCP server, and types nothing else", async () => {
	const shim = { command: "C:\\Pi\\node.exe", args: ["C:\\Users\\me\\.pi-agent-launcher\\pi-bridge.mjs", "block:01ab"] };
	const written: [string, object][] = [];
	const config = {
		config: async (agent: string, value: object) => {
			written.push([agent, value]);
			return `/home/me/.pi-agent-launcher/configs/01ab.${agent}.json`;
		},
		hooks: async (agent: string, events: readonly string[], form?: string) =>
			Object.fromEntries(events.map((event) => [event, `${form ?? "wrapper"} ${agent} ${event}`])),
		agyHooks: async () => "/home/me/.pi-agent-launcher/hooks/01ab",
	};
	assert.equal(
		await connected("codex resume --last", shim, config),
		`codex -c 'mcp_servers.pi.command="C:/Pi/node.exe"' -c 'mcp_servers.pi.args=["C:/Users/me/.pi-agent-launcher/pi-bridge.mjs","block:01ab"]'` +
			` -c 'hooks.UserPromptSubmit=[{hooks=[{type="command",command="shared codex UserPromptSubmit",timeout=30}]}]'` +
			` -c 'hooks.Stop=[{hooks=[{type="command",command="shared codex Stop",timeout=30}]}]' resume --last`,
	);
	assert.equal(
		await connected("claude --continue", shim, config),
		"claude --mcp-config '/home/me/.pi-agent-launcher/configs/01ab.claude.json' --settings '/home/me/.pi-agent-launcher/configs/01ab.claude-settings.json' --continue",
	);
	assert.deepEqual(written[0], ["claude", { mcpServers: { pi: { type: "stdio", ...shim } } }]);
	const settings = written[1]?.[1] as { hooks: Record<string, unknown> };
	assert.deepEqual(Object.keys(settings.hooks), ["UserPromptSubmit", "Stop", "Notification"]);
	assert.deepEqual(settings.hooks.Stop, [{ hooks: [{ type: "command", command: "direct claude Stop", timeout: 30 }] }]);
	assert.match(
		await connected("pi --continue", shim, config),
		/^pi -e '[^']+\/\.pi-agent-launcher\/pi-mcp\.mjs' --pi-roam-block 'block:01ab' --continue$/,
	);
	assert.equal(await connected("agy --continue", shim, config), "agy --add-dir '/home/me/.pi-agent-launcher/hooks/01ab' --continue");
	assert.equal(await connected("", shim, config), "");
});

it("reaches a Pi listening on every address through the loopback", () => {
	assert.equal(bridgeUrl({ host: "0.0.0.0", port: 8799 }), URL);
	assert.equal(bridgeUrl({ host: "::1", port: 8799 }), "http://[::1]:8799/x/tp.agent-launcher/mcp");
	assert.equal(bridgeUrl(undefined), undefined);
});

it("keeps a state the agent told over what its screen shows, until it is gone", async () => {
	const { Track } = await import("../track.ts");
	const track = new Track();
	track.take("working");
	track.told("needs");
	for (const found of ["idle", "idle", "idle"] as const) assert.equal(track.take(found), undefined);
	assert.equal(track.state, "needs");
	track.told("done");
	assert.equal(track.state, "done");
	assert.equal(track.take("shell"), undefined);
	assert.equal(track.take("shell"), "gone");
});

it("hands an agent's message to the session's main agent, and refuses an empty one", async () => {
	toldMain.length = 0;
	const call = (text: unknown) =>
		answer({ id: 5, method: "tools/call", params: { name: "pi_tell_main", arguments: { text } } }, tell) as Promise<{
			result: { isError: boolean };
		}>;
	assert.equal((await call("  tests pass  ")).result.isError, false);
	assert.equal((await call("   ")).result.isError, true);
	assert.equal((await call(7)).result.isError, true);
	assert.deepEqual(toldMain, ["tests pass"]);
});

it("tells both sides to answer only when a reply is needed, so two agents don't ping-pong", async () => {
	const { fromMain, toMain } = await import("../talk.ts");
	assert.match(fromMain("hi"), /^\[Message from Pi's main agent\] hi\n.*pi_tell_main.*only if/);
	assert.match(toMain("Codex", "done"), /^done\n\n.*rex_agents__send to "Codex".*only if.*never just to acknowledge/);
});

it("answers malformed calls with errors, and knows no tool by an inherited name", async () => {
	assert.equal(((await answer(null, tell)) as { error: { code: number } }).error.code, -32600);
	const inherited = (await answer({ id: 6, method: "tools/call", params: { name: "toString" } }, tell)) as { error: { code: number } };
	assert.equal(inherited.error.code, -32602);
});

it("refuses a path the shells can't quote, so the agent starts unconnected", async () => {
	const shim = { command: "/home/o'neil/node", args: ["/home/o'neil/.pi-agent-launcher/pi-bridge.mjs", "block:01ab"] };
	await assert.rejects(connected("codex", shim, { config: async () => "x", hooks: async () => ({}), agyHooks: async () => "x" }), /quote/);
});

it("reads the session's chat for the agent, 20 messages unless it asks, never more than 50", async () => {
	const call = (args: object) =>
		answer({ id: 7, method: "tools/call", params: { name: "pi_read_chat", arguments: args } }, tell) as Promise<{
			result: { content: { text: string }[] };
		}>;
	assert.equal((await call({})).result.content[0]?.text, "Me: read 20");
	assert.equal((await call({ limit: 500 })).result.content[0]?.text, "Me: read 50");
});

it("cuts a long chat to fit one answer, keeping the newest messages", async () => {
	const { fit } = await import("../bridge-chat.ts");
	const long = Array.from({ length: 30 }, (_, i) => ({ author: "A", text: `${i}`.padEnd(3000, "x") }));
	const kept = fit(long);
	assert.equal(kept.at(-1)?.text.startsWith("29"), true);
	assert.ok(kept.every((line) => line.text.length <= 2001));
	assert.ok(kept.reduce((sum, line) => sum + line.text.length, 0) <= 24_000);
});

it("reads an agent's message in the chat without the how-to-answer line added for the main agent", async () => {
	const { toMain, withoutHint } = await import("../talk.ts");
	assert.equal(withoutHint(toMain("Codex", "tests pass")), "tests pass");
	assert.equal(withoutHint("plain words (From me)"), "plain words (From me)");
});

it("lets a told agent's screen show it waiting on a person mid-turn, and going on after, but never end its turn", async () => {
	const { Track } = await import("../track.ts");
	const track = new Track();
	track.told("working");
	track.take("needs");
	assert.equal(track.state, "needs");
	track.take("working");
	assert.equal(track.state, "working");
	track.take("idle");
	track.take("idle");
	assert.equal(track.state, "working");
	track.told("done");
	track.take("needs");
	assert.equal(track.state, "done");
});

it("keeps the conversation agy's hooks send with pi_status, and only a real one", async () => {
	conversations.length = 0;
	const call = (args: object) => answer({ id: 9, method: "tools/call", params: { name: "pi_status", arguments: args } }, tell);
	await call({ state: "done", conversation: "79f2524b-d7ba-40ef-94d3-aac7c615cfb3" });
	await call({ state: "done", conversation: "not-an-id; rm -rf" });
	await call({ state: "working" });
	assert.deepEqual(conversations, ["79f2524b-d7ba-40ef-94d3-aac7c615cfb3"]);
});

it("creates and updates an HTML widget via pi_widget, and validates required fields", async () => {
	widgets.length = 0;
	const call = (args: object) =>
		answer({ id: 10, method: "tools/call", params: { name: "pi_widget", arguments: args } }, tell) as Promise<{
			result: { content: { text: string }[]; isError: boolean };
		}>;
	const created = await call({ name: "aiNho sessions", html: "<h1>Hi</h1>" });
	assert.equal(created.result.isError, false);
	assert.match(created.result.content[0]?.text ?? "", /w-1 \(v1\).*opened/);
	const updated = await call({ widget: "w-1", html: "<h1>Updated</h1>", open: false });
	assert.equal(updated.result.isError, false);
	assert.match(updated.result.content[0]?.text ?? "", /w-1 \(v2\)/);
	assert.equal((await call({ html: "<h1>No name</h1>" })).result.isError, true);
	assert.equal((await call({ name: "Empty", html: "   " })).result.isError, true);
	assert.deepEqual(widgets, [
		{ name: "aiNho sessions", html: "<h1>Hi</h1>", open: true },
		{ widget: "w-1", html: "<h1>Updated</h1>", open: false },
	]);
});
