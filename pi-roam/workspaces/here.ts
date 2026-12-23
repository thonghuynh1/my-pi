// Which place the page is in: the address's, or the one its start screen makes a session at.

import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { Route } from "@earendil-works/pi-roam/v1/web/kit";

/** The place `route` is in; `undefined` at the root's own screens. */
export function placeOf(route: Route): WorkspaceId | undefined {
	if (route.kind === "unknown") return undefined;
	const [first, place] = route.piece;
	// The coding app's start screen: `~new/<place>`.
	if (first === "~new" && place !== undefined) return place as WorkspaceId;
	return route.kind === "home" ? undefined : route.target.workspace;
}
