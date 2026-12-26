import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { scopeOf, shorten } from "../check.ts";
import { lastChange, plansOf } from "../repo.ts";
import { countTasks, type Facts, flowOf, stageOf, verdict } from "../summary.ts";

const facts = (over: Partial<Facts>): Facts => ({
	decisions: { waiting: 0, total: 3 },
	plan: undefined,
	verification: undefined,
	tasks: { closed: 0, total: 0 },
	openFeedback: 0,
	...over,
});

test("a plan's stage is as far as its files show", () => {
	assert.equal(stageOf(facts({ decisions: { waiting: 2, total: 3 } })), "grill");
	assert.equal(stageOf(facts({ decisions: { waiting: 0, total: 0 } })), "grill");
	assert.equal(stageOf(facts({})), "plan");
	assert.equal(stageOf(facts({ plan: "Status: draft" })), "plan");
	assert.equal(stageOf(facts({ plan: "Status: ready" })), "build");
	assert.equal(stageOf(facts({ plan: "Status: consumed by to-tasks", tasks: { closed: 1, total: 2 } })), "build");
	assert.equal(stageOf(facts({ verification: "**State:** ACCEPTED", tasks: { closed: 1, total: 2 } })), "build");
	const built = { plan: "Status: consumed by to-tasks", tasks: { closed: 2, total: 2 } };
	assert.equal(stageOf(facts({ ...built, verification: "**Status:** AWAITING_FEEDBACK_FIXES" })), "verify");
	assert.equal(stageOf(facts({ ...built, verification: "**State:** ACCEPTED", openFeedback: 1 })), "verify");
	assert.equal(stageOf(facts({ ...built, verification: "**State:** ACCEPTED 2026-12-23" })), "done");
});

test("a verdict is read however its line is marked up", () => {
	assert.equal(verdict("# V\n\n**State:** ACCEPTED 2026"), "ACCEPTED");
	assert.equal(verdict("State: **ACCEPTED, slice closed**"), "ACCEPTED");
	assert.equal(verdict("**Status:** AWAITING_FEEDBACK_FIXES — user"), "AWAITING_FEEDBACK_FIXES");
	assert.equal(verdict("Status of it all: fine"), undefined);
});

test("tasks count by their frontmatter", () => {
	assert.deepEqual(countTasks(["---\nstatus: closed\n---", "---\nstatus: ready-for-agent\n---", "none"]), {
		closed: 1,
		total: 3,
	});
});

test("a worktree shows the plans worked with, its own or the main checkout's", async () => {
	const temp = await realpath(await mkdtemp(join(tmpdir(), "cockpit-")));
	try {
		const main = join(temp, "main");
		const tree = join(temp, "tree");
		await mkdir(join(main, ".git", "worktrees", "tree"), { recursive: true });
		await mkdir(join(tree, "src"), { recursive: true });
		await writeFile(join(tree, ".git"), `gitdir: ${join(main, ".git", "worktrees", "tree")}\n`);
		assert.equal(await plansOf(join(tree, "src")), undefined);
		const spec = async (root: string, at: number) => {
			const folder = join(root, ".scratch", "feature", "slices", "s01");
			await mkdir(join(folder, "tasks"), { recursive: true });
			await writeFile(join(folder, "plan.spec.json"), "{}");
			await utimes(join(folder, "plan.spec.json"), at, at);
			return folder;
		};
		const folder = await spec(main, 2000);
		await spec(tree, 1000);
		assert.equal((await plansOf(join(tree, "src")))?.root, join(main, ".scratch"));
		await spec(tree, 3000);
		assert.equal((await plansOf(tree))?.root, join(tree, ".scratch"));
		await writeFile(join(folder, "tasks", "01-a.md"), "status: closed");
		assert.equal((await lastChange(folder)).file, "tasks/01-a.md");
	} finally {
		await rm(temp, { recursive: true, force: true });
	}
});

test("a spec's working flow counts its steps, the ones a decision changes and open decisions on a step", () => {
	assert.deepEqual(flowOf(undefined), { steps: 0, changed: 0, openOnSteps: 0 });
	const spec = {
		decisions: [
			{ id: "D44", status: "decided" },
			{ id: "D46", status: "open" },
			{ id: "D99", status: "open" },
		],
		plan: {
			flow: {
				steps: [
					{ id: "stage", change: "same" },
					{ id: "swap", change: "removed", decisionIds: ["D44", "D46"] },
					{ id: "type", change: "new", decisionIds: ["D44"] },
				],
			},
		},
	};
	assert.deepEqual(flowOf(spec), { steps: 3, changed: 2, openOnSteps: 1 });
});

test("a plan's folder gives the feature to check and its slice as the ticket", () => {
	const slice = join("F:", "repo", ".scratch", "feat", "slices", "s05-one-delivery");
	assert.deepEqual(scopeOf(slice), { scratch: join("F:", "repo", ".scratch", "feat"), ticket: "s05-one-delivery" });
	assert.deepEqual(scopeOf(join("F:", "repo", ".scratch", "feat")), {
		scratch: join("F:", "repo", ".scratch", "feat"),
		ticket: "auto",
	});
	assert.equal(scopeOf(join("F:", "repo", "docs")), undefined);
});

test("a finding's long list of decisions shows its first six and how many more", () => {
	assert.equal(shorten("D1, D2 are missing."), "D1, D2 are missing.");
	assert.equal(shorten("D1, D2, D3, D4, D5, D6, D7, D8 are missing."), "D1, D2, D3, D4, D5, D6 +2 more are missing.");
});
