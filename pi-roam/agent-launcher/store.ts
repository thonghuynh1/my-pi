// The terminals the launcher started an agent in: kept, so a restart of the server goes on watching them.

import {
	type FacetHost,
	method,
	obj,
	type PiRoamPrincipal,
	queries,
	query,
	SessionId,
	str,
} from "@earendil-works/pi-roam/v1";
import { TerminalId } from "@earendil-works/pi-roam/v1/terminals";
import { Launched } from "./contract.ts";
import { agentLauncherPlugin } from "./plugin.ts";

export const LaunchedStore = agentLauncherPlugin.local("store", {
	version: 1,
	params: {},
	members: {
		launched: queries(Launched, { all: obj({}) }),
		keep: method(Launched),
		forget: method(obj({ terminal: TerminalId })),
	},
});

const Kept = agentLauncherPlugin.table("launched", {
	version: 1,
	// A column takes no bounds: the arguments' schemas check them.
	columns: { terminal: str<TerminalId>(), session: SessionId },
	key: ["terminal"],
});

/** Serves `LaunchedStore` on `host`. */
export function serveStore(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(LaunchedStore, (_params, self) => {
		const kept = self.table(Kept);
		return {
			launched: self.queries(
				kept,
				{ map: ({ session, terminal }) => ({ session, terminal }), reads: ["session", "terminal"] },
				{ all: (_args: Record<never, never>) => query(Kept) },
			),
			keep: (row, ctx) =>
				self.tx(async (tx) => {
					tx.put(kept, row);
					return null;
				}, ctx),
			forget: ({ terminal }, ctx) =>
				self.tx(async (tx) => {
					tx.delete(kept, { terminal });
					return null;
				}, ctx),
		};
	});
}
