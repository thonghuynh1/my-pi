// The texts people read.

import { orcaSidebarPlugin } from "./plugin.ts";

export const messages = orcaSidebarPlugin.messages({
	en: {
		home: "Home",
		brand: "Pi Roam",
		collapse: "Collapse sidebar",
		expand: "Expand sidebar",
		settings: "Settings",
		archive: "Archive",
		archived: "Archived",
		nothingArchived: "Nothing archived.",
		archiveUnavailable: "The archive isn't available to you here.",
		archivedIn: (place: string) => `in ${place}`,
		restoreAndOpen: "Restores and opens it",
		more: "More",
		deleteOne: (name: string) => `Delete ${name}`,
		deleteTitle: (name: string) => `Delete ${name}?`,
		deleteText: "Everything in it goes with it, for good.",
		deleteAct: "Delete",
		sessions: (count: string, one: boolean) => `${count} ${one ? "session" : "sessions"}`,
		needYou: (count: string, one: boolean) => `${count} ${one ? "needs" : "need"} you`,
		needsYouMark: "Needs you",
		showContent: "Show content",
		showAllThings: "Show all things",
		hideThings: "Hide things",
	},
});
