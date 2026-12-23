// The workspace kind (a group of projects and sessions) and the pull requests a place can show atop the sidebar.

import {
	admin,
	arr,
	bool,
	editor,
	type IdOf,
	int,
	lit,
	method,
	obj,
	oneOf,
	opt,
	type Static,
	str,
	union,
	viewer,
} from "@earendil-works/pi-roam/v1";
import { messages } from "./messages.ts";
import { workspacesPlugin } from "./plugin.ts";

/** A GitHub organisation or user; empty: all of GitHub. */
export const Owner = str({ max: 39, pattern: "^[A-Za-z0-9-]*$" });

/** The workspace's own view: a new session in it. */
export const WorkspaceView = workspacesPlugin.view("workspace");

export const WorkspaceInput = obj({ pullRequests: opt(obj({ owner: Owner })) });
export type WorkspaceInput = Static<typeof WorkspaceInput>;

/** A group of projects and sessions; `pullRequests` makes it with a `PullRequests` for that owner. */
export const WorkspaceKind = workspacesPlugin.workspace("workspace", {
	leaf: false,
	// Admin, as `PullRequests`: it may come with one.
	make: { atLeast: admin, for: "people" },
	input: WorkspaceInput,
	showsThings: true,
});

/** One open pull request. */
export const Pull = obj({
	url: str(),
	title: str(),
	repository: str(),
	number: int(),
	draft: bool(),
	checks: oneOf("none", "pending", "passed", "failed"),
	review: oneOf("none", "approved", "changes"),
});
export type Pull = Static<typeof Pull>;

/** The pull requests waiting for the person's review and their own, with how many there are of each on GitHub. */
export const Pulls = obj({
	review: arr(Pull),
	reviewCount: int(),
	mine: arr(Pull),
	mineCount: int(),
});
export type Pulls = Static<typeof Pulls>;

/** Why GitHub gave nothing: no `gh` on the machine, not signed in, or no answer. */
export const Failure = oneOf("missing", "signed-out", "failed");
export type Failure = Static<typeof Failure>;

/** What a read answers. */
export const PullsAnswer = union([
	obj({ kind: lit("ready"), pulls: Pulls }),
	obj({ kind: lit("failed"), reason: Failure }),
]);
export type PullsAnswer = Static<typeof PullsAnswer>;

export const PullRequestsInput = obj({ owner: opt(Owner) });
export type PullRequestsInput = Static<typeof PullRequestsInput>;

/**
 * The open pull requests of the account `gh` is signed in to on Pi's machine. An Admin makes one: whoever may read it
 * sees that account's pull requests.
 */
export const PullRequests = workspacesPlugin.thing("pull-requests", {
	version: 1,
	make: { atLeast: admin, for: "people" },
	state: { owner: Owner },
	methods: {
		/** Reads them from GitHub; an answer under a minute old is given again unless `fresh`. */
		pulls: method(obj({ fresh: bool() }), PullsAnswer),
		setOwner: method(obj({ owner: Owner })),
	},
	ticks: {
		read: { label: messages.message("tickRead"), for: "people", gives: ["owner", "pulls"], atLeast: viewer },
		edit: { label: messages.message("tickEdit"), for: "people", gives: ["read", "setOwner"], atLeast: editor },
	},
	input: PullRequestsInput,
});

export type PullRequestsId = IdOf<typeof PullRequests>;
export const PullRequestsId = str<PullRequestsId>();
