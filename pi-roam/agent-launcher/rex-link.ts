// The server's one link to Rex for the plugin's life: the terminals Rex has (each session's, read in parallel and cached
// with event-driven invalidation), opening an agent's terminal in Rex's "Pi agents" session, closing one, and reading a
// screen. It connects when first asked and again after the connection is lost; `dispose` ends it.

import { RexControl, type RexEvent } from "./rex.ts";

/** The Rex session the launcher opens its terminals in, found by this label. */
export const AGENTS_SESSION = "Pi agents";
const SHELL_FLAVOR = "com.superlogical.terminal.shell";
const TERMINAL_CREATOR = "com.superlogical.terminal";
/** How long a new shell is quiet before the agent's command is typed, and the longest wait for it. */
const QUIET_MS = 700;
const READY_MS = 12_000;
/** How long cached directory rows are trusted for fast `find()` lookups without re-querying Rex. */
const CACHE_TTL_MS = 15_000;

/** A terminal on the Rex server. */
export type RexRow = {
	/** The block's ID (`block:<uuid>`). */
	readonly terminal: string;
	readonly session: string;
	/** Its session's label. */
	readonly place: string;
	/** Its label: the program's title, or the name it was opened with. */
	readonly name: string;
};

/** What `screen` answers: the terminal's title and the rows of its live screen, top to bottom. */
export type RexScreen = { readonly title: string; readonly lines: readonly string[] };

type SessionList = { readonly sessions?: readonly { readonly session_id: string; readonly label: string }[] | null };
type BlockList = {
	readonly blocks?:
		| readonly {
				readonly block_id: string;
				readonly label?: string;
				readonly creator_name?: string;
				readonly placement?: string;
		  }[]
		| null;
};

const DIRECTORY_EVENTS = new Set([
	"session_created",
	"session_destroyed",
	"session_label_changed",
	"session_moved",
	"session_view_changed",
	"block_created",
	"block_closed",
]);

export class RexLink {
	#control: Promise<RexControl> | undefined;
	#rows = new Map<string, RexRow>();
	#rowsAt = 0;
	#dirty = true;
	#listing: Promise<readonly RexRow[]> | undefined;

