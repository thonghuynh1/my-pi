// Antigravity's MCP config: the bridge's entry kept, the person's own servers and file left as they are.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { keepAgyEntry } from "../bridge-files.ts";

it("adds its own entry beside the person's servers, once, with a backup, and leaves bad JSON alone", async () => {
	const home = await mkdtemp(join(tmpdir(), "agy-"));
	try {
		assert.equal(await keepAgyEntry("node", "shim.mjs", home), "absent");
		const folder = join(home, ".gemini", "config");
		await mkdir(folder, { recursive: true });
		const file = join(folder, "mcp_config.json");
		const theirs = { mcpServers: { cua: { command: "cua.exe", args: ["mcp"] } }, other: 1 };
		await writeFile(file, JSON.stringify(theirs));
		assert.equal(await keepAgyEntry("node", "shim.mjs", home), "written");
		const now = JSON.parse(await readFile(file, "utf8"));
		assert.deepEqual(now, { ...theirs, mcpServers: { ...theirs.mcpServers, pi_roam: { command: "node", args: ["shim.mjs"] } } });
		assert.deepEqual(JSON.parse(await readFile(`${file}.before-pi-roam`, "utf8")), theirs);
		assert.equal(await keepAgyEntry("node", "shim.mjs", home), "kept");
		assert.equal(await keepAgyEntry("node2", "shim.mjs", home), "written");
		assert.deepEqual(JSON.parse(await readFile(`${file}.before-pi-roam`, "utf8")), theirs);
		await writeFile(file, JSON.stringify({ mcpServers: "oops" }));
		assert.equal(await keepAgyEntry("node", "shim.mjs", home), "unreadable");
		await writeFile(file, "{ not json");
		assert.equal(await keepAgyEntry("node", "shim.mjs", home), "unreadable");
		assert.equal(await readFile(file, "utf8"), "{ not json");
	} finally {
		await rm(home, { recursive: true, force: true });
	}
});

it("backs up an empty config before writing it, and leaves a file it can't read alone", async () => {
	const home = await mkdtemp(join(tmpdir(), "agy-"));
	try {
		const folder = join(home, ".gemini", "config");
		await mkdir(folder, { recursive: true });
		const file = join(folder, "mcp_config.json");
		await writeFile(file, "  ");
		assert.equal(await keepAgyEntry("node", "shim.mjs", home), "written");
		assert.equal(await readFile(`${file}.before-pi-roam`, "utf8"), "  ");
		const blocked = join(home, "blocked");
		await mkdir(join(blocked, ".gemini", "config", "mcp_config.json"), { recursive: true });
		assert.equal(await keepAgyEntry("node", "shim.mjs", blocked), "unreadable");
	} finally {
		await rm(home, { recursive: true, force: true });
	}
});
