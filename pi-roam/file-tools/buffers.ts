// The files being edited, by workspace, machine and path: a tab closed or taken by the next file keeps its unsaved
// changes here, its undo history with them, until they are saved or discarded or the page is left (which asks first).

import type { EditorState, Text } from "@codemirror/state";
import type { FileText } from "./file-text.ts";

/** A file being edited. */
export type Buffer = {
	state: EditorState;
	/** The file as read or saved last, and the editor's text of it. */
	disk: FileText;
	saved: Text;
};

const buffers = new Map<string, Buffer>();

/** The unsaved buffer kept as `key`. */
export function kept(key: string): Buffer | undefined {
	return buffers.get(key);
}

/** Whether `buffer` differs from its file. */
export function unsaved(buffer: Buffer): boolean {
	return !buffer.state.doc.eq(buffer.saved);
}

/** Keeps `buffer` as `key` while it has unsaved changes. */
export function keep(key: string, buffer: Buffer): void {
	if (unsaved(buffer)) buffers.set(key, buffer);
	else buffers.delete(key);
}

/** Asks before the page is left with unsaved changes; answers how to stop. */
export function guardLeaving(): () => void {
	const ask = (event: BeforeUnloadEvent) => {
		if (buffers.size > 0) event.preventDefault();
	};
	addEventListener("beforeunload", ask);
	return () => removeEventListener("beforeunload", ask);
}
