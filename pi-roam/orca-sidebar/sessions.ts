// The sessions the reader may see, read once for the page: a fixed screen makes every caller share one list.

import { PI_WORKSPACE, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { useSelection } from "@earendil-works/pi-roam/v1/web";
import { markOf, reasonOf, type SessionStatus } from "@earendil-works/pi-roam/v1/web/sessions";
import { Sessions } from "./contract.ts";
import { orcaSidebarPlugin } from "./plugin.ts";

const SHARED = { workspace: PI_WORKSPACE, screen: orcaSidebarPlugin.id("rail") } as const;

/** The most urgent status first. */
const URGENCY: readonly SessionStatus[] = ["failed", "working", "unread", "idle"];

/** What a group of sessions adds up to; `more` while the list has pages not read. */
export type Tally = {
	readonly count: number;
	readonly more: boolean;
	readonly status: SessionStatus;
	readonly reason: string | undefined;
};

/** The sessions directly in `place`, or all of them; `undefined` until they are read, or where they can't be. */
export function useTally(place?: WorkspaceId): Tally | undefined {
	const list = useSelection(Sessions, SHARED);
	if (list.kind !== "ready") return undefined;
	const rows = place === undefined ? list.rows : list.rows.filter((row) => row.parent === place);
	const status = URGENCY.find((each) => rows.some((row) => markOf(row) === each)) ?? "idle";
	const first = rows.find((row) => markOf(row) === status);
	return {
		count: rows.length,
		more: list.moreAfter,
		status,
		reason: first === undefined ? undefined : reasonOf(first),
	};
}

/** A count that may go on: "50+". */
export function countText({ count, more }: Pick<Tally, "count" | "more">, locale: string | undefined): string {
	return `${count.toLocaleString(locale)}${more ? "+" : ""}`;
}
