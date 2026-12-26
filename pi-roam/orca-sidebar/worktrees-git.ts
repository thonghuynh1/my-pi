import { type Context, forbidden, invalid, PluginError } from "@earendil-works/pi-roam/v1";
import type { ExecutionEnv } from "@earendil-works/pi-roam/v1/server";
import type { MachinePlatform } from "@earendil-works/pi-roam/v1/server/environments";
import type { RemoveWorktreeResult, Worktree } from "./contract.ts";

/** One worktree entry parsed from `git worktree list --porcelain -z`. */
export type RawWorktree = {
	readonly path: string;
	readonly head: string | null;
	readonly branch: string | null;
	readonly detached: boolean;
	readonly bare: boolean;
	readonly locked: boolean;
	readonly prunable: boolean;
	readonly main: boolean;
};

/** Outcome of listing linked worktrees for a folder. */
export type ListWorktreesResult =
	| { readonly kind: "ok"; readonly worktrees: Worktree[] }
	| { readonly kind: "not-a-repo" }
	| { readonly kind: "failed"; readonly message: string };

const GIT_FLAGS = [
	"--no-optional-locks",
	"-c",
	"core.fsmonitor=false",
	"-c",
	"core.untrackedCache=false",
	"-c",
	"core.quotepath=off",
] as const;

const GIT_ENV: Record<string, string> = {
	GIT_OPTIONAL_LOCKS: "0",
	GIT_TERMINAL_PROMPT: "0",
	GIT_PAGER: "cat",
	LC_ALL: "C",
};

const LIST_TIMEOUT_MS = 15_000;
const STATUS_TIMEOUT_MS = 15_000;
const REMOVE_TIMEOUT_MS = 30_000;
const STATUS_CONCURRENCY = 4;

/** Normalizes a worktree path to its platform's native separator spelling without relying on host OS APIs. */
export function normalizeWorktreePath(rawPath: string, platform: MachinePlatform): string {
	if (platform === "windows") return normalizeWindowsPath(rawPath);
	return normalizePosixPath(rawPath);
}

/** Canonical comparison key for platform-aware worktree path equality (case-insensitive on Windows). */
export function canonicalWorktreeKey(rawPath: string, platform: MachinePlatform): string {
	const normalized = normalizeWorktreePath(rawPath, platform);
	if (platform === "windows") return normalized.replaceAll("\\", "/").toLowerCase();
	return normalized;
}

/** Parses NUL-delimited output from `git worktree list --porcelain -z`. */
export function parseWorktreesPorcelainZ(stdout: string): RawWorktree[] {
	if (stdout.length === 0) return [];
	const tokens = stdout.split("\0");
	const entries: RawWorktree[] = [];
	let current: {
		path: string;
		head: string | null;
		branch: string | null;
		detached: boolean;
		bare: boolean;
		locked: boolean;
		prunable: boolean;
		main: boolean;
	} | null = null;

	const flush = () => {
		if (current !== null) {
			entries.push(current);
			current = null;
		}
	};

	for (const token of tokens) {
		if (token.length === 0) {
			flush();
			continue;
		}
		if (token.startsWith("worktree ")) {
			flush();
			current = {
				path: token.slice("worktree ".length),
				head: null,
				branch: null,
				detached: false,
				bare: false,
				locked: false,
				prunable: false,
				main: entries.length === 0,
			};
			continue;
		}
		if (current === null) continue;
		if (token.startsWith("HEAD ")) {
			const sha = token.slice("HEAD ".length);
			current.head = sha.length > 0 ? sha : null;
		} else if (token.startsWith("branch ")) {
			const ref = token.slice("branch ".length);
			const branch = ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref;
			current.branch = branch.length > 0 ? branch : null;
		} else if (token === "detached") {
			current.detached = true;
		} else if (token === "bare") {
			current.bare = true;
		} else if (token === "locked" || token.startsWith("locked ")) {
			current.locked = true;
		} else if (token === "prunable" || token.startsWith("prunable ")) {
			current.prunable = true;
		}
	}
	flush();
	return entries;
}

