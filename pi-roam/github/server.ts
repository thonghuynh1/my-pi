// The server's part: runs gh for the owners' pages, keeps the answers' cache and the remembered choices under the Pi's
// data folder, reads the PR radar every few minutes, finds each project's GitHub repo and makes worktrees to start in.

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { type Ctx, defineFacet, invalid, type PiRoamPrincipal, reportError, untilAborted } from "@earendil-works/pi-roam/v1";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { admitOwner, OneThing, ServerRuntime, serveSelections } from "@earendil-works/pi-roam/v1/server";
import { nearestDefaults } from "@earendil-works/pi-roam/v1/server/sessions";
import { SessionControl } from "@earendil-works/pi-roam/v1/sessions";
import { GitHub, type ProjectRepo, Projects, type RadarState, Sessions } from "./contract.ts";
import { githubPlugin } from "./plugin.ts";
import {
	acknowledge,
	type Attention,
	NO_ATTENTION,
	type RadarPR,
	radar,
	trackFeedback,
	unseenCount,
} from "./core/attention.ts";
import type { Gh, GhResult } from "./core/gh.ts";
import { slug } from "./core/gh.ts";

const GH_TIMEOUT_MS = 60_000;
const RADAR_MS = 5 * 60_000;
const RADAR_FRESH_MS = 60_000;
const MISS_TTL_MS = 6 * 3_600_000;

