import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { planOf } from "../server.ts";
import { isFresh, LIVE_FRESH_MS, liveOf } from "../summary.ts";

const SPEC = {
	plan: {
		steps: [
			{ id: "S1.1-JOURNAL", title: "S1.1 worker_sessions table" },
			{ id: "S1", title: "Session" },
		],
	},
};
const AT = "2026-12-28T10:00:00.000Z";
const LIVE = {
	schemaVersion: 1,
	agent: "s1-session-credential",
	model: "claude-opus-5-5, medium",
	step: "S1.1-JOURNAL",
	stage: "edit",
	note: "fixing lint",
	updatedAt: AT,
	history: [
		{ at: AT, step: "S1.1-JOURNAL", stage: "edit", note: "fixing lint" },
		{ at: "2026-12-28T09:50:00.000Z", step: "S1", stage: "commit", note: "", commit: "abc1234def" },
		{ at: "bad", step: "S1", stage: "edit", note: "" },
	],
};

test("live.json reads with its steps' titles, its valid history entries only", () => {
	const live = liveOf(LIVE, SPEC);
	assert.equal(live?.stepTitle, "S1.1 worker_sessions table");
	assert.equal(live?.at, Date.parse(AT));
	assert.equal(live?.model, "claude-opus-5-5, medium");
	assert.deepEqual(
		live?.history.map(({ stage, stepTitle, commit }) => [stage, stepTitle, commit]),
		[
			["edit", "S1.1 worker_sessions table", undefined],
			["commit", "Session", "abc1234def"],
		],
	);
});

test("a live.json missing, of another version or with an unknown stage reads as none", () => {
	assert.equal(liveOf(undefined, SPEC), undefined);
	assert.equal(liveOf({ ...LIVE, schemaVersion: 2 }, SPEC), undefined);
	assert.equal(liveOf({ ...LIVE, stage: "coding" }, SPEC), undefined);
	assert.equal(liveOf({ ...LIVE, agent: "" }, SPEC), undefined);
});

test("live work is fresh for ten minutes", () => {
	const live = liveOf(LIVE, SPEC);
	assert.equal(isFresh(live, Date.parse(AT) + LIVE_FRESH_MS - 1), true);
	assert.equal(isFresh(live, Date.parse(AT) + LIVE_FRESH_MS), false);
	assert.equal(isFresh(undefined, Date.parse(AT)), false);
});

test("the server's plan carries the live work of its folder", async () => {
	const folder = await realpath(await mkdtemp(join(tmpdir(), "cockpit-live-")));
	try {
		await writeFile(join(folder, "plan.spec.json"), JSON.stringify(SPEC));
		await writeFile(join(folder, "plan.md"), "Status: ready\n");
		const read = {
			id: "s06",
			title: "s06",
			feature: "f",
			folder,
			decisions: { waiting: 0, total: 1 },
			tests: { passed: 0, failed: 0, total: 0 },
			feedback: { open: 0, blockers: 0, fixed: 0 },
			wires: { known: false, wired: 0, total: 0 },
		};
		assert.equal((await planOf(read)).live, undefined);
		await writeFile(join(folder, "live.json"), JSON.stringify(LIVE));
		const plan = await planOf(read);
		assert.equal(plan.live?.agent, "s1-session-credential");
		assert.equal(plan.live?.stage, "edit");
		assert.equal(plan.changed.file, "live.json");
	} finally {
		await rm(folder, { recursive: true, force: true });
	}
});
