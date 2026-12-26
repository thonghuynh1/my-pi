// The page's part: the row in Pi's Settings, for its owners.

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { PiSettings } from "@earendil-works/pi-roam/v1/web";
import { messages } from "./messages.ts";
import { subagentDefaultPlugin } from "./plugin.ts";
import { SettingRow } from "./setting-row.tsx";

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	self.contribute(PiSettings, [
		{ slot: "this-pi", part: subagentDefaultPlugin.id("model"), order: 20, component: SettingRow },
	]);
});