/** Parses `git status --porcelain=v2` output to determine whether any tracked or untracked changes exist. */
export function parseStatusPorcelainV2(stdout: string): { readonly dirty: boolean } {
	if (stdout.length === 0) return { dirty: false };
	for (const line of stdout.split(/\r?\n|\0/)) {
		if (/^[12u?]\s/.test(line)) return { dirty: true };
	}
	return { dirty: false };
}

/** Compact display label for a worktree row: branch name, detached short SHA, or folder basename. */
export function worktreeDisplayName(wt: Pick<Worktree, "branch" | "detached" | "head" | "path">): string {
	if (wt.branch !== null && wt.branch.length > 0) return wt.branch;
	if (wt.detached && wt.head !== null && wt.head.length > 0) return `detached@${wt.head.slice(0, 7)}`;
	const segments = wt.path.split(/[\\/]+/).filter((part) => part.length > 0);
	return segments.at(-1) ?? wt.path;
}

/** Lists linked (non-main, non-bare) git worktrees and their dirty status for `folder`. */
export async function listLinkedWorktrees(
	env: ExecutionEnv,
	folder: string,
	platform: MachinePlatform,
	ctx: Context,
): Promise<ListWorktreesResult> {
	const listed = await runGit(env, folder, ["worktree", "list", "--porcelain", "-z"], ctx, LIST_TIMEOUT_MS);
	if (listed.kind === "spawn-error") {
		const present = await env.exists(folder, ctx);
		if (!present.ok || !present.value) return { kind: "not-a-repo" };
		return { kind: "failed", message: listed.message };
	}
	if (listed.exitCode !== 0) {
		if (isNotGitRepo(listed.stderr)) return { kind: "not-a-repo" };
		return { kind: "failed", message: formatGitError("git worktree list", listed.exitCode, listed.stderr) };
	}

	const linked = parseWorktreesPorcelainZ(listed.stdout).filter((entry) => !entry.main && !entry.bare);
	const worktrees = await mapLimited(linked, STATUS_CONCURRENCY, async (entry): Promise<Worktree> => {
		const normalizedPath = normalizeWorktreePath(entry.path, platform);
		let dirty = false;
		let prunable = entry.prunable;
		if (!prunable) {
			const status = await runGit(
				env,
				normalizedPath,
				["status", "--porcelain=v2", "--untracked-files=normal"],
				ctx,
				STATUS_TIMEOUT_MS,
			);
			if (status.kind === "ok" && status.exitCode === 0) {
				dirty = parseStatusPorcelainV2(status.stdout).dirty;
			} else if (status.kind === "spawn-error") {
				const exists = await env.exists(normalizedPath, ctx);
				if (exists.ok && !exists.value) prunable = true;
			}
		}
		return {
			path: normalizedPath,
			name: worktreeDisplayName({
				branch: entry.branch,
				detached: entry.detached,
				head: entry.head,
				path: normalizedPath,
			}),
			branch: entry.branch,
			head: entry.head,
			dirty,
			locked: entry.locked,
			prunable,
			detached: entry.detached,
		};
	});

	worktrees.sort(
		(a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) || a.path.localeCompare(b.path),
	);
	return { kind: "ok", worktrees };
}

/**
 * Removes a registered linked worktree without deleting any git branch.
 * Rejects main checkouts and bare repositories, returns `already-gone` for unregistered paths without touching disk,
 * and verifies both git metadata and disk folder state afterward.
 */
