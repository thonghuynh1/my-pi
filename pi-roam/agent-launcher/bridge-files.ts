// The bridge's files in the person's home folder (`~/.pi-agent-launcher`), the same on every computer: the stdio shim
// agents start as their MCP server, each terminal's key (only this account reads the folder), and the per-terminal MCP
// configs of the agents that take a file. A terminal's files go with it.

import { copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { PI_EXTENSION_SOURCE, SHIM_SOURCE } from "./bridge-shim.ts";
import type { RexTerminal } from "./contract.ts";

const ROOT = join(homedir(), ".pi-agent-launcher");
const KEYS = join(ROOT, "keys");
const CONFIGS = join(ROOT, "configs");
const HOOKS = join(ROOT, "hooks");
/** Where hooks were kept before they were every agent's. */
const OLD_HOOKS = join(ROOT, "agy");
export const SHIM = join(ROOT, "pi-bridge.mjs");
export const PI_EXTENSION = join(ROOT, "pi-mcp.mjs");

/** A file name of `terminal`: its id without the `block:` prefix. */
const idOf = (terminal: string) => terminal.replace(/^block:/, "").replace(/[^A-Za-z0-9-]/g, "");

/** Writes the shim and the Pi CLI's extension (again: a new plugin version brings new ones) and makes the folders. */
export async function writeShim(): Promise<void> {
	await mkdir(KEYS, { recursive: true, mode: 0o700 });
	await mkdir(CONFIGS, { recursive: true, mode: 0o700 });
	await writeFile(SHIM, SHIM_SOURCE, { mode: 0o600 });
	await writeFile(PI_EXTENSION, PI_EXTENSION_SOURCE, { mode: 0o600 });
}

/** Keeps `terminal`'s key, where the shim finds it. */
export async function writeKey(terminal: RexTerminal, url: string, token: string): Promise<void> {
	await writeFile(join(KEYS, `${idOf(terminal)}.json`), JSON.stringify({ url, token }), { mode: 0o600 });
}

/** Writes `terminal`'s MCP config for an agent that takes a file, and answers its path. */
export async function writeConfig(terminal: RexTerminal, agent: string, config: object): Promise<string> {
	const file = join(CONFIGS, `${idOf(terminal)}.${agent}.json`);
	await writeFile(file, JSON.stringify(config), { mode: 0o600 });
	return file;
}

/** Removes `terminal`'s key, configs and hooks. */
export async function dropFiles(terminal: RexTerminal): Promise<void> {
	const id = idOf(terminal);
	for (const folder of [HOOKS, OLD_HOOKS]) await rm(join(folder, id), { recursive: true, force: true });
	await rm(join(KEYS, `${id}.json`), { force: true });
	for (const name of await readdir(CONFIGS).catch(() => [] as string[]))
		if (name.startsWith(`${id}.`)) await rm(join(CONFIGS, name), { force: true });
}

/** Removes the files of every terminal but `kept`'s: those left by terminals that went while the server was away. */
export async function pruneFiles(kept: ReadonlySet<string>): Promise<void> {
	const ids = new Set([...kept].map(idOf));
	for (const folder of [KEYS, CONFIGS, HOOKS, OLD_HOOKS])
		for (const name of await readdir(folder).catch(() => [] as string[]))
			if (!ids.has(name.split(".")[0] ?? "")) await rm(join(folder, name), { recursive: true, force: true });
}

/** The MCP server's name the launcher keeps in agents' own config files. */
const ENTRY = "pi_roam";

/**
 * Keeps the bridge in Antigravity's MCP config (`~/.gemini/config/mcp_config.json` under `home`), which has no per-run
 * option: the shim with no block, so it finds its terminal by REX_BLOCK (outside Pi's terminals: a server with no tools).
 * Only its own entry is written, the file backed up before the first change; a computer without Antigravity, or a file
 * that is no JSON, is left alone. Answers what it did.
 */
export async function keepAgyEntry(
	node: string,
	shim: string,
	home = homedir(),
): Promise<"absent" | "kept" | "written" | "unreadable"> {
	const folder = join(home, ".gemini", "config");
	if ((await stat(folder).catch(() => undefined))?.isDirectory() !== true) return "absent";
	const file = join(folder, "mcp_config.json");
	let text: string | undefined;
	try {
		text = await readFile(file, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") return "unreadable";
	}
	let config: { mcpServers?: Record<string, unknown> } & Record<string, unknown>;
	try {
		config = text === undefined || text.trim() === "" ? {} : JSON.parse(text.replace(/^\uFEFF/, ""));
	} catch {
		return "unreadable";
	}
	const isMap = (value: unknown) => typeof value === "object" && value !== null && !Array.isArray(value);
	if (!isMap(config) || (config.mcpServers !== undefined && !isMap(config.mcpServers))) return "unreadable";
	const entry = { command: node, args: [shim] };
	if (JSON.stringify(config.mcpServers?.[ENTRY]) === JSON.stringify(entry)) return "kept";
	const backup = `${file}.before-pi-roam`;
	if (text !== undefined && (await stat(backup).catch(() => undefined)) === undefined) await copyFile(file, backup);
	// Whole or not at all: a half-written file would break Antigravity.
	const next = `${file}.pi-roam-new`;
	await writeFile(next, `${JSON.stringify({ ...config, mcpServers: { ...config.mcpServers, [ENTRY]: entry } }, null, 2)}\n`);
	await rename(next, file);
	return "written";
}

/**
 * The commands that run the shim's hook mode for `agent` in `terminal`, one for each event. Each is named by its whole
 * path (agy runs no bare names): a wrapper written in the terminal's hooks folder, a .cmd on Windows, a .sh elsewhere;
 * or, `direct`, node itself with forward slashes, which both cmd and Git Bash run (Claude Code's hooks go through bash).
 * `shared`: one wrapper for every terminal, the terminal read from REX_BLOCK, for an agent that trusts a hook by its
 * command (Codex asks again whenever it changes).
 */
export async function writeHooks(
	terminal: RexTerminal,
	agent: string,
	events: readonly string[],
	{ node = process.execPath, platform = process.platform as string, root = ROOT, direct = false, shared = false } = {},
): Promise<Record<string, string>> {
	const folder = shared ? join(root, "shared-hooks") : join(root, "hooks", idOf(terminal));
	await mkdir(folder, { recursive: true, mode: 0o700 });
	const windows = platform === "win32";
	const shim = join(root, "pi-bridge.mjs");
	const commands: Record<string, string> = {};
	for (const event of events) {
		const args = `hook ${event} ${shared ? "-" : terminal} ${agent}`;
		if (direct) {
			commands[event] = `"${node.replaceAll("\\", "/")}" "${shim.replaceAll("\\", "/")}" ${args}`;
			continue;
		}
		const wrapper = join(folder, `hook-${agent}-${event}.${windows ? "cmd" : "sh"}`);
		const line = windows ? `@"${node}" "${shim}" ${args}`.replaceAll("%", "%%") : `exec "${node}" "${shim}" ${args}`;
		await writeFile(wrapper, `${windows ? "" : "#!/bin/sh\n"}${line}\n`, { mode: 0o700 });
		commands[event] = windows ? wrapper : `sh "${wrapper}"`;
	}
	return commands;
}

/** The folder of `terminal`'s hooks (Antigravity's `--add-dir`). */
export function hooksFolderOf(terminal: RexTerminal, root = ROOT): string {
	return join(root, "hooks", idOf(terminal));
}

/**
 * Writes `terminal`'s Antigravity hooks (tstack's way: `<folder>/.agents/hooks.json`, the folder given to agy with
 * `--add-dir`, so nothing goes in the project): a turn starting, a turn settled. Answers the folder.
 */
export async function writeAgyHooks(terminal: RexTerminal, options: Parameters<typeof writeHooks>[3] = {}): Promise<string> {
	const commands = await writeHooks(terminal, "agy", ["PreInvocation", "Stop"], options);
	const folder = join(options.root ?? ROOT, "hooks", idOf(terminal));
	const hooks = Object.fromEntries(Object.entries(commands).map(([event, command]) => [event, [{ type: "command", command, timeout: 30 }]]));
	await mkdir(join(folder, ".agents"), { recursive: true, mode: 0o700 });
	await writeFile(join(folder, ".agents", "hooks.json"), JSON.stringify({ "pi-roam": hooks }, null, 2));
	return folder;
}
