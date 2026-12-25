// The agents found on a PATH, the names their terminals get, and the socket a command is typed through.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { it } from "node:test";
import { AGENTS, freeName, isLaunched } from "../agents.ts";
import { endingsOf, installed } from "../installed.ts";
import { socketUrl } from "../socket-url.ts";

it("finds programs by their files, in any folder of the PATH", async () => {
	const folder = await mkdtemp(join(tmpdir(), "launcher-"));
	try {
		await writeFile(join(folder, "agy.cmd"), "");
		await mkdir(join(folder, "claude.cmd"));
		const path = ["", join(folder, "missing"), folder].join(delimiter);
		assert.deepEqual(await installed(["agy", "claude", "codex"], path, [".exe", ".cmd"]), ["agy"]);
	} finally {
		await rm(folder, { recursive: true, force: true });
	}
});

it("takes the system's endings", () => {
	assert.deepEqual(endingsOf("linux", ".EXE"), [""]);
	assert.deepEqual(endingsOf("win32", ".EXE;.CMD"), [".EXE", ".CMD", ".PS1"]);
});

it("numbers a second terminal of an agent", () => {
	assert.equal(freeName("Codex", ["Claude Code"]), "Codex");
	assert.equal(freeName("Codex", ["Codex", "Codex 2"]), "Codex 3");
});

it("tells its own terminals by their names", () => {
	assert.equal(isLaunched("Codex 12"), true);
	assert.equal(isLaunched("Terminal"), true);
	assert.equal(isLaunched("dev"), false);
	assert.equal(isLaunched(""), false);
});

it("knows each agent once", () => {
	assert.equal(new Set(AGENTS.map((agent) => agent.id)).size, AGENTS.length);
});

it("makes a socket's address of a path or an address", () => {
	const page = { protocol: "https:", host: "pi.local" };
	assert.equal(socketUrl("/x/a?t=1", page), "wss://pi.local/x/a?t=1");
	assert.equal(socketUrl("http://h/x", page), "ws://h/x");
});
