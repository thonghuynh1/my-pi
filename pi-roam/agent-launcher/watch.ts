// The watch over the agents, on the server for its life, so work that ends while no page is open is still told. Every
// second and a half it looks at the screens that printed since; the terminals plugin keeps each terminal's screen, and
// gives it to its own parts through a registry that isn't public (`Host` below: the little of it used here). Should an
// update change it, the agents run on and show no state.

import {
	arr,
	type Context,
	contribute,
	type EpochMs,
	epochNow,
	type FacetHost,
	method,
	obj,
	type PiRoamPrincipal,
	plugin,
	reportError,
	type SessionId,
	untilAborted,
} from "@earendil-works/pi-roam/v1";
import { TerminalId } from "@earendil-works/pi-roam/v1/terminals";
import { Launched, RunningAgent } from "./contract.ts";
import { detect } from "./detect.ts";
import { agentLauncherPlugin } from "./plugin.ts";
import { LaunchedStore } from "./store.ts";
import { type AgentState, Track } from "./track.ts";

const LOOK_MS = 1500;

type Terminal = {
	readonly row: { readonly name: string };
	readonly ended: boolean;
	readonly closed: boolean;
	/** The offset after the last output. */
	readonly next: number;
	screen(): { readonly title: string };
	readonly vt: {
		frame(all: true): {
			readonly changed: readonly { readonly cells: readonly { readonly text: string; readonly width: number }[] }[];
		};
	};
};
type Host = { find(session: SessionId, terminal: TerminalId): Terminal | undefined };
type Terminals = { readonly kind: "live"; readonly host: Host } | { readonly kind: "restarting" };

const TerminalsNow = plugin("pi.terminals").registry<Terminals, Terminals>("running", { version: 1 });

/** The watch as `RunningAgents` reads it. */
export const AgentWatch = agentLauncherPlugin.local("watch", {
	version: 1,
	params: {},
	members: {
		agents: arr(RunningAgent),
		launched: method(Launched),
		seen: method(obj({ terminal: TerminalId })),
	},
});

type Watched = {
	readonly session: SessionId;
	readonly track: Track;
	/** The output looked at last. */
	next: number;
	since: EpochMs;
	name: string;
	/** Whether the last look left something to settle with no more output. */
	settling: boolean;
};

/** Serves the watch on `host` and holds it for the plugin's life. */
export function serveWatch(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(AgentWatch, (_params, self) => {
		const store = self.get(LaunchedStore, {});
		const terminals = self.registry(TerminalsNow);
		const agents = self.writable<RunningAgent[]>([]);
		const watched = new Map<TerminalId, Watched>();
		const add = (session: SessionId, terminal: TerminalId) => {
			if (!watched.has(terminal))
				watched.set(terminal, {
					session,
					track: new Track(),
					next: -1,
					since: epochNow(),
					name: "",
					settling: true,
				});
		};
		const tell = () => {
			const now = [...watched].flatMap(([terminal, { session, name, track, since }]): RunningAgent[] =>
				name === "" ? [] : [{ session, terminal, name, state: track.state, since }],
			);
			if (JSON.stringify(now) !== JSON.stringify(agents.value)) agents.set(now);
		};
		const forget = async (terminal: TerminalId, ctx: Context) => {
			watched.delete(terminal);
			await store.forget({ terminal }, ctx);
		};
		const look = async (ctx: Context) => {
			const now = terminals.value;
			// Its plugin away or starting: nothing is known, so nothing is forgotten.
			if (now?.kind !== "live") return;
			for (const [terminal, agent] of watched) {
				const found = now.host.find(agent.session, terminal);
				if (found === undefined || found.ended || found.closed) {
					await forget(terminal, ctx);
					continue;
				}
				agent.name = found.row.name || "Agent";
				if (found.next === agent.next && !agent.settling) continue;
				const moved = found.next !== agent.next;
				agent.next = found.next;
				const before: AgentState = agent.track.state;
				const said = detect(found.screen().title, linesOf(found));
				if (agent.track.take(said) === "gone") {
					await forget(terminal, ctx);
					continue;
				}
				agent.settling = moved || said === "shell" || (said === "idle" && agent.track.state !== "idle");
				if (agent.track.state !== before) agent.since = epochNow();
			}
			tell();
		};
		self.onLive(async (ctx) => {
			for (const { session, terminal } of (await store.launched.all.page({}, 500, ctx)).items)
				add(session, terminal);
			let looking = false;
			const timer = setInterval(() => {
				if (looking) return;
				looking = true;
				void look(ctx)
					.catch((error: unknown) => reportError("agent launcher: the agents' screens could not be read", error))
					.finally(() => {
						looking = false;
					});
			}, LOOK_MS);
			try {
				await untilAborted(ctx);
			} finally {
				clearInterval(timer);
			}
		});
		return {
			agents: self.derive([agents], ([now]) => now),
			launched: async ({ session, terminal }, ctx) => {
				await store.keep({ session, terminal }, ctx);
				add(session, terminal);
				return null;
			},
			seen: async ({ terminal }) => {
				const agent = watched.get(terminal);
				if (agent?.track.state === "done") {
					agent.track.seen();
					agent.since = epochNow();
					tell();
				}
				return null;
			},
		};
	});
	contribute(host, agentLauncherPlugin.id("watching"), (self) => void self.get(AgentWatch, {}));
}

/** The screen's rows as text. */
function linesOf(terminal: Terminal): readonly string[] {
	return terminal.vt.frame(true).changed.map((row) =>
		row.cells
			.filter((cell) => cell.width !== 0)
			.map((cell) => cell.text || " ")
			.join("")
			.trimEnd(),
	);
}
