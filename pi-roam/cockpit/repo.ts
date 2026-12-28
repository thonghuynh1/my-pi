// Where a repo keeps its plans: `.scratch/`, of the checkout a folder is in, of the main one it is a worktree of,
// or of the sibling repos named in a home repo's `AGENTS.md` (`## Where repos live`).

import { readdir, readFile, stat } from "node:fs/promises";
import { hostname } from "node:os";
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
						.map((entry) => planFolders(join(entry.parentPath, entry.name), depth + 1)),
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

/** Parses sibling repo folders for `host` from a home repo's `AGENTS.md` `## Where repos live` table. */
export function parseHomeRepoPaths(agentsMd: string, host: string): string[] {
	const section = /^##\s+Where repos live\s*$/im.exec(agentsMd);
	if (section === null) return [];
	const after = agentsMd.slice(section.index + section[0].length);
	const lines = after.split(/\r?\n/);
	const needle = host.toLowerCase();
	let col = -1;
	const paths: string[] = [];
	for (const raw of lines) {
		const line = raw.trim();
		if (line.startsWith("## ")) break;
		if (!line.startsWith("|")) {
			if (col >= 0 && paths.length > 0) break;
			continue;
		}
		const cells = line
			.slice(1, line.endsWith("|") ? -1 : undefined)
			.split("|")
			.map((cell) => cell.trim());
		if (col < 0) {
			col = cells.findIndex(
				(cell) => cell.toLowerCase().includes(`\`${needle}\``) || cell.toLowerCase().includes(needle),
			);
			continue;
		}
		if (cells.every((cell) => /^:?-{2,}:?$/.test(cell))) continue;
		const name = (cells[0] ?? "").toLowerCase();
		if (name === "worktrees") continue;
		const cell = cells[col] ?? "";
		const match = /`([^`]+)`/.exec(cell);
		if (match === null) continue;
		const candidate = match[1].trim();
		if (candidate === "" || candidate.includes("<") || candidate.includes(">")) continue;
		paths.push(resolve(candidate));
	}
	return [...new Set(paths)];
}

/** Sibling checkouts declared in `checkout/AGENTS.md` (`## Where repos live`) that exist on disk. */
export async function homeRepos(checkout: string, host = hostname()): Promise<string[]> {
	const agentsMd = await readFile(join(checkout, "AGENTS.md"), "utf8").catch(() => undefined);
	if (agentsMd === undefined) return [];
	const self = resolve(checkout).toLowerCase();
	const candidates = parseHomeRepoPaths(agentsMd, host).filter((path) => path.toLowerCase() !== self);
	const existing = await Promise.all(
		candidates.map(async (path) => ((await stat(path).catch(() => undefined))?.isDirectory() ? path : undefined)),
	);
	return existing.filter((path): path is string => path !== undefined);
}

type RootPlans = { readonly root: string; readonly folders: readonly string[]; readonly at: number };

async function scanCheckout(checkout: string): Promise<RootPlans | undefined> {
	const root = join(checkout, ".scratch");
	const folders = await planFolders(root);
	if (folders.length === 0) return undefined;
	const changes = await Promise.all(folders.map(lastChange));
	return { root, folders, at: Math.max(...changes.map(({ at }) => at)) };
}

export type Plans = {
	readonly root: string;
	readonly roots: readonly string[];
	readonly folders: readonly string[];
	readonly at: number;
};

/**
 * The plans of the repo `folder` is in (plus sibling repos when `folder` is a home repo); undefined without any.
 * A worktree may carry a copy of the main checkout's records: between worktree and main, the ones changed last win.
 */
export async function plansOf(folder: string, host = hostname()): Promise<Plans | undefined> {
	const own = await checkouts(folder);
	const ownFound = (await Promise.all(own.map(scanCheckout))).filter((item): item is RootPlans => item !== undefined);
	const bestOwn = ownFound.reduce<RootPlans | undefined>(
		(last, each) => (last === undefined || each.at > last.at ? each : last),
		undefined,
	);
	const siblings = await homeRepos(own[0], host);
	const siblingFound = (await Promise.all(siblings.map(scanCheckout))).filter(
		(item): item is RootPlans => item !== undefined,
	);
	const all = [...(bestOwn === undefined ? [] : [bestOwn]), ...siblingFound];
	if (all.length === 0) return undefined;
	return {
		root: all[0].root,
		roots: all.map(({ root }) => root),
		folders: all.flatMap(({ folders }) => folders),
		at: Math.max(...all.map(({ at }) => at)),
	};
}
