// Bringing each Antigravity back with its own conversation after Rex restarts. Rex starts a terminal's program again from
// its command line, and agy's never holds its conversation: Rex's rule for it runs `agy --continue`, the latest, in
// every terminal. So agy's hooks tell the launcher each terminal's conversation, the user's init.lua leaves the
// launcher's agy (they have --add-dir) to it, and once Rex has restarted (its start time moved), each of them found at
// its shell is started again as `agy --conversation <id> --add-dir <its hooks>`: from then on Rex's own rule for that
// command line brings it back by itself.

import type { Found } from "./detect.ts";

/** How long after Rex restarted a terminal may still be resumed, and how many looks its shell must show first. */
const WITHIN_MS = 2 * 60_000;
const STEADY = 2;

/** Whether `text` is an agy conversation id (a UUID, as agy writes them). */
export function isConversationId(text: unknown): text is string {
	return typeof text === "string" && /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(text);
}

/** The line typed into a terminal's shell to bring its agy back: its conversation, its hooks folder. */
export function resumeLine(conversation: string, hooks: string): string {
	if (!isConversationId(conversation)) throw new Error("agent launcher: not a conversation id");
	if (hooks.includes("'")) throw new Error("agent launcher: the hooks folder can't be quoted");
	return `agy --conversation ${conversation} --add-dir '${hooks}'`;
}

const WORDS = /'[^']*'|"[^"]*"|\S+/g;

/** Removes existing continue/conversation flags from an `agy` command so `--conversation <id>` replaces them cleanly. */
function stripAgyResume(words: readonly string[]): string[] {
	const out: string[] = [];
	for (let i = 0; i < words.length; i += 1) {
		const word = words[i] ?? "";
		if (word === "--continue" || word === "-c") continue;
		if (word === "--conversation" || word === "--resume" || word === "-r") {
			i += 1;
			continue;
		}
		if (/^(--conversation|--resume|-r)=/.test(word)) continue;
		out.push(word);
	}
	return out;
}

/** Removes an existing `resume <target>` pair from a `codex` command so `resume <id>` replaces it cleanly. */
function stripCodexResume(words: readonly string[]): string[] {
	const out: string[] = [];
	for (let i = 0; i < words.length; i += 1) {
		const word = words[i] ?? "";
		if (word === "resume") {
			i += 1;
			continue;
		}
		out.push(word);
	}
	return out;
}

/**
 * The line that brings back the agent a terminal was started with (`launched`, as typed) in `conversation`: agy and
 * Codex, whose command lines never hold the conversation they are in; undefined for another (Claude Code tells Rex
 * itself, with OSC 7577). When `conversation` is omitted (no hook turn ran before Rex restarted), brings agy/Codex back
 * with its saved launch line instead of leaving the terminal stranded at its shell prompt.
 */
export function resumeLineOf(launched: string, conversation?: string): string | undefined {
	const words = launched.trim().match(WORDS);
	if (words === null || words.length === 0) return undefined;
	const program = words[0];
	if (program !== "agy" && program !== "codex") return undefined;
	if (conversation === undefined) return words.join(" ");
	if (!isConversationId(conversation)) return undefined;
	if (program === "agy") return `${stripAgyResume(words).join(" ")} --conversation ${conversation}`;
	return `${stripCodexResume(words).join(" ")} resume ${conversation}`;
}

/** The terminals waiting to be resumed since Rex restarted, and what each look of their screens does. */
export class Resumes {
	readonly #waiting = new Map<string, { since: number; shells: number }>();

	/** Rex restarted: `terminals` (agy/Codex managed by the launcher) wait for their shells. */
	restarted(terminals: Iterable<string>, now: number): void {
		for (const terminal of terminals) this.#waiting.set(terminal, { since: now, shells: 0 });
	}

	has(terminal: string): boolean {
		return this.#waiting.has(terminal);
	}

	/**
	 * What a look of `terminal`'s screen says to do: `type` the resume line (its shell showed, steady), `wait` (shell
	 * still booting or not yet steady), or `drop` it (an agent showed instead, as Rex or the person started one, or too
	 * long went by).
	 */
	saw(terminal: string, found: Found, now: number): "type" | "wait" | "drop" {
		const waiting = this.#waiting.get(terminal);
		if (waiting === undefined) return "drop";
		if (now - waiting.since > WITHIN_MS) {
			this.#waiting.delete(terminal);
			return "drop";
		}
		if (found === "blank") {
			waiting.shells = 0;
			return "wait";
		}
		if (found !== "shell") {
			this.#waiting.delete(terminal);
			return "drop";
		}
		waiting.shells += 1;
		if (waiting.shells < STEADY) return "wait";
		this.#waiting.delete(terminal);
		return "type";
	}

	forget(terminal: string): void {
		this.#waiting.delete(terminal);
	}
}
