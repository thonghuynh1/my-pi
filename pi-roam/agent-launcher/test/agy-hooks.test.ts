// Antigravity's hooks as agy runs them: the folder and wrappers written, and the shim's hook mode telling Pi.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { writeAgyHooks } from "../bridge-files.ts";
import { SHIM_SOURCE } from "../bridge-shim.ts";
import type { RexTerminal } from "../contract.ts";

it("writes hooks.json naming each wrapper by its whole path, a .cmd on Windows and sh elsewhere", async () => {
	const root = await mkdtemp(join(tmpdir(), "hooks-"));
	try {
		const terminal = "block:01ab-cd" as RexTerminal;
		const win = await writeAgyHooks(terminal, { node: "C:\\Pi\\node.exe", platform: "win32", root });
		const hooks = JSON.parse(await readFile(join(win, ".agents", "hooks.json"), "utf8"));
		const start = hooks["pi-roam"].PreInvocation[0].command as string;
		assert.equal(start, join(win, "hook-agy-PreInvocation.cmd"));
		assert.match(await readFile(start, "utf8"), /^@"C:\\Pi\\node\.exe" ".*pi-bridge\.mjs" hook PreInvocation block:01ab-cd agy\n$/);
		const posix = await writeAgyHooks(terminal, { node: "/usr/bin/node", platform: "linux", root: join(root, "p") });
		const stop = JSON.parse(await readFile(join(posix, ".agents", "hooks.json"), "utf8"))["pi-roam"].Stop[0].command;
		assert.equal(stop, `sh "${join(posix, "hook-agy-Stop.sh")}"`);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

it("tells Pi a turn started and settled, and answers agy even when Pi is away", async () => {
	const calls: { auth?: string; state: string; conversation?: string }[] = [];
	const server = createServer((request, response) => {
		let body = "";
		request.on("data", (chunk) => {
			body += chunk;
		});
		request.on("end", () => {
			const { state, conversation } = JSON.parse(body).params.arguments;
			calls.push({ auth: request.headers.authorization, state, ...(conversation ? { conversation } : {}) });
			response.writeHead(200, { "content-type": "application/json" }).end("{}");
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const { port } = server.address() as { port: number };
	const home = await mkdtemp(join(tmpdir(), "hook-"));
	const shim = join(home, "pi-bridge.mjs");
	const run = (event: string, block: string, agent?: string, input: object = { conversationId: "c1" }) =>
		new Promise<string>((resolve) => {
			const child = spawn(process.execPath, [shim, "hook", event, block, ...(agent ? [agent] : [])], { env: { ...process.env, HOME: home, USERPROFILE: home } });
			let out = "";
			child.stdout.on("data", (chunk: Buffer) => {
				out += chunk.toString();
			});
			child.stdin.end(JSON.stringify(input));
			child.on("exit", () => resolve(out.trim()));
		});
	try {
		await writeFile(shim, SHIM_SOURCE);
		await mkdir(join(home, ".pi-agent-launcher", "keys"), { recursive: true });
		await writeFile(join(home, ".pi-agent-launcher", "keys", "01ab.json"), JSON.stringify({ url: `http://127.0.0.1:${port}/mcp`, token: "KEY" }));
		assert.equal(await run("PreInvocation", "block:01ab"), "{}");
		assert.equal(await run("Stop", "block:01ab"), '{"decision":""}');
		assert.deepEqual(calls, [
			{ auth: "Bearer KEY", state: "working", conversation: "c1" },
			{ auth: "Bearer KEY", state: "done", conversation: "c1" },
		]);
		const last = JSON.parse(await readFile(join(home, ".pi-agent-launcher", "hooks", "01ab", "last-hook.json"), "utf8"));
		assert.deepEqual([last.event, last.state, last.told], ["Stop", "done", true]);
		// No key (or Pi away): nothing told, agy still answered.
		assert.equal(await run("Stop", "block:ffff"), '{"decision":""}');
		assert.equal(calls.length, 2);
		// Claude Code: silence for an answer; a notification counts only when it asks for a person.
		assert.equal(await run("Notification", "block:01ab", "claude", { notification_type: "idle_prompt" }), "");
		assert.equal(calls.length, 2);
		assert.equal(await run("Notification", "block:01ab", "claude", { notification_type: "permission_prompt" }), "");
		assert.equal(await run("agent_settled", "block:01ab", "pi"), "");
		assert.deepEqual(calls.slice(2).map((call) => call.state), ["needs_you", "done"]);
		// A shared hook: the terminal from REX_BLOCK.
		process.env.REX_BLOCK = "block:01ab";
		try {
			assert.equal(await run("Stop", "-", "codex", { session_id: "s1" }), "");
		} finally {
			delete process.env.REX_BLOCK;
		}
		assert.equal(calls.length, 5);
		assert.equal(calls[4]?.conversation, "s1");
	} finally {
		server.close();
		await rm(home, { recursive: true, force: true });
	}
});

it("gives Claude Code node itself with forward slashes, which cmd and Git Bash both run", async () => {
	const { writeHooks } = await import("../bridge-files.ts");
	const root = await mkdtemp(join(tmpdir(), "direct-"));
	try {
		const commands = await writeHooks("block:01ab" as RexTerminal, "claude", ["Stop"], { node: "C:\\Pi\\node.exe", platform: "win32", root, direct: true });
		assert.match(commands.Stop ?? "", /^"C:\/Pi\/node\.exe" "[^"\\]+\/pi-bridge\.mjs" hook Stop block:01ab claude$/);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

it("gives Codex one wrapper for every terminal, so the hook it trusted stays the same, the terminal read from REX_BLOCK", async () => {
	const { writeHooks } = await import("../bridge-files.ts");
	const root = await mkdtemp(join(tmpdir(), "shared-"));
	try {
		const options = { node: "C:\\Pi\\node.exe", platform: "win32", root, shared: true };
		const one = await writeHooks("block:01ab" as RexTerminal, "codex", ["Stop"], options);
		const two = await writeHooks("block:02cd" as RexTerminal, "codex", ["Stop"], options);
		assert.equal(one.Stop, two.Stop);
		assert.match(await readFile(one.Stop ?? "", "utf8"), / hook Stop - codex\n$/);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
