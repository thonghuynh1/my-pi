// What the page asks the server: which of the agents are installed on Pi's own computer, and the ones running with what
// each is doing.

import { arr, EpochMs, method, obj, oneOf, Server, SessionId, type Static, str } from "@earendil-works/pi-roam/v1";
import { TerminalId } from "@earendil-works/pi-roam/v1/terminals";
import { agentLauncherPlugin } from "./plugin.ts";

export const Installed = agentLauncherPlugin.remote("installed", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	/** The ids of the agents found now: one installed meanwhile shows the next time it is asked. */
	methods: { find: method(obj({}), obj({ agents: arr(str()) })) },
});

/** An agent the launcher started that still runs; `since`: when it came into its state. */
export const RunningAgent = obj({
	session: SessionId,
	terminal: TerminalId,
	name: str(),
	state: oneOf("working", "needs", "done", "idle"),
	since: EpochMs,
});
export type RunningAgent = Static<typeof RunningAgent>;

/** The arguments of both calls below. */
export const Launched = obj({ session: SessionId, terminal: TerminalId });

/** The agents running in every session, for the Pi's owners: their states come from the terminals' screens. */
export const RunningAgents = agentLauncherPlugin.remote("running", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: { agents: arr(RunningAgent) },
	methods: {
		/** Says the launcher started an agent in `terminal`: it is followed from now on. */
		launched: method(Launched),
		/** Says the person looked at the agent in `terminal`: one that is done is idle. */
		seen: method(obj({ terminal: TerminalId })),
	},
});
