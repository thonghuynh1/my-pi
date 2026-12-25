// The shim as agents run it: a real process, a real key file in its home folder, a real HTTP server for the bridge.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { SHIM_SOURCE } from "../bridge-shim.ts";

/** Runs the shim for `block` in a home of its own, feeds it `lines`, and answers what it printed. */
async function run(home: string, block: string, lines: readonly string[]): Promise<readonly unknown[]> {
	const shim = join(home, "pi-bridge.mjs");
	await writeFile(shim, SHIM_SOURCE);
	const child = spawn(process.execPath, [shim, block], { env: { ...process.env, HOME: home, USERPROFILE: home } });
	let out = "";
	child.stdout.on("data", (chunk: Buffer) => {
		out += chunk.toString();
	});
	for (const line of lines) child.stdin.write(`${line}\n`);
	await new Promise((resolve) => setTimeout(resolve, 1500));
	child.stdin.end();
	await new Promise((resolve) => child.on("exit", resolve));
	return out
		.split("\n")
		.filter((line) => line !== "")
		.map((line) => JSON.parse(line));
}

it("hands each call to the bridge with its terminal's key, and prints nothing for a notification", async () => {
	const seen: { auth?: string; body: string }[] = [];
	const server = createServer((request, response) => {
		let body = "";
		request.on("data", (chunk) => {
			body += chunk;
		});
		request.on("end", () => {
			seen.push({ auth: request.headers.authorization, body });
			const message = JSON.parse(body) as { id?: number };
			if (message.id === undefined) return response.writeHead(202).end();
			response.writeHead(200, { "content-type": "application/json" });
			response.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { ok: true } }));
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const { port } = server.address() as { port: number };
	const home = await mkdtemp(join(tmpdir(), "shim-"));
	try {
		await mkdir(join(home, ".pi-agent-launcher", "keys"), { recursive: true });
		await writeFile(
			join(home, ".pi-agent-launcher", "keys", "01ab-cd.json"),
			JSON.stringify({ url: `http://127.0.0.1:${port}/mcp`, token: "KEY" }),
		);
		const printed = await run(home, "block:01ab-cd", [
			JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
			JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
		]);
		assert.deepEqual(printed, [{ jsonrpc: "2.0", id: 1, result: { ok: true } }]);
		assert.deepEqual(
			seen.map((each) => each.auth),
			["Bearer KEY", "Bearer KEY"],
		);
		// Outside a terminal of Pi's: an MCP server with no tools, and a refused call.
		const keyless = await run(home, "block:ffff", [
			JSON.stringify({ jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "2025-03-26" } }),
			JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list" }),
			JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "pi_status" } }),
		]);
		assert.equal((keyless[0] as { result: { protocolVersion: string } }).result.protocolVersion, "2025-03-26");
		assert.deepEqual((keyless[1] as { result: unknown }).result, { tools: [] });
		assert.equal((keyless[2] as { error: { code: number } }).error.code, -32001);
		assert.equal(seen.length, 2);
		// A key file pointing elsewhere: the key is not sent.
		await writeFile(join(home, ".pi-agent-launcher", "keys", "eeee.json"), JSON.stringify({ url: "http://evil.example/mcp", token: "KEY" }));
		const away = await run(home, "block:eeee", [JSON.stringify({ jsonrpc: "2.0", id: 9, method: "ping" })]);
		assert.match((away[0] as { error: { message: string } }).error.message, /not on this computer/);
		assert.equal(seen.length, 2);
	} finally {
		server.close();
		await rm(home, { recursive: true, force: true });
	}
});
