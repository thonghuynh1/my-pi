// The server serves the sessions' Selection and each project's git worktrees.

import { defineFacet } from "@earendil-works/pi-roam/v1";
import { serveSelections } from "@earendil-works/pi-roam/v1/server";
import { Sessions } from "./contract.ts";
import { serveWorktrees } from "./worktrees-server.ts";

export default defineFacet((host) => {
	serveSelections(host, [Sessions]);
	serveWorktrees(host);
});
