import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { cp, mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	BACKGROUND_CONTEXT as ctx,
	isChordError,
	until,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	owner,
	person,
	type TestServer,
	type TestThings,
	testServer,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import { ProjectWorktrees } from "../contract.ts";

// Windows refuses directory symlinks without Developer Mode: use junctions for testServer's plugin link.
if (process.platform === "win32") {
	const { symlink } = fs.promises;
	fs.promises.symlink = (target, path, type) =>
		symlink(target, path, fs.statSync(String(target), { throwIfNoEntry: false })?.isDirectory() ? "junction" : type);
	syncBuiltinESMExports();
}

const GIT_ENV: NodeJS.ProcessEnv = {
	...process.env,
	GIT_AUTHOR_NAME: "Orca Test",
	GIT_AUTHOR_EMAIL: "orca-test@example.com",
	GIT_COMMITTER_NAME: "Orca Test",
	GIT_COMMITTER_EMAIL: "orca-test@example.com",
	GIT_TERMINAL_PROMPT: "0",
	LC_ALL: "C",
};

function runGit(cwd: string, ...args: string[]): string {
	return execFileSync("git", args, { cwd, env: GIT_ENV, encoding: "utf8" });
}

async function pathExists(p: string): Promise<boolean> {
	try {
		await stat(p);
		return true;
	} catch {
		return false;
	}
}

function hasBranch(repo: string, branch: string): boolean {
	return runGit(repo, "branch", "--list", branch).trim().length > 0;
}

describe("ProjectWorktrees server integration", () => {
	let pluginCopyRoot = "";
	let tempRoot = "";
	let server: TestServer;
	let things: TestThings;
	let me: Awaited<ReturnType<typeof owner>>;

	let mainRepo = "";
	let wtClean = "";
	let wtDirty = "";
	let wtLocked = "";
	let wtDetached = "";
	let wtPrunable = "";
	let unrelatedFolder = "";
	let plainFolder = "";

	let gitProject: WorkspaceId;
	let plainProject: WorkspaceId;
	let sessionWorkspace: WorkspaceId;

	before(async () => {
		const root = fileURLToPath(new URL("../", import.meta.url));
		pluginCopyRoot = await mkdtemp(join(tmpdir(), "orca-sidebar-plugin-"));
		const pluginCopy = join(pluginCopyRoot, "orca-sidebar");
		const skip = new Set(["node_modules", "dev", "test"]);
		await cp(root, pluginCopy, { recursive: true, filter: (p) => !skip.has(basename(p)) });

		tempRoot = await mkdtemp(join(tmpdir(), "orca-sidebar-git-"));
		mainRepo = join(tempRoot, "main-repo");
		wtClean = join(tempRoot, "wt-clean");
		wtDirty = join(tempRoot, "wt-dirty");
		wtLocked = join(tempRoot, "wt-locked");
		wtDetached = join(tempRoot, "wt-detached");
		wtPrunable = join(tempRoot, "wt-prunable");
		unrelatedFolder = join(tempRoot, "unrelated-folder");
		plainFolder = join(tempRoot, "plain-folder");

		await mkdir(mainRepo, { recursive: true });
		await mkdir(unrelatedFolder, { recursive: true });
		await mkdir(plainFolder, { recursive: true });
		await writeFile(join(unrelatedFolder, "keep.txt"), "do not delete\n");

		runGit(mainRepo, "init", "-b", "main");
		await writeFile(join(mainRepo, "README.md"), "# test\n");
		runGit(mainRepo, "add", "README.md");
		runGit(mainRepo, "commit", "-m", "initial commit");

		runGit(mainRepo, "worktree", "add", "-b", "feat/clean", wtClean);
		runGit(mainRepo, "worktree", "add", "-b", "feat/dirty", wtDirty);
		await writeFile(join(wtDirty, "untracked.txt"), "dirty\n");
		runGit(mainRepo, "worktree", "add", "-b", "feat/locked", wtLocked);
		runGit(mainRepo, "worktree", "lock", "--reason", "in use", wtLocked);
		runGit(mainRepo, "worktree", "add", "--detach", wtDetached, "HEAD");
		runGit(mainRepo, "worktree", "add", "-b", "feat/prunable", wtPrunable);
		await rm(wtPrunable, { recursive: true, force: true });

		server = await testServer({ plugins: [pluginCopy] }, ctx);
		me = await owner(server, ctx);
		things = await thingsStore(server.host, ctx);

		const by = { kind: "person" as const, person: me.person };
		const makeWorkspace = async (workspace: WorkspaceId, kind: typeof Project.name | typeof SessionWorkspace.name, name: string, input: unknown) => {
			const made = await things.makeWorkspace({ workspace, kind, name, input, by }, ctx);
			return made;
		};

		gitProject = await makeWorkspace(things.pi, Project.name, "git-project", { folder: mainRepo });
		plainProject = await makeWorkspace(things.pi, Project.name, "plain-project", { folder: plainFolder });
		sessionWorkspace = await makeWorkspace(gitProject, SessionWorkspace.name, "session-1", {});
	});

	after(async () => {
		await server?.close(ctx);
		if (pluginCopyRoot) await rm(pluginCopyRoot, { recursive: true, force: true });
		if (tempRoot) await rm(tempRoot, { recursive: true, force: true });
	});

	it("lists linked worktrees with statuses and excludes main checkout, non-git folders, and non-projects", async () => {
		const client = await server.client(me, ctx);
		await client.root(async (c) => {
			const ref = await c.get(ProjectWorktrees, { workspace: gitProject });
			const ready = await until(ref.snapshot, (snap) => snap.kind === "ready", ctx);
			assert.equal(ready.kind, "ready");
			assert.equal(ref.canRemove.value, true);
			assert.equal(ready.worktrees.length, 5);
			assert.equal(
				ready.worktrees.some((wt) => wt.branch === "main"),
				false,
			);

			const byBranch = new Map(ready.worktrees.map((wt) => [wt.branch, wt]));
			const clean = byBranch.get("feat/clean");
			assert.ok(clean);
			assert.equal(clean.dirty, false);
			assert.equal(clean.locked, false);
			assert.equal(clean.prunable, false);
			assert.equal(clean.detached, false);

			const dirty = byBranch.get("feat/dirty");
			assert.ok(dirty);
			assert.equal(dirty.dirty, true);

			const locked = byBranch.get("feat/locked");
			assert.ok(locked);
			assert.equal(locked.locked, true);

			const prunable = byBranch.get("feat/prunable");
			assert.ok(prunable);
			assert.equal(prunable.prunable, true);
			assert.equal(prunable.dirty, false);

			const detached = ready.worktrees.find((wt) => wt.detached);
			assert.ok(detached);
			assert.equal(detached.branch, null);
			assert.match(detached.name, /^detached@[0-9a-f]{7}$/);

			const plainRef = await c.get(ProjectWorktrees, { workspace: plainProject });
			const plainSnap = await until(plainRef.snapshot, (snap) => snap.kind !== "loading", ctx);
			assert.deepEqual(plainSnap, { kind: "none" });

			const sessionRef = await c.get(ProjectWorktrees, { workspace: sessionWorkspace });
			const sessionSnap = await until(sessionRef.snapshot, (snap) => snap.kind !== "loading", ctx);
			assert.deepEqual(sessionSnap, { kind: "none" });
		}, ctx);
	});

	it("INV-001: rejects removing main checkout and ignores unregistered paths without touching disk", async () => {
		const client = await server.client(me, ctx);
		await client.root(async (c) => {
			const ref = await c.get(ProjectWorktrees, { workspace: gitProject });
			await until(ref.snapshot, (snap) => snap.kind === "ready", ctx);

			await assert.rejects(
				() => ref.remove({ path: mainRepo }, ctx),
				(err: unknown) => isChordError(err, "forbidden"),
			);
			assert.equal(await pathExists(join(mainRepo, "README.md")), true);

			const res = await ref.remove({ path: unrelatedFolder }, ctx);
			assert.deepEqual(res, { kind: "already-gone" });
			assert.equal(await pathExists(join(unrelatedFolder, "keep.txt")), true);
		}, ctx);
	});

	it("INV-002 & INV-004: removes clean, dirty, locked, and prunable worktrees idempotently while keeping branches", async () => {
		const client = await server.client(me, ctx);
		await client.root(async (c) => {
			const ref = await c.get(ProjectWorktrees, { workspace: gitProject });
			await until(ref.snapshot, (snap) => snap.kind === "ready", ctx);

			assert.deepEqual(await ref.remove({ path: wtClean }, ctx), { kind: "removed" });
			assert.equal(await pathExists(wtClean), false);
			assert.equal(hasBranch(mainRepo, "feat/clean"), true);
			assert.deepEqual(await ref.remove({ path: wtClean }, ctx), { kind: "already-gone" });

			assert.deepEqual(await ref.remove({ path: wtDirty }, ctx), { kind: "removed" });
			assert.equal(await pathExists(wtDirty), false);
			assert.equal(hasBranch(mainRepo, "feat/dirty"), true);

			assert.deepEqual(await ref.remove({ path: wtLocked }, ctx), { kind: "removed" });
			assert.equal(await pathExists(wtLocked), false);
			assert.equal(hasBranch(mainRepo, "feat/locked"), true);

			assert.deepEqual(await ref.remove({ path: wtPrunable }, ctx), { kind: "removed" });
			assert.equal(hasBranch(mainRepo, "feat/prunable"), true);

			const remaining = await until(
				ref.snapshot,
				(snap) => snap.kind === "ready" && snap.worktrees.length === 1,
				ctx,
			);
			assert.equal(remaining.kind, "ready");
			assert.equal(remaining.worktrees[0]?.detached, true);
		}, ctx);
	});

	it("INV-003: denies non-members and restricts Viewers to read-only", async () => {
		const outsider = await person(server, { name: "Outsider" }, ctx);
		const outsiderClient = await server.client(outsider, ctx);
		await assert.rejects(
			() => outsiderClient.root((c) => c.get(ProjectWorktrees, { workspace: gitProject }), ctx),
			(err: unknown) => isChordError(err, "forbidden"),
		);

		const reader = await person(server, { name: "Viewer", in: [things.pi], role: "viewer" }, ctx);
		const readerClient = await server.client(reader, ctx);
		await readerClient.root(async (c) => {
			const ref = await c.get(ProjectWorktrees, { workspace: gitProject });
			const ready = await until(ref.snapshot, (snap) => snap.kind === "ready", ctx);
			assert.equal(ready.kind, "ready");
			assert.equal(ref.canRemove.value, false);
			assert.equal(ready.worktrees.length, 1);

			await assert.rejects(
				() => ref.remove({ path: wtDetached }, ctx),
				(err: unknown) => isChordError(err, "forbidden"),
			);
			assert.equal(await pathExists(wtDetached), true);
		}, ctx);
	});
});
