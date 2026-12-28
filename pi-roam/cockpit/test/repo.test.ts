import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { homeRepos, parseHomeRepoPaths, plansOf } from "../repo.ts";

test("parseHomeRepoPaths reads the matching machine column and skips placeholders and worktrees", () => {
	const md = [
		"# my-home",
		"",
		"## Where repos live",
		"",
		"| Repo | Home PC (`DESKTOP-AAA`) | Work laptop (`LAPTOP-BBB`) |",
		"|---|---|---|",
		"| my-home | `F:\\MyWork\\my-home` | `C:\\Hackathon\\my-home` |",
		"| tkitchen | `F:\\MyWork\\tkitchen` | `C:\\Hackathon\\tkitchen` |",
		"| aiLau | `F:\\MyWork\\aiLau` | not cloned |",
		"| MyBusiness | not cloned | `C:\\GitRepos\\<Module>` |",
		"| Worktrees | `F:\\MyWork\\worktrees\\<repo>\\<branch>` | `C:\\GitRepos\\worktrees\\<repo>\\<branch>` |",
		"",
		"## Other Repos",
	].join("\n");

	assert.deepEqual(
		parseHomeRepoPaths(md, "DESKTOP-AAA").map((p) => p.toLowerCase()),
		["f:\\mywork\\my-home", "f:\\mywork\\tkitchen", "f:\\mywork\\ailau"],
	);
	assert.deepEqual(
		parseHomeRepoPaths(md, "LAPTOP-BBB").map((p) => p.toLowerCase()),
		["c:\\hackathon\\my-home", "c:\\hackathon\\tkitchen"],
	);
	assert.deepEqual(parseHomeRepoPaths(md, "OTHER-HOST"), []);
});

test("plansOf discovers sibling repo plans when rooted in a home repo", async () => {
	const root = await realpath(await mkdtemp(join(tmpdir(), "cockpit-home-")));
	try {
		const homeDir = join(root, "my-home");
		const siblingDir = join(root, "tkitchen");
		const planDir = join(siblingDir, ".scratch", "waiter-board");
		await mkdir(join(homeDir, ".git"), { recursive: true });
		await mkdir(planDir, { recursive: true });
		await writeFile(join(planDir, "plan.spec.json"), JSON.stringify({ meta: { id: "t11" } }));
		await writeFile(
			join(homeDir, "AGENTS.md"),
			[
				"## Where repos live",
				"| Repo | Home (`TEST-HOST`) |",
				"|---|---|",
				`| my-home | \`${homeDir}\` |`,
				`| tkitchen | \`${siblingDir}\` |`,
				`| missing | \`${join(root, "missing")}\` |`,
			].join("\n"),
		);

		assert.deepEqual(await homeRepos(homeDir, "TEST-HOST"), [siblingDir]);
		const found = await plansOf(homeDir, "TEST-HOST");
		assert.ok(found !== undefined);
		assert.deepEqual(found.roots, [join(siblingDir, ".scratch")]);
		assert.deepEqual(found.folders, [planDir]);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
