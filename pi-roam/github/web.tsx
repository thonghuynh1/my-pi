// The page's part: the GitHub line in the Coding sidebar's header (beside the Inbox) and the GitHub modal route.

import { defineFacet } from "@earendil-works/pi-roam/v1";
import { modalRouteView } from "@earendil-works/pi-roam/v1/web/kit";
import { CodingRailSections } from "@earendil-works/pi-roam/v1/web/coding";
import { githubPlugin } from "./plugin.ts";
import { GitHubButton } from "./ui/button.tsx";
import { GitHubModal } from "./ui/modal.tsx";
import { GitHubModalRoute, githubRoute } from "./ui/route.ts";

export default defineFacet((_host, self) => {
	// The coding app's Search has order 2, the Orca sidebar's Inbox 3 and its Archive 4.
	self.contribute(CodingRailSections, [
		{ slot: "header", part: githubPlugin.id("open"), order: 3.5, component: GitHubButton },
	]);
	modalRouteView(self, { id: GitHubModalRoute, component: GitHubModal, route: githubRoute });
});
