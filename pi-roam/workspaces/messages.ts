// The texts people read.

import { workspacesPlugin } from "./plugin.ts";

export const messages = workspacesPlugin.messages({
	en: {
		workspace: "Workspace",
		newSession: "New session",
		pullRequests: "GitHub pull requests",
		title: "Pull requests",
		showPulls: "Show GitHub pull requests",
		showPullsHint: "At the top of the sidebar while you are in this workspace.",
		owner: "Organisation or user",
		ownerHint: "Empty: all of GitHub",
		allOwners: "All of GitHub",
		badOwner: "A GitHub name has letters, digits and dashes only.",
		save: "Save",
		tickRead: "Read",
		tickEdit: "Edit",
		forReview: "Waiting for your review",
		mine: "Yours",
		none: "Nothing open for you.",
		loading: "Loading…",
		refresh: "Refresh pull requests",
		more: (count: number) => `${count} more on GitHub`,
		draft: "Draft",
		approved: "Approved",
		changes: "Changes requested",
		checksFailed: "Checks failed",
		checksPending: "Checks running",
		noGh: "GitHub's command line (gh) isn't installed on Pi's machine.",
		signIn: "Sign in to GitHub on Pi's machine: gh auth login",
		dropOut: "Drop here to move it out",
		moveTitle: (name: string, into: string) => `Move ${name} to ${into}?`,
		moveAct: "Move",
		notMoved: "It wasn't moved",
		losesThings: (names: string, unseen: number) =>
			`It loses what it gets from where it is now: ${names}${unseen === 0 ? "" : `${names === "" ? "" : " and "}${unseen} more`}.`,
		losesPeople: (names: string, unseen: number) =>
			`These lose access to it: ${names}${unseen === 0 ? "" : `${names === "" ? "" : " and "}${unseen} more`}.`,
		losesGroups: (count: number) => `Group roles and invites removed: ${count}.`,
		losesChoices: "Some of its settings name something it loses, and have to be picked again.",
		githubFailed: "GitHub didn't answer. Try again.",
	},
});
