// Production Rex subagent lifecycle coordinator enforcing INV-002..INV-005 and PRG-001 over persisted hooks/<id>/ files.

import { clearReplyFile, markReplyDelivered, type ReplyRecord, readPendingReply, writeTurnFile } from "./reply-outbox.ts";

export interface SubagentEntry {
	readonly terminal: string;
	readonly name: string;
	readonly hooksDir: string;
	turn: number;
	deliveredTurn: number;
	stopped: boolean;
}

export type SendCheck = { readonly ok: true } | { readonly ok: false; readonly why: string };

export class RexSubagentCoordinator {
	readonly #entries = new Map<string, SubagentEntry>();

	/** Registers a newly started or hydrated-from-store subagent terminal. */
	register(opts: {
		readonly terminal: string;
		readonly name: string;
		readonly hooksDir: string;
		readonly turn?: number;
		readonly deliveredTurn?: number;
		readonly stopped?: boolean;
		readonly writeTurn?: boolean;
	}): SubagentEntry {
		const turn = opts.turn ?? 1;
		const entry: SubagentEntry = {
			terminal: opts.terminal,
			name: opts.name,
			hooksDir: opts.hooksDir,
			turn,
			deliveredTurn: opts.deliveredTurn ?? 0,
			stopped: opts.stopped ?? false,
		};
		this.#entries.set(opts.terminal, entry);
		if (opts.writeTurn !== false && !entry.stopped) {
			writeTurnFile(entry.hooksDir, entry.turn);
		}
		return entry;
	}

	get(terminal: string): SubagentEntry | undefined {
		return this.#entries.get(terminal);
	}

	has(terminal: string): boolean {
		return this.#entries.has(terminal);
	}

	all(): readonly SubagentEntry[] {
		return [...this.#entries.values()];
	}

	forget(terminal: string): void {
		this.#entries.delete(terminal);
	}

	/** INV-003: if `agy` calls `pi_tell_main` during the active turn, deliver once and mark turn delivered. */
	onEarlyTellMain(terminal: string): boolean {
		const entry = this.#entries.get(terminal);
		if (entry === undefined || entry.stopped) return true;
		if (entry.deliveredTurn >= entry.turn) return false;
		entry.deliveredTurn = entry.turn;
		markReplyDelivered(entry.hooksDir, entry.turn);
		return true;
	}

	/** INV-004 + F-009: refuse follow-up while working, needs, stopped, or while a turn reply is still pending delivery. */
	canSend(terminal: string, state: "working" | "needs" | "done" | "idle"): SendCheck {
		const entry = this.#entries.get(terminal);
		if (entry === undefined) return { ok: true };
		if (entry.stopped) return { ok: false, why: `${entry.name} has been stopped.` };
		if (state === "working") return { ok: false, why: `${entry.name} is still working; wait for its reply before sending a follow-up.` };
		if (state === "needs") return { ok: false, why: `${entry.name} is waiting for human approval; resolve it in the tab first.` };
		if (entry.deliveredTurn < entry.turn || readPendingReply(entry.hooksDir) !== undefined) {
			return { ok: false, why: `${entry.name}'s last reply is still being delivered; retry in a moment.` };
		}
		return { ok: true };
	}

	/** Advances turn counter and persists `turn.json` when a follow-up is permitted. */
	beginFollowUp(terminal: string, state: "working" | "needs" | "done" | "idle"): SendCheck & { readonly turn?: number } {
		const check = this.canSend(terminal, state);
		if (!check.ok) return check;
		const entry = this.#entries.get(terminal);
		if (entry === undefined) return { ok: true };
		entry.turn += 1;
		writeTurnFile(entry.hooksDir, entry.turn);
		return { ok: true, turn: entry.turn };
	}

	/**
	 * PRG-001 + INV-003 + INV-005: reconciles any undelivered `reply.json` off disk (independent of Rex availability),
	 * calling `deliver` at most once per turn and advancing `deliveredTurn` monotonically.
	 */
	async reconcile(
		terminal: string,
		deliver: (name: string, record: ReplyRecord) => Promise<void>,
	): Promise<{ readonly delivered: boolean; readonly turn?: number }> {
		const entry = this.#entries.get(terminal);
		if (entry === undefined) return { delivered: false };
		const pending = readPendingReply(entry.hooksDir);
		if (pending === undefined) return { delivered: false };
		if (entry.stopped || pending.turn <= entry.deliveredTurn) {
			markReplyDelivered(entry.hooksDir, Math.max(entry.deliveredTurn, pending.turn));
			return { delivered: false };
		}
		await deliver(entry.name, pending);
		entry.deliveredTurn = pending.turn;
		markReplyDelivered(entry.hooksDir, pending.turn);
		return { delivered: true, turn: pending.turn };
	}

	/** INV-005: marks subagent stopped and removes pending outbox files so late Stop replies are suppressed. */
	stop(terminal: string): SubagentEntry | undefined {
		const entry = this.#entries.get(terminal);
		if (entry === undefined) return undefined;
		entry.stopped = true;
		clearReplyFile(entry.hooksDir);
		return entry;
	}
}
