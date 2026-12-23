// Which programs the PATH has, by looking for their files: none is run.

import { stat } from "node:fs/promises";
import { delimiter, join } from "node:path";

/** Those of `programs` found in a folder of `path`; `endings` are what the system adds to a program's name. */
export async function installed(
	programs: readonly string[],
	path: string,
	endings: readonly string[],
): Promise<readonly string[]> {
	const folders = path.split(delimiter).filter((folder) => folder !== "");
	const found = await Promise.all(
		programs.map(async (program) => {
			for (const folder of folders)
				for (const ending of endings) {
					const file = await stat(join(folder, program + ending)).catch(() => undefined);
					if (file?.isFile() === true) return program;
				}
			return undefined;
		}),
	);
	return found.filter((program) => program !== undefined);
}

/** What this system adds to a program's name. */
export function endingsOf(platform: string, pathext: string | undefined): readonly string[] {
	return platform === "win32" ? [...(pathext ?? ".COM;.EXE;.BAT;.CMD").split(";"), ".PS1"] : [""];
}
