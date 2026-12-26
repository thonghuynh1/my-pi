// Where a repo keeps its plans: `.scratch/`, of the checkout a folder is in or of the main one it is a worktree of.

import { readdir, readFile, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

/** As code-viewer looks: so deep, and never into these. */
const DEPTH = 4;
const SKIPPED = new Set([".cache", ".git", "build", "coverage", "dist", "node_modules"]);
export const SPEC = "plan.spec.json";
/** The files of a plan whose changes show. */
export const PLAN_FILES = [
	SPEC,
	"plan.decisions.json",
	"plan.coverage.json",
	"plan.md",
	"verification.md",
	"feedback.md",
	"live.json",
] as const;

/** The folders under `root` with a plan's spec. */
export async function planFolders(root: string, depth = 0): Promise<string[]> {
	const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
	const below =
		depth === DEPTH
			? []
			: await Promise.all(
					entries
						.filter((entry) => entry.isDirectory() && !SKIPPED.has(entry.name))
						.map((entry) => planFolders(join(root, entry.name), depth + 1)),
				);
	const own = entries.some((entry) => entry.isFile() && entry.name === SPEC);
	return [...(own ? [root] : []), ...below.flat()];
}

/** The file of the plan in `folder` changed last (a task's as `tasks/<name>`), and when. */
export async function lastChange(folder: string): Promise<{ file: string; at: number }> {
	const tasks = await readdir(join(folder, "tasks")).catch(() => []);
	const files = [...PLAN_FILES, ...tasks.filter((name) => name.endsWith(".md")).map((name) => `tasks/${name}`)];
	const times = await Promise.all(
		files.map(async (file) => ({ file, at: (await stat(join(folder, file)).catch(() => undefined))?.mtimeMs ?? 0 })),
	);
	return times.reduce((last, each) => (each.at > last.at ? each : last), { file: "", at: 0 });
}

/** The checkouts `folder` may have plans in: the one it is in, then the main one where that is a worktree. */
async function checkouts(folder: string): Promise<string[]> {
	for (let at = resolve(folder); ; at = dirname(at)) {
		const git = await stat(join(at, ".git")).catch(() => undefined);
		if (git?.isDirectory()) return [at];
		if (git?.isFile()) {
			const to = /^gitdir:\s*(.+?)\s*$/m.exec(await readFile(join(at, ".git"), "utf8"))?.[1];
			const main =
				to === undefined ? undefined : /^(.*)[\\/]\.git[\\/]worktrees[\\/][^\\/]+$/.exec(resolve(at, to))?.[1];
			return main === undefined ? [at] : [at, main];
		}
		if (dirname(at) === at) return [resolve(folder)];
	}
}

export type Plans = { readonly root: string; readonly folders: readonly string[]; readonly at: number };

/**
 * The plans of the repo `folder` is in; undefined without any. A worktree may carry a copy of the main checkout's
 * records: the ones changed last are the ones worked with.
 */
export async function plansOf(folder: string): Promise<Plans | undefined> {
	const found: Plans[] = [];
	for (const checkout of await checkouts(folder)) {
		const root = join(checkout, ".scratch");
		const folders = await planFolders(root);
		if (folders.length === 0) continue;
		const changes = await Promise.all(folders.map(lastChange));
		found.push({ root, folders, at: Math.max(...changes.map(({ at }) => at)) });
	}
	return found.reduce<Plans | undefined>(
		(last, each) => (last === undefined || each.at > last.at ? each : last),
		undefined,
	);
}
