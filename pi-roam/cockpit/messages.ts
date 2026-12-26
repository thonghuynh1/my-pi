// The texts people read.

import { cockpitPlugin } from "./plugin.ts";

export const messages = cockpitPlugin.messages({
	en: {
		title: "Cockpit",
		loading: "Opening the cockpit…",
		noFolder: "This session works in no folder.",
		none: "No cockpit yet. It shows here once a plan.spec.json is in this repo's .scratch folder.",
		unavailable: "The cockpit shows for this Pi's owner only.",
		failed: "code-viewer's cockpit could not be shown.",
		pick: "Plan",
		grill: "Grill",
		plan: "Plan",
		build: "Build",
		verify: "Verify",
		done: "Done",
		tests: "Tests",
		blockers: "Blockers",
		tasks: "Tasks",
		wires: "Wires",
		flowSteps: (count: number) => `Flow: ${count} steps`,
		flowNone: "Flow: not drawn yet",
		flowChanged: (count: number) => `${count} changed`,
		flowOpen: (count: number) => `${count} open on steps`,
		cockpitBehind: (count: number) =>
			count === 1 ? "The cockpit is behind the ledger:" : `The cockpit is behind the ledger (${count} problems):`,
		cockpitOk: "Cockpit keeps up with the ledger",
		otherOpen: (count: number) => `${count} more open`,
		fixed: (count: number) => `${count} to re-check`,
		testsFailed: (count: number) => `${count} failed`,
		waiting: (count: number) => (count === 1 ? "1 decision waits for you" : `${count} decisions wait for you`),
		changed: (file: string, ago: string) => `${file} changed ${ago}`,
		now: "just now",
		minutes: (count: number) => `${count} min ago`,
		hours: (count: number) => `${count} h ago`,
		days: (count: number) => `${count} d ago`,
		elsewhere: "The full cockpit shows only on the computer Pi runs on.",
		refused: "This page was open before the cockpit was installed. Reload it once to show the full cockpit.",
		reload: "Reload page",
		frame: "code-viewer cockpit",
	},
});
