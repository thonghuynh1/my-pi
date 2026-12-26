// The page's part: the sidebar's card, and the same in full as a pane beside a session's chat.

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { pageHold } from "@earendil-works/pi-roam/v1/web";
import { SessionParts, sidePart } from "@earendil-works/pi-roam/v1/web/transcript";
import { UsagePane } from "./contract.web.ts";
import { UsageDetails, useAddAccount } from "./details.tsx";
import { UsageDock } from "./dock.tsx";
import { UsageIcon } from "./icon.tsx";
import { messages } from "./messages.ts";
import styles from "./usage.module.css";

export default defineFacet((_host, self) => {
	pageHold(self, UsageDock);
	self.contribute(SessionParts, [
		sidePart({ token: UsagePane, title: messages.message("title"), icon: UsageIcon, component: Pane }),
	]);
	self.contribute(Translations, messages.translations);
});

function Pane() {
	const { add, adding } = useAddAccount();
	return (
		<div className={styles.pane}>
			<UsageDetails onAdd={add} />
			{adding}
		</div>
	);
}
