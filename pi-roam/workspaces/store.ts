// Which owner each pull requests thing is limited to: a row per thing, none while never set.

import { eq, type FacetHost, method, obj, type PiRoamPrincipal, queries, query, str } from "@earendil-works/pi-roam/v1";
import { Owner, PullRequestsId } from "./contract.ts";
import { workspacesPlugin } from "./plugin.ts";

export const WorkspacesStore = workspacesPlugin.local("store", {
	version: 1,
	params: {},
	members: {
		owners: queries(obj({ owner: Owner }), { one: obj({ thing: PullRequestsId }) }),
		setOwner: method(obj({ thing: PullRequestsId, owner: Owner })),
		clear: method(obj({ thing: PullRequestsId })),
	},
});

const Owners = workspacesPlugin.table("owners", {
	version: 1,
	columns: { thing: PullRequestsId, owner: str() },
	key: ["thing"],
});

/** Serves `WorkspacesStore` on `host`. */
export function serveStore(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(WorkspacesStore, (_params, self) => {
		const owners = self.table(Owners);
		return {
			owners: self.queries(
				owners,
				{ map: ({ owner }) => ({ owner }), reads: ["owner"] },
				{ one: ({ thing }: { thing: PullRequestsId }) => query(Owners).where((row) => eq(row.thing, thing)) },
			),
			setOwner: ({ thing, owner }, ctx) =>
				self.tx(async (tx) => {
					tx.put(owners, { thing, owner });
					return null;
				}, ctx),
			clear: ({ thing }, ctx) =>
				self.tx(async (tx) => {
					tx.delete(owners, { thing });
					return null;
				}, ctx),
		};
	});
}
