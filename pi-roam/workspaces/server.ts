// The server's part: a workspace made with or without its pull requests, and the pull requests read from GitHub.

import { defineFacet } from "@earendil-works/pi-roam/v1";
import { thingServer, workspaceServer } from "@earendil-works/pi-roam/v1/server";
import { PullRequests, type PullsAnswer, WorkspaceKind } from "./contract.ts";
import { readPulls } from "./github.ts";
import { serveStore, WorkspacesStore } from "./store.ts";

/** How long an answer is given again. */
const KEPT_MS = 60_000;

export default defineFacet((host) => {
	serveStore(host);
	workspaceServer(host, WorkspaceKind, {
		making: async ({ input }) =>
			input.pullRequests === undefined
				? {}
				: {
						things: [
							{ kind: PullRequests, name: "GitHub pull requests", input: input.pullRequests, fixed: false },
						],
					},
	});

	// By owner: every page asking at once shares one read.
	const reads = new Map<string, { readonly at: number; readonly pulls: Promise<PullsAnswer> }>();
	const pullsFor = (owner: string, fresh: boolean): Promise<PullsAnswer> => {
		const last = reads.get(owner);
		if (last !== undefined && !fresh && Date.now() - last.at < KEPT_MS) return last.pulls;
		const read = { at: Date.now(), pulls: readPulls(owner) };
		reads.set(owner, read);
		// A failure isn't kept: the next ask tries again.
		void read.pulls.then((answer) => {
			if (answer.kind === "failed" && reads.get(owner) === read) reads.delete(owner);
		});
		return read.pulls;
	};

	thingServer(host, PullRequests, {
		implement: ({ thing, self }) => {
			const store = self.get(WorkspacesStore, {});
			const owner = self.derive(
				[self.liveQuery(store.owners.one, { thing }, { first: 1 })],
				([{ rows }]) => rows[0]?.owner ?? "",
			);
			return {
				owner: () => owner,
				pulls: ({ fresh }) => pullsFor(owner.value, fresh),
				setOwner: ({ owner: next }, ctx) => store.setOwner({ thing, owner: next }, ctx),
			};
		},
		making: async ({ thing, input }, ctx) => {
			if (input.owner === undefined || input.owner === "") return;
			await (await ctx.get(WorkspacesStore, {})).setOwner({ thing, owner: input.owner }, ctx);
		},
		deleted: async (thing, ctx) => {
			await (await ctx.get(WorkspacesStore, {})).clear({ thing }, ctx);
		},
	});
});
