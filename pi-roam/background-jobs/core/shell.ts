// The shells a job's command runs in. A job with none runs in the system's own (cmd.exe on Windows).

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { platform } from "node:os";
import { win32 } from "node:path";

/** How the supervisor starts a command: `file` with `args`, the command after them, or in `commandEnv` where set. */
export interface JobShell {
	file: string;
	args: string[];
	commandEnv?: string;
	label: string;
}

/** The system's own shell, as jobs without a `shell` get it. */
export function resolveShell(): { shell: string; args: string[]; label: string } {
	if (platform() === "win32")
		return { shell: process.env.COMSPEC || "cmd.exe", args: ["/d", "/s", "/c"], label: "cmd" };
	if (existsSync("/bin/bash")) return { shell: "/bin/bash", args: ["-c"], label: "bash" };
	return { shell: "/bin/sh", args: ["-c"], label: "sh" };
}

// Bash on Windows cuts long quoted arguments and splits at newlines, so the command goes in a variable, as pi's own bash
// tool sends it.
const COMMAND_ENV = "PI_BASH_COMMAND";
const FROM_ENV = `: "\${${COMMAND_ENV}?the command was not passed}"; eval -- "unset ${COMMAND_ENV}; $${COMMAND_ENV}"`;

const run = (file: string, args: string[]) =>
	new Promise<string>((resolve) => {
		execFile(file, args, { windowsHide: true, timeout: 5000 }, (error, stdout) =>
			resolve(error ? "" : stdout.trim()),
		);
	});

/** Bash where pi's own bash tool finds it; undefined where there is none (a WSL launcher is not one). */
export async function bashShell(): Promise<JobShell | undefined> {
	if (platform() !== "win32") {
		const { shell, args, label } = resolveShell();
		return { file: shell, args, label };
	}
	const found = [process.env.ProgramFiles, process.env["ProgramFiles(x86)"]]
		.filter((folder) => folder !== undefined)
		.map((folder) => win32.join(folder, "Git", "bin", "bash.exe"))
		.find((file) => existsSync(file));
	const file = found ?? (await besideGit());
	return file === undefined ? undefined : { file, args: ["-c", FROM_ENV], commandEnv: COMMAND_ENV, label: "bash" };
}

/** The Git Bash of the git on the PATH, wherever it is installed. */
async function besideGit(): Promise<string | undefined> {
	const sh = win32.normalize(await run("git", ["var", "GIT_SHELL_PATH"]));
	const tail = win32.join("usr", "bin", "sh.exe");
	if (!sh.toLowerCase().endsWith(`\\${tail}`)) return undefined;
	const bash = win32.join(sh.slice(0, -tail.length), "bin", "bash.exe");
	return existsSync(bash) ? bash : undefined;
}
