// What the server and the page share: one remote for the Pi's owners. The server runs `gh` (argv only, never a shell),
// keeps the answers' disk cache and the remembered choices, watches the PR radar every few minutes (so the sidebar's
// GitHub button counts unseen feedback with no page open), and makes worktrees to start work in.

import {
	arr,
	bool,
	int,
	method,
	nul,
	num,
	obj,
	opt,
	Server,
	SessionId,
	type Static,
	str,
	union,
	unknown,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { githubPlugin } from "./plugin.ts";

/** The radar as last read: rows are `RadarPR`s (as JSON) (core/attention.ts), kept as GitHub answered them. */
export const RadarState = obj({
	/** When it was read (epoch ms), 0: never. */
	at: num(),
	viewer: str(),
	/** JSON of the rows. */
	rows: str(),
	warning: str(),
	/** Why the last read failed, "" if it didn't. */
	error: str(),
	loading: bool(),
});
export type RadarState = Static<typeof RadarState>;

export const GhAnswer = obj({ code: int(), stdout: str(), stderr: str() });

/** A repo checked out in a Pi project: where, on which machine. */
export const ProjectRepo = obj({
	workspace: WorkspaceId,
	repo: union([str(), nul()]),
	folder: str(),
	machine: str(),
	local: bool(),
});
export type ProjectRepo = Static<typeof ProjectRepo>;

/** Where work on an issue or PR starts: a worktree of the repo (made, or the one already there). */
export const Started = obj({ folder: str(), machine: str(), branch: str(), made: bool() });
export type Started = Static<typeof Started>;

/** The Pi projects the reader is in: their folders are where repos are checked out. */
export const Projects = githubPlugin.selection("projects", {
	kinds: [Project],
	depth: "below",
	sort: [{ by: "touchedAt", dir: "desc" }],
});

/** The sessions the reader may see: a review's state comes from its session's row. */
export const Sessions = githubPlugin.selection("sessions", {
	kinds: [SessionWorkspace],
	depth: "below",
	sort: [{ by: "touchedAt", dir: "desc" }],
});

/** A skill of a project's folder (`.agents/skills`, `.pi/skills`). */
export const Skill = obj({ name: str(), description: str() });

export const GitHub = githubPlugin.remote("github", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {
		radar: RadarState,
		/** JSON of the viewer's attention state (core/attention.ts `Attention`), shared by every page. */
		attention: str(),
		/** How many PRs on the radar have feedback the viewer hasn't seen. */
		unseen: int(),
	},
	methods: {
		/** `gh <args>` on the server's computer, `cwd` a folder there (else the home folder); at most 60 s. */
		gh: method(
			obj({ args: arr(str({ max: 100_000 }), { max: 80 }), cwd: opt(str({ max: 4096 })), input: opt(str()) }),
			GhAnswer,
		),
		/** Reads the radar again now (`force`), else only when it is older than a minute. */
		refreshRadar: method(obj({ force: opt(bool()) }), nul()),
		/** Replaces the viewer's attention state (dismiss, remove, restore). */
		setAttention: method(obj({ value: unknown() }), nul()),
		/** The viewer read `repo#number`'s thread up to `at` (ISO): its feedback until then is seen. */
		acknowledge: method(obj({ repo: str(), number: int(), at: str() }), nul()),
		/** A cached answer by key, `null` if none. */
		cacheGet: method(obj({ key: str({ max: 400 }) }), obj({ value: unknown() })),
		cacheSet: method(obj({ key: str({ max: 400 }), value: unknown() }), nul()),
		/** A remembered value (recent repos, the repo picked, project fields shown…), `null` if none. */
		memoryGet: method(obj({ key: str({ max: 200 }) }), obj({ value: unknown() })),
		memorySet: method(obj({ key: str({ max: 200 }), value: unknown() }), nul()),
		/** The GitHub repo of each Pi project the person is in (asked once per folder, then remembered). */
		projectRepos: method(obj({ workspaces: arr(WorkspaceId, { max: 200 }) }), obj({ repos: arr(ProjectRepo) })),
		/**
		 * A worktree to work on issue or PR `number` of `repo` in, next to the checkout `folder` (on the server's
		 * computer): the one already on its branch, else a new one (`dev/feat/<n>` for an issue, the PR's head branch).
		 */
		startWork: method(
			obj({
				folder: str({ max: 4096 }),
				repo: str(),
				number: int(),
				pr: bool(),
				head: opt(str({ max: 300 })),
			}),
			Started,
		),
		/** The skills in a Pi project's folder on the server's computer. */
		projectSkills: method(obj({ workspace: WorkspaceId }), obj({ skills: arr(Skill) })),
		/** Puts the task in front of a new session's agent, as this plugin's message. */
		brief: method(obj({ session: SessionId, text: str({ max: 20_000 }) }), nul()),
	},
});