/** Runs `command args` with no shell; never rejects. */
function run(command: string, args: readonly string[], cwd?: string, input?: string): Promise<GhResult> {
	return new Promise((resolve) => {
		const child = execFile(
			command,
			args,
			{
				cwd: cwd ?? homedir(),
				timeout: GH_TIMEOUT_MS,
				maxBuffer: 64 * 1024 * 1024,
				windowsHide: true,
				env: { ...process.env, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", NO_COLOR: "1", GIT_TERMINAL_PROMPT: "0" },
			},
			(error, stdout, stderr) => {
				const code = error ? (typeof error.code === "number" ? error.code : 1) : 0;
				resolve({ code, stdout: String(stdout), stderr: String(stderr || (error && code !== 0 ? error.message : "")) });
			},
		);
		if (input !== undefined) child.stdin?.end(input);
	});
}

const gh: Gh = (args) => run("gh", args);

/** A JSON file per key under `dir`, written whole (temp file, then rename). */
class Files {
	readonly dir: string;
	constructor(dir: string) {
		this.dir = dir;
	}
	#file(key: string) {
		const hash = createHash("sha256").update(key).digest("hex").slice(0, 16);
		return join(this.dir, `${key.replace(/[^\w.-]+/g, "_").slice(0, 100)}-${hash}.json`);
	}
	async get(key: string): Promise<unknown> {
		try {
			return JSON.parse(await readFile(this.#file(key), "utf8"));
		} catch {
			return null;
		}
	}
	async set(key: string, value: unknown): Promise<void> {
		await mkdir(this.dir, { recursive: true });
		const file = this.#file(key);
		const temp = `${file}.${process.pid}.tmp`;
		await writeFile(temp, JSON.stringify(value));
		await rename(temp, file);
	}
}

/** Herdr's attention state for `viewer`, if this computer's Herdr has one (its PR panel's dismissals and seen marks). */
async function herdrAttention(viewer: string): Promise<Attention | null> {
	try {
		const shared = JSON.parse(await readFile(join(homedir(), ".config", "herdr-app", "shared.json"), "utf8")) as Record<
			string,
			unknown
		>;
		const found = shared[`github-prs.attention.${viewer.toLowerCase()}`];
		return found && typeof found === "object" ? (found as Attention) : null;
	} catch {
		return null;
	}
}

export default defineFacet((host) => {
	serveSelections(host, [Projects, Sessions]);
	host.serve(
		GitHub,
		(_params, _principal, _admitted, self) => {
			const runtime = self.registry(ServerRuntime);
			const root = () => join(runtime.value.dataDir, "tp.github");
			const cache = () => new Files(join(root(), "cache"));
			const memory = () => new Files(join(root(), "memory"));
			const radarState = self.writable<RadarState>({ at: 0, viewer: "", rows: "[]", warning: "", error: "", loading: false });
			const attention = self.writable<Attention>(NO_ATTENTION);
			const unseen = self.writable(0);
			let reading: Promise<void> | undefined;

			const attentionKey = (viewer: string) => `attention.${viewer.toLowerCase()}`;
			const recount = () => {
				const { viewer, rows } = radarState.value;
				const count = unseenCount(JSON.parse(rows) as RadarPR[], viewer, attention.value);
				if (count !== unseen.value) unseen.set(count);
			};
			const saveAttention = async (next: Attention) => {
				attention.set(next);
				recount();
				const { viewer } = radarState.value;
				if (viewer) await memory().set(attentionKey(viewer), next);
			};
			/** The viewer's state: kept here, else Herdr's, else none. */
			const loadAttention = async (viewer: string): Promise<Attention> =>
				((await memory().get(attentionKey(viewer))) as Attention | null) ?? (await herdrAttention(viewer)) ?? NO_ATTENTION;

			const readRadar = (force: boolean): Promise<void> => {
				if (reading) return reading;
				if (!force && Date.now() - radarState.value.at < RADAR_FRESH_MS) return Promise.resolve();
				reading = (async () => {
					radarState.set({ ...radarState.value, loading: true });
					try {
						const result = await radar(gh);
						if (!result) return;
						const viewerChanged = result.viewer !== radarState.value.viewer;
						const state = viewerChanged ? await loadAttention(result.viewer) : attention.value;
						const next: RadarState = {
							at: Date.now(),
							viewer: result.viewer,
							rows: JSON.stringify(result.rows),
							warning: result.warning,
							error: "",
							loading: false,
						};
						radarState.set(next);
						await cache().set("radar", next);
						await saveAttention(trackFeedback(result.rows, result.viewer, state));
					} catch (error) {
						radarState.set({ ...radarState.value, loading: false, error: String((error as Error)?.message ?? error) });
					} finally {
						reading = undefined;
					}
				})();
				return reading;
			};

			self.onLive(async (ctx) => {
				// The last reading at once, then GitHub behind it.
				const kept = (await cache().get("radar")) as RadarState | null;
				if (kept?.viewer) {
					radarState.set({ ...kept, loading: false });
					attention.set(await loadAttention(kept.viewer));
					recount();
				}
				const look = () => void readRadar(false).catch((error) => reportError("github: the radar", error));
				look();
				const timer = setInterval(look, RADAR_MS);
				try {
					await untilAborted(ctx);
				} finally {
					clearInterval(timer);
				}
			});

			const thisDevice = async (ctx: Ctx<PiRoamPrincipal>) =>
				String((await ctx.get(OneThing, { kind: ThisDevice.name })).thing.value);

			/** The GitHub repo in `folder` (remembered; a definite "not a GitHub repo" for six hours). */
			const repoIn = async (folder: string): Promise<string | null> => {
				const folders = ((await memory().get("folders")) as Record<string, string> | null) ?? {};
				if (folders[folder]) return folders[folder]!;
				const misses = ((await memory().get("misses")) as Record<string, number> | null) ?? {};
				if (Date.now() - (misses[folder] ?? 0) < MISS_TTL_MS) return null;
				if (!existsSync(folder)) return null;
				const r = await run("gh", ["repo", "view", "--json", "nameWithOwner", "-q", ".nameWithOwner"], folder);
				if (r.code === 0 && r.stdout.trim()) {
					await memory().set("folders", { ...folders, [folder]: r.stdout.trim() });
					return r.stdout.trim();
				}
				if (/not a git repository|no git remotes|none of the git remotes/i.test(r.stderr))
					await memory().set("misses", { ...misses, [folder]: Date.now() });
				return null;
			};

			return {
				radar: self.derive([radarState], ([now]) => ({ ...now })),
				attention: self.derive([attention], ([now]) => JSON.stringify(now)),
				unseen: self.derive([unseen], ([now]) => now),
				gh: async ({ args, cwd, input }) => {
					if (cwd !== undefined && !existsSync(cwd)) throw invalid("args", `github: no folder ${cwd}`);
					return run("gh", args, cwd, input);
				},
				refreshRadar: async ({ force }) => {
					await readRadar(force === true);
					return null;
				},
				setAttention: async ({ value }) => {
					await saveAttention(value as Attention);
					return null;
				},
				acknowledge: async ({ repo, number, at }) => {
					await saveAttention(acknowledge(attention.value, repo, number, at));
					return null;
				},
				cacheGet: async ({ key }) => ({ value: await cache().get(key) }),
				cacheSet: async ({ key, value }) => {
					await cache().set(key, value);
					return null;
				},
				memoryGet: async ({ key }) => ({ value: await memory().get(`m.${key}`) }),
				memorySet: async ({ key, value }) => {
					await memory().set(`m.${key}`, value);
					return null;
				},
				projectRepos: async ({ workspaces }, ctx) => {
					const local = await thisDevice(ctx);
					const repos: ProjectRepo[] = [];
					for (const workspace of workspaces) {
						try {
							const defaults = await nearestDefaults(workspace, ctx);
							if (defaults.location?.kind !== "folder") continue;
							const { machine, folder } = defaults.location.location;
							const here = String(machine) === local;
							repos.push({
								workspace,
								repo: here ? await repoIn(folder) : null,
								folder,
								machine: String(machine),
								local: here,
							});
						} catch {
							// A project the person may not read, or gone: left out.
						}
					}
					return { repos };
				},
				startWork: async ({ folder, repo, number, pr, head }, ctx) => {
					const machine = await thisDevice(ctx);
					const git = async (args: string[]) => {
						const r = await run("git", ["-C", folder, ...args]);
						if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || `git ${args[0]} failed`);
						return r.stdout;
					};
					const branch = pr ? head : `dev/feat/${number}`;
					if (!branch) throw invalid("args", "github: the PR's head branch is unknown");
					await git(["check-ref-format", "--branch", branch]);
					// A worktree already on the branch is the one to work in.
					const listed = await git(["worktree", "list", "--porcelain"]);
					for (const block of listed.split(/\r?\n\r?\n/)) {
						const path = /^worktree (.+)$/m.exec(block)?.[1];
						if (path && new RegExp(`^branch refs/heads/${branch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "m").test(block))
							return { folder: path, machine, branch, made: false };
					}
					const name = repo.split("/")[1] ?? "repo";
					const path = join(homedir(), ".herdr", "worktrees", name, slug(branch) || `item-${number}`);
					const local = (await run("git", ["-C", folder, "show-ref", "--verify", "--quiet", `refs/heads/${branch}`])).code === 0;
					if (local) await git(["worktree", "add", path, branch]);
					else {
						const fetched = await run("git", ["-C", folder, "fetch", "origin", `+refs/heads/${branch}:refs/remotes/origin/${branch}`]);
						if (fetched.code === 0) await git(["worktree", "add", "--track", "-b", branch, path, `origin/${branch}`]);
						else if (pr) throw new Error(`The PR's branch ${branch} isn't on origin (a fork?): check it out by hand.`);
						else {
							await run("git", ["-C", folder, "fetch", "origin"]);
							const base = (await run("git", ["-C", folder, "rev-parse", "--abbrev-ref", "origin/HEAD"])).stdout.trim() || "HEAD";
							await git(["worktree", "add", "--no-track", "-b", branch, path, base]);
						}
					}
					// Herdr's sidebar reads these to show the issue and PR on the worktree.
					await run("git", ["-C", folder, "config", `branch.${branch}.${pr ? "herdr-pr" : "herdr-issue"}`, `${repo}#${number}`]);
					return { folder: path, machine, branch, made: true };
				},
				projectSkills: async ({ workspace }, ctx) => {
					const defaults = await nearestDefaults(workspace, ctx);
					if (defaults.location?.kind !== "folder") return { skills: [] };
					if (String(defaults.location.location.machine) !== (await thisDevice(ctx))) return { skills: [] };
					const { folder } = defaults.location.location;
					const skills = new Map<string, { name: string; description: string }>();
					for (const dir of [join(folder, ".agents", "skills"), join(folder, ".pi", "skills")]) {
						const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
						for (const entry of entries) {
							if (!entry.isDirectory()) continue;
							const text = await readFile(join(dir, entry.name, "SKILL.md"), "utf8").catch(() => null);
							if (text === null) continue;
							const head = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? "";
							const name = /^name:\s*(.+)$/m.exec(head)?.[1]?.trim() || entry.name;
							const description = /^description:\s*(.+)$/m.exec(head)?.[1]?.trim() ?? "";
							if (!skills.has(name)) skills.set(name, { name, description: description.slice(0, 400) });
						}
					}
					return { skills: [...skills.values()].sort((a, b) => a.name.localeCompare(b.name)) };
				},
				brief: async ({ session, text }, ctx) => {
					await runtime.value.host.root(async (root) => {
						await (await root.get(SessionControl, { session })).send(
							{
								text,
								author: { kind: "plugin", plugin: githubPlugin.name, name: "GitHub" },
								requestId: createHash("sha256").update(`${session}:${text}`).digest("hex").slice(0, 32),
								whenBusy: "followUp",
							},
							root,
						);
					}, ctx);
					return null;
				},
			};
		},
		{ admit: admitOwner },
	);
});
