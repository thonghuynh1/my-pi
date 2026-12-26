// The page's part: the header's parts, the foot, project rows and portaled git worktrees. The rows stay the coding
// app's own (their menu, Pin, rename, drag and the phone's sheet with them), restyled by sidebar.module.css through
// their data attributes.

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { Components, componentOf } from "@earendil-works/pi-roam/v1/web";
import { CodingRailRows, CodingRailSections, RailFootView } from "@earendil-works/pi-roam/v1/web/coding";
import { ArchiveSection } from "./archive.tsx";
import { OrcaFoot } from "./foot.tsx";
import { Brand, InboxPlace } from "./header.tsx";
import { messages } from "./messages.ts";
import { orcaSidebarPlugin } from "./plugin.ts";
import { ProjectCount, ProjectMark, ProjectTile } from "./project-row.tsx";
import { RailWorktrees } from "./worktrees.tsx";

export default defineFacet((_host, self) => {
	// The coding app's Search has order 2.
	self.contribute(CodingRailSections, [
		{ slot: "header", part: orcaSidebarPlugin.id("brand"), order: 0, component: Brand },
		{ slot: "header", part: orcaSidebarPlugin.id("inbox"), order: 3, component: InboxPlace },
		{ slot: "header", part: orcaSidebarPlugin.id("archive"), order: 4, component: ArchiveSection },
		{ slot: "body", part: orcaSidebarPlugin.id("worktrees"), order: 99, component: RailWorktrees },
	]);
	self.contribute(CodingRailRows, [{ kind: Project.name, icon: ProjectTile, line: ProjectCount, mark: ProjectMark }]);
	self.contribute(Components, [componentOf(RailFootView, OrcaFoot, { replaces: true })]);
	self.contribute(Translations, messages.translations);
});
