// The Rex terminals the launcher opened, an agent or a plain shell in each: kept, so a restart of the server goes on
// watching them.

import {
	bool,
	type FacetHost,
	method,
	num,
	obj,
	type PiRoamPrincipal,
	queries,
	query,
	SessionId,
	str,
} from "@earendil-works/pi-roam/v1";
import { RexTerminal } from "./contract.ts";
import { agentLauncherPlugin } from "./plugin.ts";

export const LaunchedStore = agentLauncherPlugin.local("store", {
	version: 5,
	params: {},
	members: {
		launched: queries(obj({ session: SessionId, terminal: RexTerminal }), { all: obj({}) }),
		/** The plain shells among them. */
		shells: queries(obj({ terminal: RexTerminal }), { all: obj({}) }),
		/** The bridge's keys, one per terminal, kept as their hashes. */
		keys: queries(obj({ terminal: RexTerminal, hash: str() }), { all: obj({}) }),
		key: method(obj({ terminal: RexTerminal, hash: str() })),
		/** Each agy's conversation, as its hooks told it: what brings it back after Rex restarts (resume.ts). */
		conversations: queries(obj({ terminal: RexTerminal, conversation: str() }), { all: obj({}) }),
		conversation: method(obj({ terminal: RexTerminal, conversation: str() })),
		/** The command line each agent was started with, as typed: the start of its resume line. */
		lines: queries(obj({ terminal: RexTerminal, line: str() }), { all: obj({}) }),
		line: method(obj({ terminal: RexTerminal, line: str() })),
		/** Subagents spawned via rex_agents__start: keeps name & monotonic turn delivery state across Pi restarts. */
		subagents: queries(
			obj({ terminal: RexTerminal, name: str(), turn: num(), deliveredTurn: num(), stopped: bool() }),
			{ all: obj({}) },
		),
		subagent: method(obj({ terminal: RexTerminal, name: str(), turn: num(), deliveredTurn: num(), stopped: bool() })),
		/** Facts the watch keeps across restarts: `rex-started`, when the Rex server it saw last started. */
		facts: queries(obj({ name: str(), value: str() }), { all: obj({}) }),
		fact: method(obj({ name: str(), value: str() })),
		keep: method(obj({ session: SessionId, terminal: RexTerminal, shell: bool() })),
		forget: method(obj({ terminal: RexTerminal })),
	},
});

const Kept = agentLauncherPlugin.table("launched", {
	version: 1,
	// A column takes no bounds: the arguments' schemas check them.
	columns: { terminal: str<RexTerminal>(), session: SessionId },
	key: ["terminal"],
});

/** The terminals of `Kept` that are plain shells: a table of its own, as `Kept`'s rows came before shells were kept. */
const Shells = agentLauncherPlugin.table("shells", {
	version: 1,
	columns: { terminal: str<RexTerminal>() },
	key: ["terminal"],
});

/** The hash of each terminal's bridge key. */
const Keys = agentLauncherPlugin.table("keys", {
	version: 1,
	columns: { terminal: str<RexTerminal>(), hash: str() },
	key: ["terminal"],
});

const Conversations = agentLauncherPlugin.table("conversations", {
	version: 1,
	columns: { terminal: str<RexTerminal>(), conversation: str() },
	key: ["terminal"],
});

const Lines = agentLauncherPlugin.table("lines", {
	version: 1,
	columns: { terminal: str<RexTerminal>(), line: str() },
	key: ["terminal"],
});

const Subagents = agentLauncherPlugin.table("subagents", {
	version: 1,
	columns: {
		terminal: str<RexTerminal>(),
		name: str(),
		turn: num(),
		deliveredTurn: num(),
		stopped: bool(),
	},
	key: ["terminal"],
});

const Facts = agentLauncherPlugin.table("facts", {
	version: 1,
	columns: { name: str(), value: str() },
	key: ["name"],
});

/** Serves `LaunchedStore` on `host`. */
export function serveStore(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(LaunchedStore, (_params, self) => {
		const kept = self.table(Kept);
		const shells = self.table(Shells);
		const keys = self.table(Keys);
		const conversations = self.table(Conversations);
		const facts = self.table(Facts);
		const lines = self.table(Lines);
		const subagents = self.table(Subagents);
		return {
			lines: self.queries(
				lines,
				{ map: ({ terminal, line }) => ({ terminal, line }), reads: ["terminal", "line"] },
				{ all: (_args: Record<never, never>) => query(Lines) },
			),
			line: (row, ctx) =>
				self.tx(async (tx) => {
					tx.put(lines, row);
					return null;
				}, ctx),
			subagents: self.queries(
				subagents,
				{
					map: ({ terminal, name, turn, deliveredTurn, stopped }) => ({ terminal, name, turn, deliveredTurn, stopped }),
					reads: ["terminal", "name", "turn", "deliveredTurn", "stopped"],
				},
				{ all: (_args: Record<never, never>) => query(Subagents) },
			),
			subagent: (row, ctx) =>
				self.tx(async (tx) => {
					tx.put(subagents, row);
					return null;
				}, ctx),
			conversations: self.queries(
				conversations,
				{ map: ({ terminal, conversation }) => ({ terminal, conversation }), reads: ["terminal", "conversation"] },
				{ all: (_args: Record<never, never>) => query(Conversations) },
			),
			conversation: (row, ctx) =>
				self.tx(async (tx) => {
					tx.put(conversations, row);
					return null;
				}, ctx),
			facts: self.queries(
				facts,
				{ map: ({ name, value }) => ({ name, value }), reads: ["name", "value"] },
				{ all: (_args: Record<never, never>) => query(Facts) },
			),
			fact: (row, ctx) =>
				self.tx(async (tx) => {
					tx.put(facts, row);
					return null;
				}, ctx),
			launched: self.queries(
				kept,
				{ map: ({ session, terminal }) => ({ session, terminal }), reads: ["session", "terminal"] },
				{ all: (_args: Record<never, never>) => query(Kept) },
			),
			shells: self.queries(
				shells,
				{ map: ({ terminal }) => ({ terminal }), reads: ["terminal"] },
				{ all: (_args: Record<never, never>) => query(Shells) },
			),
			keys: self.queries(
				keys,
				{ map: ({ terminal, hash }) => ({ terminal, hash }), reads: ["terminal", "hash"] },
				{ all: (_args: Record<never, never>) => query(Keys) },
			),
			key: ({ terminal, hash }, ctx) =>
				self.tx(async (tx) => {
					tx.put(keys, { terminal, hash });
					return null;
				}, ctx),
			keep: ({ session, terminal, shell }, ctx) =>
				self.tx(async (tx) => {
					tx.put(kept, { terminal, session });
					if (shell) tx.put(shells, { terminal });
					else tx.delete(shells, { terminal });
					return null;
				}, ctx),
			forget: ({ terminal }, ctx) =>
				self.tx(async (tx) => {
					tx.delete(kept, { terminal });
					tx.delete(shells, { terminal });
					tx.delete(keys, { terminal });
					tx.delete(conversations, { terminal });
					tx.delete(lines, { terminal });
					tx.delete(subagents, { terminal });
					return null;
				}, ctx),
		};
	});
}
