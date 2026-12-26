// The last screen of each terminal, kept so a new view draws it at once, dimmed, while it connects (about half a second
// for Rex's helper process): in memory, and on disk so it outlives Pi's restarts. Only the visible screen, a few tens of
// KB; it goes with its terminal, and a file untouched for a week goes at start.

import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { RexTerminal } from "./contract.ts";

/** The most a kept screen may be: more is not a screen. */
const MAX = 256 * 1024;
const WEEK_MS = 7 * 24 * 60 * 60_000;

export class Screens {
	readonly #folder: string;
	readonly #kept = new Map<string, string>();

	constructor(root = join(homedir(), ".pi-agent-launcher")) {
		this.#folder = join(root, "screens");
	}

	#file(terminal: RexTerminal): string {
		return join(this.#folder, `${terminal.replace(/^block:/, "").replace(/[^A-Za-z0-9-]/g, "")}.vt`);
	}

	/** `terminal`'s last screen, if one was kept. */
	async get(terminal: RexTerminal): Promise<string | undefined> {
		const known = this.#kept.get(terminal);
		if (known !== undefined) return known;
		const read = await readFile(this.#file(terminal), "utf8").catch(() => undefined);
		if (read !== undefined && read.length <= MAX) this.#kept.set(terminal, read);
		return read !== undefined && read.length <= MAX ? read : undefined;
	}

	/** Keeps `screen` as `terminal`'s last. */
	async save(terminal: RexTerminal, screen: string): Promise<void> {
		if (screen === "" || screen.length > MAX) return;
		this.#kept.set(terminal, screen);
		await mkdir(this.#folder, { recursive: true, mode: 0o700 });
		await writeFile(this.#file(terminal), screen, { mode: 0o600 });
	}

	/** Forgets `terminal`'s screen. */
	async drop(terminal: RexTerminal): Promise<void> {
		this.#kept.delete(terminal);
		await rm(this.#file(terminal), { force: true });
	}

	/** Removes the files untouched for a week (terminals that went while Pi was away). */
	async prune(now = Date.now()): Promise<void> {
		for (const name of await readdir(this.#folder).catch(() => [] as string[])) {
			const file = join(this.#folder, name);
			const { mtimeMs } = await stat(file).catch(() => ({ mtimeMs: now }));
			if (now - mtimeMs > WEEK_MS) await rm(file, { force: true });
		}
	}
}

/** The one the server keeps. */
export const screens = new Screens();
