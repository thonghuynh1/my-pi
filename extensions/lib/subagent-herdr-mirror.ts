import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** One line of the event log a herdr viewer terminal renders. */
export type MirrorEvent =
	| { t: "start"; type: string; name: string; task: string; cwd: string }
	| { t: "text"; d: string }
	| { t: "tool"; name: string; summary: string }
	| { t: "tool_end"; name: string; isError: boolean }
	| { t: "end"; status: "completed" | "error"; output: string; error?: string };

export interface SubagentMirror {
	text(delta: string): void;
	tool(name: string, args: unknown): void;
	toolEnd(name: string, isError: boolean): void;
	finish<T extends { status?: string; output?: string; error?: string }>(details: T): T;
}

export interface MirrorTarget {
	id: string;
	type: string;
	name: string;
	task: string;
	cwd: string;
}

const VIEWER = fileURLToPath(new URL("./subagent-herdr-view.mjs", import.meta.url));
const TEXT_FLUSH_MS = 200;
const SUMMARY_CHARS = 100;

// hc names: 1-32 of a-z 0-9 - _ . starting with a letter or digit.
export function mirrorName(target: Pick<MirrorTarget, "id" | "type" | "name">): string {
	const clean = (text: string) => text.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^[^a-z0-9]+|-+$/g, "");
	const id = /^sa-\d+$/.test(target.id) ? target.id : clean(target.id).replace(/[^a-z0-9]/g, "").slice(-5) || "child";
	const label = clean(target.name || target.type).slice(0, 31 - id.length) || "subagent";
	return `${label}-${id}`;
}

export function summarizeArgs(args: unknown): string {
	if (!args || typeof args !== "object") return "";
	const record = args as Record<string, unknown>;
	const first = ["path", "command", "pattern", "task", "query", "url"].map((key) => record[key]).find((value) => typeof value === "string");
	const text = typeof first === "string" ? first : JSON.stringify(args);
	const line = text.replace(/\s+/g, " ").trim();
	return line.length > SUMMARY_CHARS ? `${line.slice(0, SUMMARY_CHARS - 1)}…` : line;
}

// --no-notify: hc otherwise types a note into the parent Pi's input whenever the viewer
// exits or reports error, which the parent reads as a message and acts on.
// The label lets better-sidebar offer a close button on viewers only.
export function viewerArgs(target: MirrorTarget, file: string, parentPid: number): string[] {
	return ["run", "--bg", "--no-notify", "--label", "pi.subagent-view=1", "--name", mirrorName(target), "--cwd", target.cwd, "--", process.execPath, VIEWER, file, String(parentPid)];
}

function isAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}

// herdr kills a viewer with its parent terminal, before the viewer can delete its log.
function sweepStaleLogs(directory: string): void {
	for (const name of readdirSync(directory)) {
		const pid = Number(/^(\d+)-/.exec(name)?.[1]);
		if (pid && pid !== process.pid && !isAlive(pid)) rmSync(path.join(directory, name), { force: true });
	}
}

/**
 * Shows a running child as a herdr sub-agent terminal: a viewer started with `hc run`
 * from inside this Pi nests under it in the sidebar and opens as a peek.
 * Only a view; a failure here never affects the child.
 */
export function openHerdrMirror(target: MirrorTarget, env: NodeJS.ProcessEnv = process.env): SubagentMirror | undefined {
	if (!env.HC_TERMINAL_ID || env.PI_SUBAGENT_HERDR === "0") return undefined;
	const directory = path.join(os.tmpdir(), "pi-subagent-mirror");
	const file = path.join(directory, `${process.pid}-${target.id.replace(/[^A-Za-z0-9_-]/g, "_")}.jsonl`);
	let broken = false;
	const write = (event: MirrorEvent) => {
		if (broken) return;
		try {
			appendFileSync(file, `${JSON.stringify(event)}\n`);
		} catch {
			broken = true;
		}
	};

	try {
		mkdirSync(directory, { recursive: true });
		sweepStaleLogs(directory);
		write({ t: "start", type: target.type, name: target.name, task: target.task, cwd: target.cwd });
		const child = spawn("hc", viewerArgs(target, file, process.pid), {
			env,
			stdio: "ignore",
			windowsHide: true,
		});
		child.on("error", () => { broken = true; });
		child.unref();
	} catch {
		return undefined;
	}

	let pendingText = "";
	let timer: NodeJS.Timeout | undefined;
	const flushText = () => {
		if (timer) clearTimeout(timer);
		timer = undefined;
		if (!pendingText) return;
		write({ t: "text", d: pendingText });
		pendingText = "";
	};

	return {
		text(delta) {
			pendingText += delta;
			timer ??= setTimeout(flushText, TEXT_FLUSH_MS).unref();
		},
		tool(name, args) {
			flushText();
			write({ t: "tool", name, summary: summarizeArgs(args) });
		},
		toolEnd(name, isError) {
			write({ t: "tool_end", name, isError });
		},
		finish(details) {
			flushText();
			write({ t: "end", status: details.status === "completed" ? "completed" : "error", output: details.output ?? "", error: details.error });
			return details;
		},
	};
}
