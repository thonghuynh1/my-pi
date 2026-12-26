import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	canonicalWorktreeKey,
	normalizeWorktreePath,
	parseStatusPorcelainV2,
	parseWorktreesPorcelainZ,
	worktreeDisplayName,
} from "../worktrees-git.ts";

describe("parseWorktreesPorcelainZ", () => {
	it("returns empty array for empty output", () => {
		assert.deepEqual(parseWorktreesPorcelainZ(""), []);
	});

	it("marks the first entry as main and parses linked branch worktrees", () => {
		const stdout = [
			"worktree /repos/app",
			"HEAD 1111111111111111111111111111111111111111",
			"branch refs/heads/main",
			"",
			"worktree /repos/app-feat",
			"HEAD 2222222222222222222222222222222222222222",
			"branch refs/heads/feat/worktrees",
			"",
			"",
		].join("\0");

		assert.deepEqual(parseWorktreesPorcelainZ(stdout), [
			{
				path: "/repos/app",
				head: "1111111111111111111111111111111111111111",
				branch: "main",
				detached: false,
				bare: false,
				locked: false,
				prunable: false,
				main: true,
			},
			{
				path: "/repos/app-feat",
				head: "2222222222222222222222222222222222222222",
				branch: "feat/worktrees",
				detached: false,
				bare: false,
				locked: false,
				prunable: false,
				main: false,
			},
		]);
	});

	it("preserves spaces, Unicode, and embedded newlines in paths and parses detached, locked, prunable, bare", () => {
		const stdout = [
			"worktree /repos/bare.git",
			"bare",
			"",
			"worktree /repos/café 日本語/with spaces/line1\nline2",
			"HEAD abcdef1234567890abcdef1234567890abcdef12",
			"detached",
			"locked held by build",
			"",
			"worktree /repos/missing-wt",
			"HEAD 3333333333333333333333333333333333333333",
			"branch refs/heads/old-branch",
			"locked",
			"prunable gitdir file points to non-existent location",
			"",
			"",
		].join("\0");

		assert.deepEqual(parseWorktreesPorcelainZ(stdout), [
			{
				path: "/repos/bare.git",
				head: null,
				branch: null,
				detached: false,
				bare: true,
				locked: false,
				prunable: false,
				main: true,
			},
			{
				path: "/repos/café 日本語/with spaces/line1\nline2",
				head: "abcdef1234567890abcdef1234567890abcdef12",
				branch: null,
				detached: true,
				bare: false,
				locked: true,
				prunable: false,
				main: false,
			},
			{
				path: "/repos/missing-wt",
				head: "3333333333333333333333333333333333333333",
				branch: "old-branch",
				detached: false,
				bare: false,
				locked: true,
				prunable: true,
				main: false,
			},
		]);
	});
});

describe("parseStatusPorcelainV2", () => {
	it("treats empty, header, and ignored lines as clean", () => {
		assert.deepEqual(parseStatusPorcelainV2(""), { dirty: false });
		assert.deepEqual(
			parseStatusPorcelainV2("# branch.oid 123456\n# branch.head main\n! dist/bundle.js\n"),
			{ dirty: false },
		);
	});

	it("detects modified, renamed, unmerged, and untracked entries as dirty", () => {
		assert.deepEqual(
			parseStatusPorcelainV2("1 .M N... 100644 100644 100644 aaa bbb src/app.ts\n"),
			{ dirty: true },
		);
		assert.deepEqual(
			parseStatusPorcelainV2("2 R. N... 100644 100644 100644 aaa bbb R100 new.ts\told.ts\n"),
			{ dirty: true },
		);
		assert.deepEqual(
			parseStatusPorcelainV2("u UU N... 100644 100644 100644 100644 a b c conflict.ts\n"),
			{ dirty: true },
		);
		assert.deepEqual(parseStatusPorcelainV2("? untracked.txt\n"), { dirty: true });
	});
});

describe("normalizeWorktreePath & canonicalWorktreeKey", () => {
	it("normalizes Windows paths and compares case-insensitively with forward slashes", () => {
		assert.equal(normalizeWorktreePath("c:/Users/Admin/work//wt-1/", "windows"), "C:\\Users\\Admin\\work\\wt-1");
		assert.equal(normalizeWorktreePath("C:\\Users\\Admin\\work\\sub\\..\\wt-1", "windows"), "C:\\Users\\Admin\\work\\wt-1");
		assert.equal(normalizeWorktreePath("c:/", "windows"), "C:\\");
		assert.equal(normalizeWorktreePath("//server/share/repo/", "windows"), "\\\\server\\share\\repo");

		assert.equal(
			canonicalWorktreeKey("C:/Users/Admin/WT-1/", "windows"),
			canonicalWorktreeKey("c:\\users\\admin\\wt-1", "windows"),
		);
		assert.equal(canonicalWorktreeKey("C:/", "windows"), "c:/");
	});

	it("normalizes POSIX paths while preserving case sensitivity", () => {
		assert.equal(normalizeWorktreePath("/home/user/repo//wt-1/", "posix"), "/home/user/repo/wt-1");
		assert.equal(normalizeWorktreePath("/home/user/repo/a/../wt-1", "posix"), "/home/user/repo/wt-1");
		assert.equal(normalizeWorktreePath("/", "posix"), "/");

		assert.equal(
			canonicalWorktreeKey("/home/User/wt-1/", "posix"),
			canonicalWorktreeKey("/home/User/wt-1", "posix"),
		);
		assert.notEqual(
			canonicalWorktreeKey("/home/User/wt-1", "posix"),
			canonicalWorktreeKey("/home/user/wt-1", "posix"),
		);
	});
});

describe("worktreeDisplayName", () => {
	it("prefers branch name, then detached short SHA, then folder basename", () => {
		assert.equal(
			worktreeDisplayName({
				branch: "feat/sidebar-wt",
				detached: false,
				head: "abcdef123456",
				path: "C:\\repos\\wt-1",
			}),
			"feat/sidebar-wt",
		);
		assert.equal(
			worktreeDisplayName({
				branch: null,
				detached: true,
				head: "abcdef1234567890",
				path: "/repos/wt-detached",
			}),
			"detached@abcdef1",
		);
		assert.equal(
			worktreeDisplayName({
				branch: null,
				detached: false,
				head: null,
				path: "C:\\repos\\fallback-name\\",
			}),
			"fallback-name",
		);
		assert.equal(
			worktreeDisplayName({
				branch: null,
				detached: false,
				head: null,
				path: "/repos/posix-name/",
			}),
			"posix-name",
		);
	});
});