export async function removeLinkedWorktree(
	env: ExecutionEnv,
	folder: string,
	targetPath: string,
	platform: MachinePlatform,
	ctx: Context,
): Promise<RemoveWorktreeResult> {
	const entries = await readRegisteredWorktrees(env, folder, ctx);
	const targetKey = canonicalWorktreeKey(targetPath, platform);
	const match = entries.find((entry) => canonicalWorktreeKey(entry.path, platform) === targetKey);
	if (match === undefined) return { kind: "already-gone" };
	if (match.main) throw forbidden("Cannot remove the main checkout.");
	if (match.bare) throw forbidden("Cannot remove a bare repository.");

	const diskPath = normalizeWorktreePath(match.path, platform);

	if (match.prunable) {
		await runGit(env, folder, ["worktree", "prune", "--expire", "now"], ctx, REMOVE_TIMEOUT_MS);
		if (await isStillRegistered(env, folder, targetKey, platform, ctx)) {
			// Locked prunable worktrees are skipped by `prune`; force-remove or unlock+prune using git's registered path.
			const removed = await runGit(
				env,
				folder,
				["worktree", "remove", "--force", "--force", "--", match.path],
				ctx,
				REMOVE_TIMEOUT_MS,
			);
			if (await isStillRegistered(env, folder, targetKey, platform, ctx)) {
				if (match.locked) {
					await runGit(env, folder, ["worktree", "unlock", "--", match.path], ctx, REMOVE_TIMEOUT_MS);
					await runGit(env, folder, ["worktree", "prune", "--expire", "now"], ctx, REMOVE_TIMEOUT_MS);
				}
				if (await isStillRegistered(env, folder, targetKey, platform, ctx)) {
					const reason =
						removed.kind === "ok"
							? formatGitError("git worktree remove", removed.exitCode, removed.stderr)
							: removed.message;
					throw new PluginError("worktree-remove-failed", `Could not remove worktree: ${reason}`);
				}
			}
		}
		await ensureFolderRemoved(env, diskPath, ctx);
		return { kind: "removed" };
	}

	const removed = await runGit(
		env,
		folder,
		["worktree", "remove", "--force", "--force", "--", match.path],
		ctx,
		REMOVE_TIMEOUT_MS,
	);
	if (await isStillRegistered(env, folder, targetKey, platform, ctx)) {
		await env.remove(diskPath, { recursive: true, force: true }, ctx);
		if (match.locked) {
			await runGit(env, folder, ["worktree", "unlock", "--", match.path], ctx, REMOVE_TIMEOUT_MS);
		}
		await runGit(env, folder, ["worktree", "prune", "--expire", "now"], ctx, REMOVE_TIMEOUT_MS);
		if (await isStillRegistered(env, folder, targetKey, platform, ctx)) {
			const reason =
				removed.kind === "ok"
					? formatGitError("git worktree remove", removed.exitCode, removed.stderr)
					: removed.message;
			throw new PluginError("worktree-remove-failed", `Could not remove worktree: ${reason}`);
		}
	}

	await ensureFolderRemoved(env, diskPath, ctx);
	return { kind: "removed" };
}

type GitRunResult =
	| { readonly kind: "ok"; readonly exitCode: number; readonly stdout: string; readonly stderr: string }
	| { readonly kind: "spawn-error"; readonly message: string };

async function runGit(
	env: ExecutionEnv,
	cwd: string,
	args: readonly string[],
	ctx: Context,
	timeoutMs: number,
): Promise<GitRunResult> {
	let stdout = "";
	let stderr = "";
	const res = await env.exec(
		["git", ...GIT_FLAGS, ...args],
		{
			cwd,
			env: GIT_ENV,
			inheritEnv: true,
			timeout: timeoutMs,
			onOutput: (chunk, _ctx, info) => {
				if (info.stream === "stdout") stdout += chunk;
				else stderr += chunk;
			},
		},
		ctx,
	);
	if (!res.ok) {
		if (res.error.code === "aborted") throw res.error;
		return { kind: "spawn-error", message: res.error.message };
	}
	return { kind: "ok", exitCode: res.value.exitCode, stdout, stderr };
}

async function readRegisteredWorktrees(env: ExecutionEnv, folder: string, ctx: Context): Promise<RawWorktree[]> {
	const listed = await runGit(env, folder, ["worktree", "list", "--porcelain", "-z"], ctx, LIST_TIMEOUT_MS);
	if (listed.kind === "spawn-error") throw new PluginError("worktree-git-failed", listed.message);
	if (listed.exitCode !== 0) {
		if (isNotGitRepo(listed.stderr)) throw invalid("params", "Project folder is not a git repository.");
		throw new PluginError("worktree-git-failed", formatGitError("git worktree list", listed.exitCode, listed.stderr));
	}
	return parseWorktreesPorcelainZ(listed.stdout);
}

