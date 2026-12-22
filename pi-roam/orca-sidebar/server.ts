// The server serves the sessions' Selection; it stores nothing of its own.

import { defineFacet } from "@earendil-works/pi-roam/v1";
import { serveSelections } from "@earendil-works/pi-roam/v1/server";
import { Sessions } from "./contract.ts";

export default defineFacet((host) => serveSelections(host, [Sessions]));
