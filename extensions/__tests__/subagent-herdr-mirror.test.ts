/**
 * Run: npx tsx --test extensions/__tests__/subagent-herdr-mirror.test.ts
 */
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mirrorName, openHerdrMirror, summarizeArgs, viewerArgs, type MirrorEvent } from "../lib/subagent-herdr-mirror.ts";

const viewer = fileURLToPath(new URL("../lib/subagent-herdr-view.mjs", import.meta.url));

test("does nothing outside a herdr terminal or when turned off", () => {
	const target = { id: "sa-1", type: "explore", name: "explore", task: "t", cwd: "." };
	assert.equal(openHerdrMirror(target, {}), undefined);
	assert.equal(openHerdrMirror(target, { HC_TERMINAL_ID: "t1", PI_SUBAGENT_HERDR: "0" }), undefined);
});

test("names are unique per child and valid hc names", () => {
	const valid = /^[a-z0-9][a-z0-9._-]{0,31}$/;
	const names = [
		mirrorName({ id: "sa-12", type: "explore", name: "" }),
		mirrorName({ id: "toolu_01AbCdEfGh", type: "shell", name: "shell" }),
		mirrorName({ id: "sa-3", type: "custom", name: "My Very Long Custom Reviewer Agent Name" }),
	];
	assert.deepEqual(names.slice(0, 2), ["explore-sa-12", "shell-defgh"]);
	for (const name of names) assert.match(name, valid);
});

test("viewer never notifies the parent Pi, so it cannot steer it", () => {
	const args = viewerArgs({ id: "sa-1", type: "explore", name: "explore", task: "t", cwd: "C:/w" }, "C:/l.jsonl", 42);
	const separator = args.indexOf("--");
	assert.ok(args.slice(0, separator).includes("--no-notify"));
	assert.equal(args[args.indexOf("--label") + 1], "pi.subagent-view=1", "sidebar shows its close button by this label");
	assert.deepEqual(args.slice(-2), ["C:/l.jsonl", "42"]);
});

test("summarizes the argument people recognize", () => {
	assert.equal(summarizeArgs({ path: "src/a.ts", limit: 5 }), "src/a.ts");
	assert.equal(summarizeArgs({ command: "git   status\n" }), "git status");
	assert.equal(summarizeArgs({ x: 1 }), '{"x":1}');
	assert.equal(summarizeArgs({ command: "y".repeat(300) }).length, 100);
});

test("viewer renders the log, reports working then done, and quits when the parent is gone", () => {
	const dir = mkdtempSync(path.join(os.tmpdir(), "mirror-test-"));
	const log = path.join(dir, "child.jsonl");
	const events: MirrorEvent[] = [
		{ t: "start", type: "explore", name: "explore", task: "Find the bug", cwd: dir },
		{ t: "text", d: "Looking.\n" },
		{ t: "tool", name: "read", summary: "src/a.ts" },
		{ t: "tool_end", name: "read", isError: false },
		{ t: "end", status: "completed", output: "Found it." },
	];
	writeFileSync(log, events.map((event) => JSON.stringify(event)).join("\n") + "\n");
	const deadParent = "999999";
	const run = spawnSync(process.execPath, [viewer, log, deadParent], { encoding: "utf8", timeout: 15_000 });
	assert.equal(run.status, 0);
	const working = run.stdout.indexOf("\x1b]7501;state=working:app=pi");
	const done = run.stdout.indexOf("\x1b]7501;state=done:app=pi");
	assert.ok(working !== -1 && done > working, "status goes working then done");
	assert.match(run.stdout, /Pi subagent · explore/);
	assert.match(run.stdout, /→ read/);
	assert.match(run.stdout, /✓ completed/);
	assert.equal(existsSync(log), false, "viewer removes its log on exit");
});
