// Copy and paste in a terminal drawn on the page, as Windows Terminal does: Ctrl+C copies when text is selected (and
// stays the agent's interrupt when none is), Ctrl+Shift+C always copies, Ctrl+V and Ctrl+Shift+V paste, and a right
// click copies the selection or, with none, pastes. Selecting while the agent takes the mouse: hold Shift.

/** The keys a terminal's key handler is given. */
export type Key = {
	readonly type: string;
	readonly key: string;
	readonly ctrlKey: boolean;
	readonly shiftKey: boolean;
	readonly altKey: boolean;
	readonly metaKey: boolean;
};

/** What a key does here: copy the selection, leave it to the page's paste, or go to the agent as typed. */
export function keyAction(key: Key, selected: boolean): "copy" | "paste" | "type" {
	if (key.type !== "keydown" || key.altKey) return "type";
	const letter = key.key.toLowerCase();
	// macOS's Cmd+C / Cmd+V: the page's own copy and paste.
	if (key.metaKey && !key.ctrlKey) return letter === "c" && selected ? "copy" : letter === "v" ? "paste" : "type";
	if (!key.ctrlKey) return "type";
	if (letter === "c" && (key.shiftKey || selected)) return "copy";
	if (letter === "v") return "paste";
	return "type";
}

/**
 * Puts `text` on the clipboard: uses the Clipboard API on secure contexts, or runs the synchronous textarea copy
 * fallback inside the current user gesture when the Clipboard API is unavailable or fails.
 */
export async function copyText(text: string): Promise<void> {
	if (typeof window !== "undefined" && window.isSecureContext && navigator.clipboard?.writeText) {
		try {
			await navigator.clipboard.writeText(text);
			return;
		} catch {
			// Fall through to execCommand fallback below.
		}
	}
	const field = document.createElement("textarea");
	field.value = text;
	field.setAttribute("readonly", "");
	field.style.position = "fixed";
	field.style.opacity = "0";
	document.body.append(field);
	field.select();
	try {
		document.execCommand("copy");
	} finally {
		field.remove();
	}
}
