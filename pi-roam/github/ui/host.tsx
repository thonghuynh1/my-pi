// What every part of the GitHub modal shares (Herdr's Issues view's host): the server's remote and its calls, the
// route, the repo picked and the repos known, who is signed in to gh, and Start. One provider per modal.

import { type Context, PI_WORKSPACE, sessionOf, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { useAction, useHeld, useLinks, useSelection, useWorkspace, type ViewRoute } from "@earendil-works/pi-roam/v1/web";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { GitHub, type ProjectRepo, Projects } from "../contract.ts";
import { type Attention, NO_ATTENTION, type RadarPR } from "../core/attention.ts";
import { type GhResult, ghMessage } from "../core/gh.ts";
import { githubPlugin } from "../plugin.ts";
import type { GitHubRoute, ItemRef, Tab } from "./route.ts";

const ALL_READ = ["radar", "attention", "unseen"] as const;
const SCREEN = { workspace: PI_WORKSPACE, screen: githubPlugin.id("projects") } as const;
const REPOS_TTL = 30 * 60_000;

/** A repo the picker offers: by name, the folder it is checked out in here (if any), whether it is private. */
export type KnownRepo = { readonly repo: string; readonly folder?: string; readonly project?: WorkspaceId; readonly private?: boolean };

/** An issue or PR to start work on: what Start needs of a list row. */
export type StartItem = {
	readonly repo: string;
	readonly number: number;
	readonly title: string;
	readonly pr: boolean;
	readonly head?: string;
	readonly url?: string;
	readonly body?: string;
};

export type GitHubHost = {
	/** The remote's calls, each with the page's context. */
	readonly gh: (args: readonly string[], cwd?: string) => Promise<GhResult>;
	/** `gh <args>`'s JSON; throws its message when it fails. */
	readonly ghJson: <T = unknown>(args: readonly string[], cwd?: string) => Promise<T>;
	readonly cacheGet: <T = unknown>(key: string) => Promise<T | null>;
	readonly cacheSet: (key: string, value: unknown) => Promise<void>;
	readonly memoryGet: <T = unknown>(key: string) => Promise<T | null>;
	readonly memorySet: (key: string, value: unknown) => Promise<void>;
	/** The radar, the viewer's attention and their writes. */
	readonly radar: { readonly at: number; readonly viewer: string; readonly rows: readonly RadarPR[]; readonly warning: string; readonly error: string; readonly loading: boolean };
	readonly attention: Attention;
	readonly setAttention: (next: Attention) => Promise<void>;
	readonly acknowledge: (repo: string, number: number, at: string) => Promise<void>;
	readonly refreshRadar: (force: boolean) => Promise<void>;
	/** The gh login (the radar's viewer), "" while unknown. */
	readonly me: string;
	/** The route: its tab and open item. */
	readonly route: GitHubRoute;
	readonly setTab: (tab: Tab) => void;
	readonly openItem: (item: ItemRef) => void;
	readonly closeItem: () => void;
	readonly close: () => void;
	/** The repo picked for the Issues, PRs and Projects tabs; `null` while none. */
	readonly repo: string | null;
	readonly pickRepo: (repo: string) => void;
	/** Repos checked out in the person's projects, the recent ones and every repo the login sees. */
	readonly projectRepos: readonly KnownRepo[];
	readonly recent: readonly string[];
	readonly allRepos: readonly KnownRepo[] | null;
	/** The local checkout of `repo`, if a project has one. */
	readonly checkout: (repo: string) => KnownRepo | undefined;
	/** Starts work on an item: a worktree for it, then a new session there with the task. */
	readonly start: (item: StartItem) => Promise<void>;
	/** What Start is doing now, or its failure. */
	readonly starting: { readonly item: StartItem; readonly error?: string } | null;
	readonly openUrl: (url: string) => void;
	/** The person's Pi projects, by name. */
	readonly projects: readonly { readonly workspace: WorkspaceId; readonly name: string }[];
	/** Makes a session and tells it its task; resolves its id once made. */
	readonly launch: (launch: Launch) => Promise<WorkspaceId | undefined>;
	/** A short line the frame shows (a review sent, a failure). */
	readonly notice: string | null;
	readonly setNotice: (text: string | null) => void;
	/** The skills in a project's folder. */
	readonly skillsOf: (project: WorkspaceId) => Promise<readonly { readonly name: string; readonly description: string }[]>;
};

const Host = createContext<GitHubHost | null>(null);

export function useGitHub(): GitHubHost {
	const host = useContext(Host);
	if (host === null) throw new Error("github: useGitHub outside its provider");
	return host;
}

/** The radar's held state alone, for the sidebar's button. */
export function useGitHubCount(): number | undefined {
	const hold = useHeld(GitHub, {}, ["unseen"]);
	return hold.kind === "ready" ? hold.held.data.unseen : undefined;
}

function parse<T>(text: string, fallback: T): T {
	try {
		return JSON.parse(text) as T;
	} catch {
		return fallback;
	}
}

export function GitHubProvider({
	route,
	close,
	children,
}: {
	readonly route: ViewRoute<GitHubRoute>;
	readonly close: () => void;
	readonly children: ReactNode;
}) {
	const hold = useHeld(GitHub, {}, ALL_READ);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const heldRef = useRef(held);
	heldRef.current = held;
	const { overlap } = useAction(held);
	const links = useLinks();

	/** Runs `fn` with the remote and a context; throws its refusal. */
	const call = useCallback(
		async <T,>(fn: (plain: NonNullable<typeof held>["plain"], ctx: Context) => Promise<T>): Promise<T> => {
			const now = heldRef.current;
			if (now === undefined) throw new Error("GitHub isn't connected yet");
			const result = await overlap((ctx) => fn(now.plain, ctx));
			if (result.kind === "failed") throw new Error(result.error);
			return result.value;
		},
		[overlap],
	);

	const gh = useCallback(
		(args: readonly string[], cwd?: string) =>
			call((plain, ctx) => plain.gh({ args: [...args], ...(cwd === undefined ? {} : { cwd }) }, ctx)),
		[call],
	);
	const ghJson = useCallback(
		async <T,>(args: readonly string[], cwd?: string): Promise<T> => {
			const r = await gh(args, cwd);
			if (r.code !== 0) throw new Error(ghMessage(r));
			return JSON.parse(r.stdout || "null") as T;
		},
		[gh],
	);
	const cacheGet = useCallback(
		async <T,>(key: string) => (await call((plain, ctx) => plain.cacheGet({ key }, ctx))).value as T | null,
		[call],
	);
	const cacheSet = useCallback(
		async (key: string, value: unknown) => {
			await call((plain, ctx) => plain.cacheSet({ key, value }, ctx));
		},
		[call],
	);
	const memoryGet = useCallback(
		async <T,>(key: string) => (await call((plain, ctx) => plain.memoryGet({ key }, ctx))).value as T | null,
		[call],
	);
	const memorySet = useCallback(
		async (key: string, value: unknown) => {
			await call((plain, ctx) => plain.memorySet({ key, value }, ctx));
		},
		[call],
	);

	const data = held?.data;
	const radar = useMemo(
		() =>
			data === undefined
				? { at: 0, viewer: "", rows: [] as RadarPR[], warning: "", error: "", loading: true }
				: { ...data.radar, rows: parse<RadarPR[]>(data.radar.rows, []) },
		[data],
	);
	const attention = useMemo(() => (data === undefined ? NO_ATTENTION : parse(data.attention, NO_ATTENTION)), [data]);

	// The repos: the person's projects (each folder's repo, asked once), recent picks, every repo of the login.
	const projects = useSelection(Projects, SCREEN);
	const projectIds = useMemo(
		() => (projects.kind === "ready" ? projects.rows.map((row) => row.row as WorkspaceId) : []),
		[projects],
	);
	const [found, setFound] = useState<readonly ProjectRepo[]>([]);
	const idsKey = projectIds.join(",");
	const projectList = useMemo(
		() => (projects.kind === "ready" ? projects.rows.map((row) => ({ workspace: row.row as WorkspaceId, name: row.name })) : []),
		[projects],
	);
	useEffect(() => {
		if (held === undefined || projectIds.length === 0) return;
		let live = true;
		void call((plain, ctx) => plain.projectRepos({ workspaces: [...projectIds] }, ctx))
			.then(({ repos }) => live && setFound(repos))
			.catch(() => {});
		return () => {
			live = false;
		};
		// biome-ignore lint/correctness/useExhaustiveDependencies: asked again when the projects change.
	}, [idsKey, held === undefined]);
	const projectRepos = useMemo(() => {
		const byRepo = new Map<string, KnownRepo>();
		for (const each of found)
			if (each.repo !== null && each.local && !byRepo.has(each.repo))
				byRepo.set(each.repo, { repo: each.repo, folder: each.folder, project: each.workspace });
		return [...byRepo.values()].sort((a, b) => a.repo.localeCompare(b.repo));
	}, [found]);

	const [recent, setRecent] = useState<readonly string[]>([]);
	const [repo, setRepo] = useState<string | null>(null);
	const [allRepos, setAllRepos] = useState<readonly KnownRepo[] | null>(null);
	useEffect(() => {
		if (held === undefined) return;
		void (async () => {
			const [picked, kept] = await Promise.all([
				memoryGet<string>("selected").catch(() => null),
				memoryGet<string[]>("recent").catch(() => null),
			]);
			setRecent(kept ?? []);
			setRepo((now) => now ?? picked ?? null);
			const all = await memoryGet<{ at: number; list: KnownRepo[] }>("allRepos").catch(() => null);
			if (all) setAllRepos(all.list);
			if (!all || Date.now() - all.at > REPOS_TTL) {
				const r = await gh([
					"api",
					"--paginate",
					"user/repos?per_page=100&sort=pushed&affiliation=owner,collaborator,organization_member",
					"-q",
					".[] | [.full_name, (.private | tostring)] | @tsv",
				]).catch(() => null);
				if (r?.code !== 0) return;
				const list = r.stdout
					.split("\n")
					.filter(Boolean)
					.map((line) => {
						const [name, priv] = line.split("\t");
						return { repo: name ?? "", private: priv === "true" };
					})
					.filter((each) => each.repo);
				if (list.length) {
					setAllRepos(list);
					await memorySet("allRepos", { at: Date.now(), list });
				}
			}
		})();
		// biome-ignore lint/correctness/useExhaustiveDependencies: once the remote is held.
	}, [held === undefined]);
	// No pick yet: the first project's repo.
	useEffect(() => {
		if (repo === null && projectRepos[0] !== undefined) setRepo(projectRepos[0].repo);
	}, [repo, projectRepos]);

	const pickRepo = useCallback(
		(next: string) => {
			setRepo(next);
			setRecent((now) => {
				const list = [next, ...now.filter((each) => each !== next)].slice(0, 6);
				void memorySet("recent", list).catch(() => {});
				return list;
			});
			void memorySet("selected", next).catch(() => {});
		},
		[memorySet],
	);

	const checkout = useCallback(
		(name: string) => projectRepos.find((each) => each.repo.toLowerCase() === name.toLowerCase()),
		[projectRepos],
	);

	const [starting, setStarting] = useState<GitHubHost["starting"]>(null);
	const [notice, setNotice] = useState<string | null>(null);
	// Sessions to make, one at a time: each in its project, then told its task.
	const [queue, setQueue] = useState<readonly Launch[]>([]);
	const launch = useCallback(
		(next: Launch) =>
			new Promise<WorkspaceId | undefined>((resolve) => {
				setQueue((now) => [...now, { ...next, resolve }]);
			}),
		[],
	);
	const made = useCallback(
		async (session: WorkspaceId | undefined, error?: string) => {
			const [first] = queue;
			setQueue((now) => now.slice(1));
			if (first === undefined) return;
			if (session !== undefined)
				await call((plain, ctx) => plain.brief({ session: sessionOf(session), text: first.text }, ctx)).catch(
					() => {},
				);
			else setNotice(error ?? "The session wasn't made.");
			first.resolve?.(session);
		},
		[queue, call],
	);
	const start = useCallback(
		async (item: StartItem) => {
			const known = checkout(item.repo);
			if (known?.folder === undefined || known.project === undefined) {
				setStarting({
					item,
					error: `No checkout of ${item.repo} is known here. Add a Pi project in a clone of it, then Start.`,
				});
				return;
			}
			setStarting({ item });
			try {
				const started = await call((plain, ctx) =>
					plain.startWork(
						{
							folder: known.folder!,
							repo: item.repo,
							number: item.number,
							pr: item.pr,
							...(item.head === undefined ? {} : { head: item.head }),
						},
						ctx,
					),
				);
				const kind = item.pr ? "pull request" : "issue";
				const text = [
					`Work on ${kind} ${item.repo}#${item.number}: ${item.title}`,
					item.url ?? "",
					`You are in a worktree on branch \`${started.branch}\`${started.made ? " (just made)" : ""}.`,
					`Read it first with \`gh ${item.pr ? "pr" : "issue"} view ${item.number} -R ${item.repo} --comments\`.`,
				]
					.filter(Boolean)
					.join("\n");
				const session = await launch({
					project: known.project,
					name: `#${item.number} ${item.title}`,
					model: undefined,
					location: { machine: started.machine, folder: started.folder },
					text,
				});
				if (session === undefined) setStarting({ item, error: "The session wasn't made." });
				else {
					setStarting(null);
					links.open({ kind: "workspace", workspace: session });
				}
			} catch (error) {
				setStarting({ item, error: (error as Error).message });
			}
		},
		[call, checkout, launch, links],
	);

	const openUrl = useCallback((url: string) => {
		window.open(url, "_blank", "noopener,noreferrer");
	}, []);

	const value = useMemo<GitHubHost>(
		() => ({
			gh,
			ghJson,
			cacheGet,
			cacheSet,
			memoryGet,
			memorySet,
			radar,
			attention,
			setAttention: async (next) => {
				await call((plain, ctx) => plain.setAttention({ value: next }, ctx));
			},
			acknowledge: async (r, number, at) => {
				await call((plain, ctx) => plain.acknowledge({ repo: r, number, at }, ctx));
			},
			refreshRadar: async (force) => {
				await call((plain, ctx) => plain.refreshRadar({ force }, ctx));
			},
			me: radar.viewer,
			route: route.value,
			setTab: (tab) => route.go({ tab }),
			openItem: (item) => route.go({ tab: route.value.tab, item }),
			closeItem: () => route.go({ tab: route.value.tab }),
			close,
			repo,
			pickRepo,
			projectRepos,
			recent,
			allRepos,
			checkout,
			start,
			starting,
			openUrl,
			projects: projectList,
			launch,
			notice,
			setNotice,
			skillsOf: async (project) =>
				(await call((plain, ctx) => plain.projectSkills({ workspace: project }, ctx))).skills,
		}),
		[
			gh,
			ghJson,
			cacheGet,
			cacheSet,
			memoryGet,
			memorySet,
			radar,
			attention,
			call,
			route,
			close,
			repo,
			pickRepo,
			projectRepos,
			recent,
			allRepos,
			checkout,
			start,
			starting,
			openUrl,
			projectList,
			launch,
			notice,
		],
	);
	return (
		<Host.Provider value={value}>
			{children}
			{queue[0] === undefined ? null : <MakeSession key={queue.length + queue[0].name} launch={queue[0]} onMade={made} />}
		</Host.Provider>
	);
}

const INFO = ["info"] as const;

/** A session to make: in `project`, named `name`, its model (`undefined`: the project's Session defaults), where it
 * works (`undefined`: the project's defaults), and the task it is told once made. */
export type Launch = {
	readonly project: WorkspaceId;
	readonly name: string;
	readonly model: ModelChoice | null | undefined;
	readonly location: { readonly machine: string; readonly folder: string } | undefined;
	readonly text: string;
	readonly resolve?: (session: WorkspaceId | undefined) => void;
};

/** Makes the first launch's session in its project, once the project's make is known. */
function MakeSession({
	launch,
	onMade,
}: {
	readonly launch: Launch;
	readonly onMade: (session: WorkspaceId | undefined, error?: string) => void;
}) {
	const place = useWorkspace(launch.project, INFO);
	const { run } = useAction(place.kind === "ready" ? place.held : undefined);
	const once = useRef(false);
	useEffect(() => {
		if (once.current) return;
		if (place.kind === "failed" || place.kind === "unavailable") {
			once.current = true;
			onMade(undefined, "The project can't be opened here.");
			return;
		}
		if (place.kind !== "ready") return;
		const make = place.held.can.make;
		once.current = true;
		if (make === undefined) {
			onMade(undefined, "You can't make sessions in that project.");
			return;
		}
		void run(async (ctx) => {
			const { workspace } = await make.makeWorkspace(
				{
					kind: SessionWorkspace.name,
					name: launch.name.slice(0, 120),
					input: {
						...(launch.model ? { model: launch.model } : {}),
						...(launch.location === undefined
							? {}
							: {
									location: {
										kind: "folder",
										location: { machine: launch.location.machine as never, folder: launch.location.folder },
									},
								}),
					},
				},
				ctx,
			);
			return workspace;
		}).then((result) =>
			result.kind === "done"
				? onMade(result.value)
				: onMade(undefined, result.kind === "failed" ? result.error : undefined),
		);
	}, [place, run, launch, onMade]);
	return null;
}
