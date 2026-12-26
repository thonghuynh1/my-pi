// The folder a job starts in, as an agent names it.

import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import { invalid } from "@earendil-works/pi-roam/v1";

/** `cwd` seen from `folder`; Git Bash's `/c/…` is `C:/…` on Windows. Refused where there is no such folder. */
export async function startFolder(
	folder: string,
	cwd: string | undefined,
	platform = process.platform,
): Promise<string> {
	const named = platform === "win32" ? cwd?.replace(/^\/([a-zA-Z])(?=\/|$)/, "$1:/") : cwd;
	const path = resolve(folder, named ?? ".");
	const found = await stat(path).catch(() => undefined);
	if (found?.isDirectory() !== true) throw invalid("args", `background jobs: there is no folder ${path}`);
	return path;
}
