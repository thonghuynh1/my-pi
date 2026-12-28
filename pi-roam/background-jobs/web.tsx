// The page's part: the running jobs' chip in each session's composer footer.

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { composerPart } from "@earendil-works/pi-roam/v1/web/transcript";
import { JobsChip } from "./jobs-bar.tsx";
import { messages } from "./messages.ts";
import { backgroundJobsPlugin } from "./plugin.ts";

export default defineFacet((_host, self) => {
	composerPart(self, { slot: "footer", part: backgroundJobsPlugin.id("running"), component: JobsChip });
	self.contribute(Translations, messages.translations);
});
