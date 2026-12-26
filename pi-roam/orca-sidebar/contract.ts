// What the server and the page share: the Sessions selection and each project's git worktrees.

import {
	arr,
	bool,
	lit,
	method,
	nul,
	obj,
	Server,
	type Static,
	str,
	union,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { orcaSidebarPlugin } from "./plugin.ts";

/** Every live session below a workspace, the newest activity first: the footer's count and a folded project's. */
export const Sessions = orcaSidebarPlugin.selection("sessions", {
	kinds: [SessionWorkspace],
	depth: "below",
	sort: [{ by: "touchedAt", dir: "desc" }],
});

/** One linked (non-main, non-bare) git worktree belonging to a project's repository. */
export const Worktree = obj({
	path: str(),
	name: str(),
	branch: union([str(), nul()]),
	head: union([str(), nul()]),
	dirty: bool(),
	locked: bool(),
	prunable: bool(),
	detached: bool(),
});
export type Worktree = Static<typeof Worktree>;

/** Live worktree state for a project workspace. */
export const WorktreesSnapshot = union([
	obj({ kind: lit("loading") }),
	obj({ kind: lit("none") }),
	obj({ kind: lit("ready"), machine: MachineId, worktrees: arr(Worktree) }),
	obj({ kind: lit("failed"), message: str() }),
]);
export type WorktreesSnapshot = Static<typeof WorktreesSnapshot>;

/** Outcome of removing a linked worktree. */
export const RemoveWorktreeResult = union([obj({ kind: lit("removed") }), obj({ kind: lit("already-gone") })]);
export type RemoveWorktreeResult = Static<typeof RemoveWorktreeResult>;

/** Linked git worktrees for a project workspace, with refresh and removal. */
export const ProjectWorktrees = orcaSidebarPlugin.remote("worktrees", {
	version: 1,
	params: { workspace: WorkspaceId },
	hostAddress: () => Server(),
	admission: obj({ canRemove: bool() }),
	state: {
		snapshot: WorktreesSnapshot,
		canRemove: bool(),
	},
	methods: {
		refresh: method(obj({}), nul()),
		remove: method(obj({ path: str({ min: 1, max: 4096 }) }), RemoveWorktreeResult),
	},
});
