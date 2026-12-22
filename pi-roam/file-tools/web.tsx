// The page's part: the editors in the files' tabs, the Files tree's right-click menu, and each composer's
// report of itself.

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { pageHold } from "@earendil-works/pi-roam/v1/web";
import { composerPart } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect } from "react";
import { guardLeaving } from "./buffers.ts";
import { ComposerReport } from "./composers.ts";
import { EditorsHold } from "./editing.tsx";
import { messages } from "./messages.ts";
import { fileToolsPlugin } from "./plugin.ts";
import { RowMenuHold } from "./row-menu.tsx";

export default defineFacet((_host, self) => {
	composerPart(self, { slot: "controls", part: fileToolsPlugin.id("report"), component: ComposerReport });
	pageHold(self, RowMenuHold);
	pageHold(self, EditorsHold);
	pageHold(self, LeaveGuard);
	self.contribute(Translations, messages.translations);
});

/** Asks before the page is left with unsaved changes. */
function LeaveGuard() {
	useEffect(guardLeaving, []);
	return null;
}
