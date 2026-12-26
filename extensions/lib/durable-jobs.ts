import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { jobsFolder } from "../../pi-roam/background-jobs/core/store.ts";

// Shared with the Pi Roam plugin: the code lives in pi-roam/background-jobs/core/.
export { DurableJobStore, type DurableSnapshot, readJson, writeAtomicJson } from "../../pi-roam/background-jobs/core/store.ts";

export function durableSessionDirectory(ctx: ExtensionContext, kind: string, fallbackSessionId: string): string {
	return jobsFolder(kind, ctx.sessionManager?.getSessionId?.() ?? fallbackSessionId);
}

/** Admission/agent_start alone is not durable delivery: the user entry must exist. */
export function hasRecordedUserMessage(ctx: ExtensionContext | undefined, text: string): boolean {
	return (ctx?.sessionManager?.getEntries?.() ?? []).some((entry) => {
		if (entry.type !== "message" || entry.message.role !== "user") return false;
		const content = entry.message.content;
		return (typeof content === "string" ? content : content.filter((part) => part.type === "text").map((part) => part.text).join("\n")) === text;
	});
}
