// What the page asks the server: which of the agents are installed on Pi's own computer, the ones running with what each
// is doing, and Rex's terminals, where every agent runs.

import {
	arr,
	bool,
	EpochMs,
	method,
	obj,
	oneOf,
	opt,
	Server,
	Session,
	SessionId,
	type Static,
	str,
	ThingId,
} from "@earendil-works/pi-roam/v1";
import { agentLauncherPlugin } from "./plugin.ts";

/** A Rex terminal, by its block's ID (`block:<uuid>`). */
export const RexTerminal = str({ min: 7, max: 80, pattern: "^block:[0-9a-fA-F-]+$" });
export type RexTerminal = Static<typeof RexTerminal>;

export const Installed = agentLauncherPlugin.remote("installed", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	/** The ids of the agents found now: one installed meanwhile shows the next time it is asked. */
	methods: { find: method(obj({}), obj({ agents: arr(str()) })) },
});

/**
 * An agent the launcher started that still runs (`shell`: a plain shell, always idle); `since`: when it came into its state;
 * `linked`: whether its session still exists (false: the session was removed, so the sidebar has no row to put it under).
 */
export const RunningAgent = obj({
	session: SessionId,
	terminal: RexTerminal,
	name: str(),
	state: oneOf("working", "needs", "done", "idle"),
	since: EpochMs,
	shell: bool(),
	linked: bool(),
});
export type RunningAgent = Static<typeof RunningAgent>;

/** A terminal the launcher opened in a session; `shell`: a plain shell, no agent in it. */
export const Launched = obj({ session: SessionId, terminal: RexTerminal, shell: bool(), name: str() });

/** The agents running in every session, for the Pi's owners: their states come from the terminals' screens. */
export const RunningAgents = agentLauncherPlugin.remote("running", {
	version: 5,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: { agents: arr(RunningAgent) },
	methods: {
		/** Says the launcher started an agent in `terminal`: it is followed from now on. */
		launched: method(Launched),
		/** Says the person looked at the agent in `terminal`: one that is done is idle. */
		seen: method(obj({ terminal: RexTerminal })),
		/** Binds the agent in `terminal` to `session` (an existing session): how an unlinked agent gets a home again. */
		move: method(obj({ terminal: RexTerminal, session: SessionId })),
	},
});

/** A terminal on the Rex server: `place` is its Rex session's label, `name` its own. */
export const RexRow = obj({ terminal: RexTerminal, session: str(), place: str(), name: str() });
export type RexRow = Static<typeof RexRow>;

/** The Rex server's terminals, for the Pi's owners: open one, attach a page to one, close one. */
export const RexTerminals = agentLauncherPlugin.remote("rex", {
	version: 3,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {
		terminals: arr(RexRow),
		/** Empty while Rex answers; else why it can't be reached. */
		problem: str(),
	},
	methods: {
		/** A shell named `name` in `folder` in Rex's "Pi agents" session, `command` typed into it once it is ready. */
		open: method(
			obj({
				session: SessionId,
				name: str({ min: 1, max: 60 }),
				folder: str({ max: 4096 }),
				command: str({ max: 4096 }),
			}),
			obj({ terminal: RexTerminal }),
		),
		/** Where a page attaches to `terminal`: signed in as the calling sign-in, for one use within 60 s. */
		attach: method(obj({ terminal: RexTerminal }), obj({ url: str() })),
		/** Multiplexed socket shared by every Rex terminal view on a page; reusable for an hour across reconnects. */
		mux: method(obj({}), obj({ url: str() })),
		/** Closes `terminal`, killing its program. */
		close: method(obj({ terminal: RexTerminal })),
	},
});

/** An agent in a Rex terminal of a session, as that session's main agent sees it. */
export const SessionAgent = obj({ name: str(), state: oneOf("working", "needs", "done", "idle"), shell: bool() });

/** A session's agents in Rex terminals, for that session's own agents (its worker, admitted with its session). */
export const SessionAgents = agentLauncherPlugin.remote("session-agents", {
	version: 2,
	params: {},
	hostAddress: () => Server(),
	admission: obj({ session: SessionId }),
	state: {},
	methods: {
		list: method(obj({}), obj({ agents: arr(SessionAgent) })),
		/** Starts an Antigravity subagent in a Rex terminal of this session and delivers its initial task once up. */
		start: method(
			obj({
				name: opt(str({ min: 1, max: 60 })),
				folder: opt(str({ max: 4096 })),
				model: opt(str({ min: 1, max: 300 })),
				thinking: opt(str({ max: 20 })),
				task: str({ min: 1, max: 8000 }),
			}),
			obj({ started: bool(), name: str(), terminal: str(), why: str() }),
		),
		/** Types `text` into the terminal of the session's agent named `to`; `why` it was not, if not. */
		send: method(
			obj({ to: str({ min: 1, max: 60 }), text: str({ min: 1, max: 8000 }) }),
			obj({ sent: bool(), why: str() }),
		),
		/** Stops the session's agent named `name`, closing its Rex terminal and dropping any pending reply. */
		stop: method(obj({ name: str({ min: 1, max: 60 }) }), obj({ stopped: bool(), why: str() })),
	},
});

/** Opens a widget beside the session's chat/terminal, called by the server bridge as root. */
export const ShowWidget = agentLauncherPlugin.remote("show-widget", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: {},
	methods: { show: method(obj({ thing: ThingId })) },
});
