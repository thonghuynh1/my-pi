// What the server and the page share: the Selection of every session the reader may see.

import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { orcaSidebarPlugin } from "./plugin.ts";

/** Every live session below a workspace, the newest activity first: the footer's count and a folded project's. */
export const Sessions = orcaSidebarPlugin.selection("sessions", {
	kinds: [SessionWorkspace],
	depth: "below",
	sort: [{ by: "touchedAt", dir: "desc" }],
});
