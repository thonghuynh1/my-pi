// The page's part: the workspace's look, its form and its view; the pull requests' section and settings.

import { defineFacet, Pi, Translations } from "@earendil-works/pi-roam/v1";
import { CodingApp, Project } from "@earendil-works/pi-roam/v1/coding";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { LayersIcon, pageHold, Recommended, thingPage, workspacePage } from "@earendil-works/pi-roam/v1/web";
import { CodingRailRows, CodingRailSections } from "@earendil-works/pi-roam/v1/web/coding";
import { PullRequests, WorkspaceKind, WorkspaceView } from "./contract.ts";
import { DragHold, WorkspaceMark } from "./drag.tsx";
import { PullRequestsMake, PullRequestsSettings, SETTINGS_READ, WorkspaceMake } from "./forms.tsx";
import { messages } from "./messages.ts";
import { workspacesPlugin } from "./plugin.ts";
import { PullsSection } from "./pulls-section.tsx";
import { WorkspaceScreen } from "./workspace-screen.tsx";

export default defineFacet((_host, self) => {
	workspacePage(self, WorkspaceKind, {
		title: messages.message("workspace"),
		icon: LayersIcon,
		make: { component: WorkspaceMake },
		views: [{ id: WorkspaceView, title: messages.message("newSession"), component: WorkspaceScreen }],
	});
	thingPage(self, PullRequests, {
		title: messages.message("pullRequests"),
		icon: LayersIcon,
		views: [],
		configuration: true,
		make: { component: PullRequestsMake },
		settings: { component: PullRequestsSettings, read: SETTINGS_READ },
	});
	// New's menu at the root offers a workspace; in one, sessions and projects come first.
	self.contribute(Recommended, [
		{ place: Pi, app: CodingApp, kinds: [WorkspaceKind] },
		{ place: WorkspaceKind, kinds: [SessionWorkspace, Project] },
	]);
	self.contribute(CodingRailRows, [{ kind: WorkspaceKind.name, icon: WorkspaceMark }]);
	pageHold(self, DragHold);
	// Above Pinned (10).
	self.contribute(CodingRailSections, [
		{ slot: "body", part: workspacesPlugin.id("pulls"), order: 5, component: PullsSection },
	]);
	self.contribute(Translations, messages.translations);
});
