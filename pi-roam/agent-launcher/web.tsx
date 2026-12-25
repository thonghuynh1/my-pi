// The page's part: the button under a session's chat field, New agent… in the sidebar's menus, the sheet of both, an
// agent's tab (Rex terminal in a chat's "+" menu), and the agents running under their sessions in the sidebar.

import { defineFacet, sessionOf, Translations } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { pageHold, TerminalIcon } from "@earendil-works/pi-roam/v1/web";
import { CodingRailActions, CodingRailSections, type RailRow } from "@earendil-works/pi-roam/v1/web/coding";
import { composerPart, SessionParts, sidePart } from "@earendil-works/pi-roam/v1/web/transcript";
import { AgentTab, AgentTabName, AgentTabView, agentRoute } from "./agent-tab.tsx";
import { showSheet } from "./asked.ts";
import { ComposerButton } from "./composer-button.tsx";
import { AreaLaunches } from "./launching.tsx";
import { messages } from "./messages.ts";
import { agentLauncherPlugin } from "./plugin.ts";
import { HiddenAgents, RailAgentsHold } from "./rail-agents.tsx";
import { SheetHold } from "./sheet.tsx";

/** Whether `row` is a project or a session the person is in. */
function hasAgents(row: RailRow): boolean {
	return (
		row.kind === "workspace" &&
		row.presence.kind === "present" &&
		(row.workspaceKind === Project.name || row.workspaceKind === SessionWorkspace.name)
	);
}

export default defineFacet((_host, self) => {
	composerPart(self, { slot: "footer", part: agentLauncherPlugin.id("button"), component: ComposerButton });
	self.contribute(SessionParts, [
		sidePart({
			token: AgentTab,
			title: messages.message("rexTerminal"),
			icon: TerminalIcon,
			component: AgentTabView,
			route: agentRoute,
			placement: "grouped",
			// In the "+" menu as Rex terminal: a new tab asks what to start in it.
			opens: "menu",
			tabs: "each",
			tabName: AgentTabName,
			commands: AreaLaunches,
			// As the Terminals pane: drawn again, a terminal attaches anew.
			keepMounted: true,
		}),
	]);
	self.contribute(CodingRailActions, [
		{
			id: agentLauncherPlugin.id("new"),
			title: messages.message("action"),
			// Right after New in… (20).
			order: 21,
			icon: TerminalIcon,
			appliesTo: hasAgents,
			run: async (row, _ctx, links) => {
				if (row.kind !== "workspace") return;
				const { workspace, name, workspaceKind } = row;
				if (workspaceKind === Project.name) return showSheet({ kind: "project", project: workspace, name });
				// The agent opens in the session's own area: it has to show.
				links.open({ kind: "workspace", workspace });
				showSheet({ kind: "session", session: sessionOf(workspace) });
			},
		},
	]);
	// Above Pinned (10): what has something to say.
	self.contribute(CodingRailSections, [
		{ slot: "body", part: agentLauncherPlugin.id("hidden"), order: 6, component: HiddenAgents },
	]);
	pageHold(self, SheetHold);
	pageHold(self, RailAgentsHold);
	self.contribute(Translations, messages.translations);
});
