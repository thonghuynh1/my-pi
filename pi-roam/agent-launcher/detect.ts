// What an agent is doing, read from its terminal as a person would: its title and the last lines of its screen. The
// agents tell nobody else: none is configured for this. The signs were read from the screens of Antigravity 1.6, Claude
// Code 2.1 and Codex 0.177, and for the others from what Herdr looks for; an agent that words them anew shows as idle
// until a line here says so.

/** What a screen says: at work, asking the person, at its prompt, or gone (the shell's prompt is back). */
export type Found = "working" | "needs" | "idle" | "shell";

/** Lines looked at from the bottom: an agent's dialog and status stand there, its answers scroll away above. */
const BOTTOM = 14;

const SHELL = /^(PS [^>]*>|[^\s@]+@[^\s:]+:.*[$#]|[A-Za-z]:\\[^>]*>|[^\s@]+@\S+ .*%|\S+ ?%)\s*$/;

/** A menu's keys: one to choose and one to leave, by the words the agents have for them. */
const CHOOSE = /\b(enter|return)\s+(to\s+)?(confirm|select|submit|accept|continue|toggle)\b/i;
const LEAVE = /\besc\s+(to\s+)?(cancel|skip|dismiss|close)\b/i;
/** A question of an agent's, with its answers. */
const ASKS = [
	// Antigravity: its dialogs' keys; its slash menu's end at "tab Complete".
	/↑\/↓ navigate\b.*\b(tab amend|esc skip|enter confirm)\b/i,
	/\bdo you want to\b[^\n]*\?[\s\S]*^\s*[❯›>]?\s*1\.\s*yes\b/im,
	/\b(allow command\?|requesting permission for:|permission required|waiting for approval)/i,
	/\[y\/n\]\s*$/i,
	/\b(run|allow|proceed|skip)\b[^\n]*\((y|esc or n)\)/i,
];

const SPINNER = /^\s*[\u2801-\u28ff]{1,2}\s+[A-Za-z]/m;
const WORKS = [
	SPINNER,
	/\besc\s+(again\s+)?(to\s+)?(interrupt|cancel|stop)\b/i,
	/\bctrl\+c\s+to\s+(interrupt|stop)\b/i,
	// Claude Code's own mark: "✻ Pondering… (12s".
	/^\s*[*·✢✳✶✻✽]\s+\S[^\n]*…(\s+\(\d+|\s*$)/m,
	/[■⬝]{4,}/,
];

/** What the screen `lines` (top to bottom) under `title` say. */
export function detect(title: string, lines: readonly string[]): Found {
	const shown = lines.filter((line) => line.trim() !== "");
	const last = shown.at(-1) ?? "";
	if (SHELL.test(last)) return "shell";
	const bottom = shown.slice(-BOTTOM).join("\n");
	const keys = shown.slice(-4).join("\n");
	if (/action required/i.test(title)) return "needs";
	if (CHOOSE.test(keys) && LEAVE.test(keys) && !/\btab complete\b/i.test(keys)) return "needs";
	if (ASKS.some((sign) => sign.test(bottom))) return "needs";
	// A spinner in the title (Claude Code's, Codex's); Claude Code's idle mark there is a star.
	if (/(^|\s)[\u2801-\u28ff\u25d0-\u25d3](\s|$)/.test(title)) return "working";
	return WORKS.some((sign) => sign.test(bottom)) ? "working" : "idle";
}
