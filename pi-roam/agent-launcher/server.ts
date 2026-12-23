// The server's part: the agents installed on its computer, told to people signed in, and those running, told to owners.

import { allow, constant, defineFacet, deny } from "@earendil-works/pi-roam/v1";
import { admitOwner } from "@earendil-works/pi-roam/v1/server";
import { AGENTS } from "./agents.ts";
import { Installed, RunningAgents } from "./contract.ts";
import { endingsOf, installed } from "./installed.ts";
import { serveStore } from "./store.ts";
import { AgentWatch, serveWatch } from "./watch.ts";

const NOT_PERSON = deny("agent launcher: people only");
const PERSON = allow({});

export default defineFacet((host) => {
	serveStore(host);
	serveWatch(host);
	host.serve(
		RunningAgents,
		(_params, _principal, _admitted, self) => {
			const watch = self.get(AgentWatch, {});
			return {
				agents: watch.agents,
				launched: (args, ctx) => watch.launched(args, ctx),
				seen: (args, ctx) => watch.seen(args, ctx),
			};
		},
		{ admit: admitOwner },
	);
	host.serve(
		Installed,
		() => ({
			find: async () => {
				const endings = endingsOf(process.platform, process.env.PATHEXT);
				const programs = await installed(
					AGENTS.map((agent) => agent.program),
					process.env.PATH ?? "",
					endings,
				);
				return { agents: AGENTS.filter((agent) => programs.includes(agent.program)).map((agent) => agent.id) };
			},
		}),
		{ admit: (_params, principal) => constant(principal.kind === "person" ? PERSON : NOT_PERSON) },
	);
});
