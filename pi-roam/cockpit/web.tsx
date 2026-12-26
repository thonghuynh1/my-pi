// The page's part: the cockpit, a view beside a session's chat, opened by itself once where its repo has one.

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { SessionParts, sidePart } from "@earendil-works/pi-roam/v1/web/transcript";
import { CockpitIcon } from "./icon.tsx";
import { messages } from "./messages.ts";
import { CockpitPane, CockpitView, OpensItself } from "./pane.tsx";

export default defineFacet((_host, self) => {
	self.contribute(SessionParts, [
		sidePart({
			token: CockpitPane,
			title: messages.message("title"),
			icon: CockpitIcon,
			component: CockpitView,
			commands: OpensItself,
			// Its frame would load anew each time another tab showed.
			keepMounted: true,
		}),
	]);
	self.contribute(Translations, messages.translations);
});
