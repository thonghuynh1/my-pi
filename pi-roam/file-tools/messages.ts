// The texts people read.

import { fileToolsPlugin } from "./plugin.ts";

export const messages = fileToolsPlugin.messages({
	en: {
		insert: "Insert into chat",
		noChat: "Insert into chat (open the chat first)",
		copyPath: "Copy path",
		copyRelativePath: "Copy relative path",
		copyFailed: "The browser didn't allow the copy.",
		editor: "Edit",
		view: "View",
		loading: "Loading…",
		unavailable: "This machine's files aren't available to you here.",
		editing: (name: string) => `Edit ${name}`,
		save: "Save",
		saving: "Saving…",
		saved: "Saved",
		unsaved: "Unsaved",
		readOnly: "You can read this file here, not change it.",
		notText: "This file is too large to edit here, or isn't UTF-8 text.",
		changed: "This file changed on disk while you were editing.",
		gone: "This file is no longer there. Saving makes it again.",
		reload: "Discard mine and reload",
		overwrite: "Overwrite with mine",
		notSaved: (status: string) => `Not saved: the upload failed (${status}). Your changes are still here.`,
		lines: (from: number, to: number) => (from === to ? ` line ${from} ` : ` lines ${from}-${to} `),
	},
});