	/** The control connection, opened anew when the last one closed. */
	async control(): Promise<RexControl> {
		const current = this.#control === undefined ? undefined : await this.#control.catch(() => undefined);
		if (current !== undefined && !current.closed) return current;
		const opening = RexControl.open("pi-agent-launcher").then(async (control) => {
			control.onEvent((evt) => this.#onEvent(evt));
			control.onClose(() => {
				this.#dirty = true;
			});
			await control.call("session.attach_all", { event_scope: "session" });
			return control;
		});
		this.#control = opening;
		opening.catch(() => {
			if (this.#control === opening) this.#control = undefined;
		});
		return opening;
	}

	#onEvent(evt: RexEvent): void {
		if (evt.event === "block_closed" && typeof evt.payload.block_id === "string") {
			this.#rows.delete(evt.payload.block_id);
			return;
		}
		if (DIRECTORY_EVENTS.has(evt.event)) {
			this.#dirty = true;
		}
	}

	/** Synchronous cache lookup for `terminal`, when already known and not invalidated. */
	cached(terminal: string): RexRow | undefined {
		if (this.#dirty || Date.now() - this.#rowsAt > CACHE_TTL_MS) return undefined;
		return this.#rows.get(terminal);
	}

	/** Every terminal placed in a layout, in the sessions' order. Coalesces concurrent calls and queries sessions in parallel. */
	async list(): Promise<readonly RexRow[]> {
		if (this.#listing !== undefined) return this.#listing;
		const run = this.#fetchList().finally(() => {
			if (this.#listing === run) this.#listing = undefined;
		});
		this.#listing = run;
		return run;
	}

	async #fetchList(): Promise<readonly RexRow[]> {
		const control = await this.control();
		const { sessions } = await control.call<SessionList>("session.list");
		const sessionList = sessions ?? [];
		const perSession = await Promise.all(
			sessionList.map(async ({ session_id: session, label: place }) => {
				const { blocks } = await control.call<BlockList>("session.list_blocks", { session_id: session });
				const found: RexRow[] = [];
				for (const block of blocks ?? []) {
					if (block.creator_name === TERMINAL_CREATOR && block.placement === "placed") {
						found.push({ terminal: block.block_id, session, place, name: block.label ?? "" });
					}
				}
				return found;
			}),
		);
		const rows = perSession.flat();
		this.#rows = new Map(rows.map((row) => [row.terminal, row]));
		this.#rowsAt = Date.now();
		this.#dirty = false;
		return rows;
	}

	/** The row of `terminal`, or none where Rex has no such terminal now. Uses the warm directory cache when valid. */
	async find(terminal: string): Promise<RexRow | undefined> {
		const hit = this.cached(terminal);
		if (hit !== undefined) return hit;
		return (await this.list()).find((row) => row.terminal === terminal);
	}

	/**
	 * Opens a shell named `name` in `folder`, in a window of its own in the agents' session, and types the line `command`
	 * makes of the new terminal into it once the shell is quiet (nothing for an empty line). Typing goes on after the answer.
	 */
	async open(
		name: string,
		folder: string,
		command: (terminal: string) => Promise<string>,
		onTypeFailed: (error: unknown) => void,
	): Promise<string> {
		const control = await this.control();
		const layout = { block: { flavor: SHELL_FLAVOR, label: name, options: { cwd: folder } } };
		const { sessions } = await control.call<SessionList>("session.list");
		const existing = (sessions ?? []).find((session) => session.label === AGENTS_SESSION);
		let session: string;
		let terminal: string | null | undefined;
		if (existing === undefined) {
			const made = await control.call<{
				session_id: string;
				initial_windows?: readonly { block_ids?: readonly (string | null)[] | null }[] | null;
			}>("session.create", { label: AGENTS_SESSION, initial_windows: [{ window_label: name, layout }] });
			session = made.session_id;
			terminal = made.initial_windows?.[0]?.block_ids?.[0];
		} else {
			session = existing.session_id;
			const made = await control.call<{ block_ids?: readonly (string | null)[] | null }>("session.new_window", {
				session_id: session,
				focus: false,
				window_label: name,
				layout,
			});
			terminal = made.block_ids?.[0];
		}
		if (typeof terminal !== "string") throw new Error("agent launcher: Rex opened no terminal");
		// Seed the cache immediately so opening the new tab attaches with 0ms lookup latency.
		this.#rows.set(terminal, { terminal, session, place: AGENTS_SESSION, name });
		this.#rowsAt = Date.now();
		this.#dirty = false;
		const line = await command(terminal);
		if (line !== "") void this.#typeWhenQuiet(session, terminal, line).catch(onTypeFailed);
		return terminal;
	}

	/** Pastes `text` into `terminal` and presses Enter. */
	async send(terminal: string, text: string): Promise<void> {
		const row = await this.find(terminal);
		if (row === undefined) throw new Error("agent launcher: that terminal is gone");
		await (await this.control()).call("com.superlogical.terminal.input", {
			session_id: row.session,
			block_id: terminal,
			args: { parts: [{ paste: text }, { key: "enter" }] },
		});
	}

	/** When the Rex server started: it moves when Rex restarts, and its terminals' programs with it. */
	async started(): Promise<string> {
		const { started_at } = await (await this.control()).call<{ started_at?: string }>("server.status");
		return started_at ?? "";
	}

	/** Closes `terminal`, its program with it. */
	async close(terminal: string): Promise<void> {
		const row = await this.find(terminal);
		if (row === undefined) return;
		this.#rows.delete(terminal);
		await (await this.control()).call("block.close", { session_id: row.session, block_id: terminal });
	}

	/** The live screen of `row` as text. */
	async screen(row: RexRow): Promise<RexScreen> {
		const { content } = await (await this.control()).call<{ content?: string }>("com.superlogical.terminal.format", {
			session_id: row.session,
			block_id: row.terminal,
			args: { format: "text", area: { from: { tag: "active", x: 0, y: 0 } }, trim: true },
		});
		return { title: row.name, lines: (content ?? "").split(/\r?\n/) };
	}

	/** Types `command` and Enter into the shell of `terminal` in `session` once it printed and went quiet. */
	async #typeWhenQuiet(session: string, terminal: string, command: string): Promise<void> {
		const row: RexRow = { terminal, session, place: AGENTS_SESSION, name: "" };
		const started = Date.now();
		let last = "";
		let changed = Date.now();
		while (Date.now() - started < READY_MS) {
			await new Promise((resolve) => setTimeout(resolve, 150));
			const now = (await this.screen(row)).lines.join("\n");
			if (now !== last) {
				last = now;
				changed = Date.now();
			} else if (now.trim() !== "" && Date.now() - changed > QUIET_MS) break;
		}
		await (await this.control()).call("com.superlogical.terminal.input", {
			session_id: session,
			block_id: terminal,
			args: { parts: [{ paste: command }, { key: "enter" }] },
		});
	}

	/** Ends the connection; the next call opens another. */
	dispose(): void {
		void this.#control?.then((control) => control.close()).catch(() => undefined);
		this.#control = undefined;
		this.#dirty = true;
	}
}
