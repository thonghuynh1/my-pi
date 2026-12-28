// The texts people read.

import { backgroundJobsPlugin } from "./plugin.ts";

export const messages = backgroundJobsPlugin.messages({
	en: {
		title: "Background jobs",
		running: (count: number) => `${count} running`,
		summaryLabel: (count: number) => `Background jobs: ${count} running. Show them`,
		listTitle: "Background jobs",
		stop: "Stop",
		stopLabel: (id: string) => `Stop ${id}`,
		stopFailed: (why: string) => `Not stopped: ${why}`,
		seconds: (n: number) => `${n}s`,
		minutes: (m: number, s: number) => `${m}m ${s}s`,
		hours: (h: number, m: number) => `${h}h ${m}m`,
	},
});
