// A path from a folder, as the machine that has it spells it.

import { pathBelow } from "@earendil-works/pi-roam/v1";

/** `path` from `folder`; `undefined` for the folder itself and for a path outside it. */
export function relativePath(folder: string, path: string): string | undefined {
	const below = pathBelow(folder, path);
	if (below === undefined || below.length === 0) return undefined;
	return below.join(path.startsWith("/") ? "/" : "\\");
}
