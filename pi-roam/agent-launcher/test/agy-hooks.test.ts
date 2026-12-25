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
		const win = await writeAgyHooks(terminal, "C:\\Pi\\node.exe", "win32", root);
		const hooks = JSON.parse(await readFile(join(win, ".agents", "hooks.json"), "utf8"));
		const start = hooks["pi-roam"].PreInvocation[0].command as string;
		assert.equal(start, join(win, "hook-PreInvocation.cmd"));
		assert.match(await readFile(start, "utf8"), /^@"C:\\Pi\\node\.exe" ".*pi-bridge\.mjs" hook PreInvocation block:01ab-cd\n$/);
		const posix = await writeAgyHooks(terminal, "/usr/bin/node", "linux", join(root, "p"));
		const stop = JSON.parse(await readFile(join(posix, ".agents", "hooks.json"), "utf8"))["pi-roam"].Stop[0].command;
		assert.equal(stop, `sh "${join(posix, "hook-Stop.sh")}"`);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

it("tells Pi a turn started and settled, and answers agy even when Pi is away", async () => {
	const calls: { auth?: string; state: string }[] = [];
	const server = createServer((request, response) => {
		let body = "";
		request.on("data", (chunk) => {
			body += chunk;
		});
		request.on("end", () => {
			calls.push({ auth: request.headers.authorization, state: JSON.parse(body).params.arguments.state });
			response.writeHead(200, { "content-type": "application/json" }).end("{}");
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const { port } = server.address() as { port: number };
	const home = await mkdtemp(join(tmpdir(), "hook-"));
	const shim = join(home, "pi-bridge.mjs");
	const run = (event: string, block: string) =>
		new Promise<string>((resolve) => {
			const child = spawn(process.execPath, [shim, "hook", event, block], { env: { ...process.env, HOME: home, USERPROFILE: home } });
			let out = "";
			child.stdout.on("data", (chunk: Buffer) => {
				out += chunk.toString();
			});
			child.stdin.end(JSON.stringify({ conversationId: "c1" }));
			child.on("exit", () => resolve(out.trim()));
		});
	try {
		await writeFile(shim, SHIM_SOURCE);
		await mkdir(join(home, ".pi-agent-launcher", "keys"), { recursive: true });
		await writeFile(join(home, ".pi-agent-launcher", "keys", "01ab.json"), JSON.stringify({ url: `http://127.0.0.1:${port}/mcp`, token: "KEY" }));
		assert.equal(await run("PreInvocation", "block:01ab"), "{}");
		assert.equal(await run("Stop", "block:01ab"), '{"decision":""}');
		assert.deepEqual(calls, [
			{ auth: "Bearer KEY", state: "working" },
			{ auth: "Bearer KEY", state: "done" },
		]);
		const last = JSON.parse(await readFile(join(home, ".pi-agent-launcher", "agy", "01ab", "last-hook.json"), "utf8"));
		assert.deepEqual([last.event, last.state, last.told], ["Stop", "done", true]);
		// No key (or Pi away): nothing told, agy still answered.
		assert.equal(await run("Stop", "block:ffff"), '{"decision":""}');
		assert.equal(calls.length, 2);
	} finally {
		server.close();
		await rm(home, { recursive: true, force: true });
	}
});