async function isStillRegistered(
	env: ExecutionEnv,
	folder: string,
	targetKey: string,
	platform: MachinePlatform,
	ctx: Context,
): Promise<boolean> {
	const entries = await readRegisteredWorktrees(env, folder, ctx);
	return entries.some((entry) => canonicalWorktreeKey(entry.path, platform) === targetKey);
}

async function ensureFolderRemoved(env: ExecutionEnv, diskPath: string, ctx: Context): Promise<void> {
	const firstCheck = await env.fileInfo(diskPath, ctx);
	if (!firstCheck.ok) return;
	await env.remove(diskPath, { recursive: true, force: true }, ctx);
	const secondCheck = await env.fileInfo(diskPath, ctx);
	if (secondCheck.ok) {
		throw new PluginError(
			"worktree-folder-locked",
			`Worktree was unregistered from git, but its folder at ${diskPath} could not be deleted (files may be in use).`,
		);
	}
}

function isNotGitRepo(stderr: string): boolean {
	return /not a git repository/i.test(stderr);
}

function formatGitError(command: string, exitCode: number, stderr: string): string {
	const trimmed = stderr.trim();
	return trimmed.length > 0 ? trimmed : `${command} failed (exit ${exitCode})`;
}

function resolveSegments(segments: readonly string[], rooted: boolean): string[] {
	const out: string[] = [];
	for (const segment of segments) {
		if (segment.length === 0 || segment === ".") continue;
		if (segment === "..") {
			if (out.length > 0 && out.at(-1) !== "..") out.pop();
			else if (!rooted) out.push("..");
		} else {
			out.push(segment);
		}
	}
	return out;
}

function normalizeWindowsPath(rawPath: string): string {
	const slashed = rawPath.replaceAll("/", "\\");
	const unc = /^\\\\([^\\]+)\\([^\\]+)(.*)$/.exec(slashed);
	if (unc !== null) {
		const [, host, share, rest = ""] = unc;
		const parts = resolveSegments(rest.split("\\"), true);
		return parts.length > 0 ? `\\\\${host}\\${share}\\${parts.join("\\")}` : `\\\\${host}\\${share}`;
	}
	const drive = /^([A-Za-z]):(\\)?(.*)$/.exec(slashed);
	if (drive !== null) {
		const [, letter = "", rootSlash, rest = ""] = drive;
		const rooted = rootSlash !== undefined;
		const parts = resolveSegments(rest.split("\\"), rooted);
		const prefix = `${letter.toUpperCase()}:`;
		if (rooted) return parts.length > 0 ? `${prefix}\\${parts.join("\\")}` : `${prefix}\\`;
		return parts.length > 0 ? `${prefix}${parts.join("\\")}` : prefix;
	}
	if (slashed.startsWith("\\")) {
		const parts = resolveSegments(slashed.split("\\"), true);
		return parts.length > 0 ? `\\${parts.join("\\")}` : "\\";
	}
	const parts = resolveSegments(slashed.split("\\"), false);
	return parts.length > 0 ? parts.join("\\") : ".";
}

function normalizePosixPath(rawPath: string): string {
	const rooted = rawPath.startsWith("/");
	const parts = resolveSegments(rawPath.split("/"), rooted);
	if (rooted) return parts.length > 0 ? `/${parts.join("/")}` : "/";
	return parts.length > 0 ? parts.join("/") : ".";
}

async function mapLimited<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
	if (items.length === 0) return [];
	const results = new Array<R>(items.length);
	let cursor = 0;
	const worker = async () => {
		while (true) {
			const index = cursor;
			cursor += 1;
			if (index >= items.length) return;
			results[index] = await fn(items[index]!);
		}
	};
	const count = Math.min(limit, items.length);
	await Promise.all(Array.from({ length: count }, worker));
	return results;
}
