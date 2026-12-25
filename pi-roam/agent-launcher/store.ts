// The Rex terminals the launcher opened, an agent or a plain shell in each: kept, so a restart of the server goes on
// watching them.

import {
	bool,
	type FacetHost,
	method,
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
	version: 3,
	params: {},
	members: {
		launched: queries(obj({ session: SessionId, terminal: RexTerminal }), { all: obj({}) }),
		/** The plain shells among them. */
		shells: queries(obj({ terminal: RexTerminal }), { all: obj({}) }),
		/** The bridge's keys, one per terminal, kept as their hashes. */
		keys: queries(obj({ terminal: RexTerminal, hash: str() }), { all: obj({}) }),
		key: method(obj({ terminal: RexTerminal, hash: str() })),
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

/** Serves `LaunchedStore` on `host`. */
export function serveStore(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(LaunchedStore, (_params, self) => {
		const kept = self.table(Kept);
		const shells = self.table(Shells);
		const keys = self.table(Keys);
		return {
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
			key: (row, ctx) =>
				self.tx(async (tx) => {
					tx.put(keys, row);
					return null;
				}, ctx),
			keep: (row, ctx) =>
				self.tx(async (tx) => {
					tx.put(kept, { session: row.session, terminal: row.terminal });
					if (row.shell) tx.put(shells, { terminal: row.terminal });
					return null;
				}, ctx),
			forget: ({ terminal }, ctx) =>
				self.tx(async (tx) => {
					tx.delete(kept, { terminal });
					tx.delete(shells, { terminal });
					tx.delete(keys, { terminal });
					return null;
				}, ctx),
		};
	});
}
