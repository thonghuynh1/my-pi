// The editor of a file's tab (editing.tsx puts it there): a text file in CodeMirror, saved by Ctrl+S or Save through the Files plugin's
// own upload, so what the reader may write is the machine's to say. A save first reads the file again: one changed
// since the editor read it (the agent, another program) is never written over without asking. While the pane shows, the
// file's time is looked at every few seconds: a change on disk replaces a text with no unsaved edits, and is said over
// one with some.

import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { bracketMatching, HighlightStyle, indentOnInput, syntaxHighlighting } from "@codemirror/language";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { Compartment, EditorState, type Extension, Text } from "@codemirror/state";
import {
	drawSelection,
	EditorView,
	highlightActiveLine,
	highlightActiveLineGutter,
	keymap,
	lineNumbers,
} from "@codemirror/view";
import { Button } from "@earendil-works/elanor-react";
import { type Context, lastName, parentPath, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { Files } from "@earendil-works/pi-roam/v1/files";
import type { MentionPart } from "@earendil-works/pi-roam/v1/mentions";
import { ErrorLine, type Hold, useAction, useHeld, useMessages } from "@earendil-works/pi-roam/v1/web";
import { tags } from "@lezer/highlight";
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { type Buffer, keep, kept, unsaved } from "./buffers.ts";
import { chipAnd, useComposerOf } from "./composers.ts";
import type { Edited } from "./editing.tsx";
import styles from "./editor.module.css";
import { decoded, encoded, type FileText, sameText, TEXT_MAX } from "./file-text.ts";
import { grammarOf } from "./languages.ts";
import { messages } from "./messages.ts";

/** How often the file's time is looked at while the pane shows. */
const LOOK_MS = 3000;

type FilesHeld = Extract<Hold<typeof Files, ["access"]>, { readonly kind: "ready" }>["held"];

/** What stands between the editor and its file: changed or gone on disk. */
type Trouble = "changed" | "gone";

/** The bytes of file `path` now. */
async function readDisk(files: FilesHeld, path: string, ctx: Context): Promise<Uint8Array> {
	const { url } = await files.plain.download({ path, lasts: "once" }, ctx);
	const response = await fetch(url, { cache: "no-store", ...(ctx.abortSignal ? { signal: ctx.abortSignal } : {}) });
	if (!response.ok) throw new Error(`HTTP ${response.status}`);
	return new Uint8Array(await response.arrayBuffer());
}

/** What an edited file's unsaved changes are kept by. */
export function bufferKey({ session, machine, path }: Edited): string {
	return `${session}\n${machine}\n${path}`;
}

/** A file read, then edited; `onView` shows it as Pi does again. */
export function OpenFile({ session, machine, path, onView }: Edited & { readonly onView: () => void }) {
	const { t } = useMessages(messages);
	const key = bufferKey({ session, machine, path });
	const hold = useHeld(Files, { workspace: session, machine }, ["access"]);
	const files = hold.kind === "ready" ? hold.held : undefined;
	const { overlap } = useAction(files);
	// Unsaved edits of an earlier tab open at once.
	const [buffer, setBuffer] = useState(() => kept(key));
	const [failure, setFailure] = useState<string>();
	const load = useEffectEvent(async (signal: AbortSignal) => {
		if (files === undefined || buffer !== undefined) return;
		const read = await overlap(async (context) => {
			const ctx = withAbortSignal(signal, context);
			const { kind, size } = await files.plain.info({ path }, ctx);
			return kind === "file" && size <= TEXT_MAX ? decoded(await readDisk(files, path, ctx)) : undefined;
		});
		if (signal.aborted) return;
		if (read.kind === "failed") setFailure(read.error);
		else if (read.value === undefined) setFailure(t("notText"));
		else setBuffer(newBuffer(lastName(path), read.value));
	});
	const ready = files !== undefined;
	useEffect(() => {
		if (!ready) return;
		const aborted = new AbortController();
		void load(aborted.signal);
		return () => aborted.abort();
	}, [ready]);
	const refused = hold.kind === "failed" ? hold.error : hold.kind === "unavailable" ? t("unavailable") : undefined;
	const why = failure ?? refused;
	if (why !== undefined && buffer === undefined)
		return (
			<div className={styles.refused} role="alert">
				<p>{why}</p>
				<Button density="compact" hierarchy="secondary" onClick={onView}>
					{t("view")}
				</Button>
			</div>
		);
	if (buffer === undefined) return <p className={styles.note}>{t("loading")}</p>;
	return (
		<Editor buffer={buffer} files={files} id={key} machine={machine} onView={onView} path={path} session={session} />
	);
}

/** An editor's fresh state over `disk`. */
function newBuffer(name: string, disk: FileText): Buffer {
	const state = EditorState.create({ doc: textOf(disk), extensions: extensionsOf(name) });
	return { state, disk, saved: state.doc };
}

/** The editor's lines end at `\n` alone, whatever else a line holds. */
function textOf({ text }: FileText): Text {
	return Text.of(text.split("\n"));
}

function Editor({
	session,
	machine,
	path,
	id: key,
	buffer,
	files,
	onView,
}: Edited & {
	readonly onView: () => void;
	/** What the buffer is kept by. */
	readonly id: string;
	readonly buffer: Buffer;
	/** None while the connection is away: typing goes on, a save waits. */
	readonly files: FilesHeld | undefined;
}) {
	const { t } = useMessages(messages);
	const name = lastName(path);
	const writable = files?.data.access.kind === "use";
	const saving = useAction(files);
	const looking = useAction(files);
	const [dirty, setDirty] = useState(() => unsaved(buffer));
	const [trouble, setTrouble] = useState<Trouble>();
	const [failure, setFailure] = useState<string>();
	const parent = useRef<HTMLDivElement>(null);
	const view = useRef<EditorView>(undefined);

	/** The file is `disk` now; `text`: what the editor held when it became so. */
	const settled = useCallback(
		(disk: FileText, text: Text) => {
			buffer.disk = disk;
			buffer.saved = text;
			keep(key, buffer);
			setDirty(unsaved(buffer));
			setTrouble(undefined);
			setFailure(undefined);
		},
		[buffer, key],
	);

	/** The editor's text replaced by the file's: only what differs, so the caret and the scroll stay. */
	const show = useCallback(
		(disk: FileText) => {
			const editor = view.current;
			if (editor === undefined) return;
			const before = editor.state.doc.toString();
			const { text } = disk;
			let start = 0;
			while (start < before.length && start < text.length && before[start] === text[start]) start++;
			let end = 0;
			const most = Math.min(before.length, text.length) - start;
			while (end < most && before[before.length - 1 - end] === text[text.length - 1 - end]) end++;
			const insert = Text.of(text.slice(start, text.length - end).split("\n"));
			editor.dispatch({ changes: { from: start, to: before.length - end, insert } });
			settled(disk, editor.state.doc);
		},
		[settled],
	);

	const save = (over: boolean) => {
		const editor = view.current;
		if (editor === undefined || files === undefined || !writable || saving.pending) return;
		if (!over && !unsaved(buffer)) return;
		const text = editor.state.doc;
		const folder = parentPath(path);
		if (folder === undefined) return;
		setFailure(undefined);
		void saving.run(async (ctx) => {
			if (!over) {
				if ((await files.plain.entry({ folder, name }, ctx)).kind === "absent") return setTrouble("gone");
				const now = decoded(await readDisk(files, path, ctx));
				if (now === undefined || !sameText(now, buffer.disk)) return setTrouble("changed");
			}
			const { bom, crlf } = buffer.disk;
			const { url } = await files.plain.upload({ folder, name }, ctx);
			const response = await fetch(url, { method: "PUT", body: encoded(text.toString(), { bom, crlf }) });
			if (!response.ok) return setFailure(t("notSaved", String(response.status)));
			settled({ text: text.toString(), bom, crlf }, text);
		});
	};

	const discard = () => {
		if (files === undefined) return;
		void looking.run(async (ctx) => {
			const disk = decoded(await readDisk(files, path, ctx));
			if (disk === undefined) return setFailure(t("notText"));
			show(disk);
		});
	};

	const saveNow = useEffectEvent(() => save(false));
	const changed = useEffectEvent(() => {
		keep(key, buffer);
		setDirty(unsaved(buffer));
	});
	useLayoutEffect(() => {
		const element = parent.current;
		if (element === null) return;
		// CodeMirror's styles go into a shadow root's adopted sheets: the page's policy refuses its inline `<style>`.
		const shadow = element.shadowRoot ?? element.attachShadow({ mode: "open" });
		const sheet = new CSSStyleSheet();
		sheet.replaceSync(":host { display: block; } .holder { block-size: 100%; }");
		shadow.adoptedStyleSheets = [sheet];
		const holder = document.createElement("div");
		holder.className = "holder";
		shadow.append(holder);
		const editor = new EditorView({
			parent: holder,
			root: shadow,
			state: buffer.state,
			dispatchTransactions: (transactions, target) => {
				target.update(transactions);
				buffer.state = target.state;
				if (transactions.some((each) => each.docChanged)) changed();
			},
		});
		view.current = editor;
		const keys = (event: KeyboardEvent) => {
			if (event.key.toLowerCase() !== "s" || event.altKey || event.shiftKey || !(event.ctrlKey || event.metaKey))
				return;
			event.preventDefault();
			event.stopPropagation();
			saveNow();
		};
		element.addEventListener("keydown", keys);
		return () => {
			element.removeEventListener("keydown", keys);
			view.current = undefined;
			editor.destroy();
			holder.remove();
		};
	}, [buffer]);

	useLayoutEffect(() => {
		view.current?.dispatch({
			effects: [
				WRITING.reconfigure([EditorState.readOnly.of(!writable), EditorView.editable.of(true)]),
				LABEL.reconfigure(EditorView.contentAttributes.of({ "aria-label": t("editing", name) })),
			],
		});
	}, [writable, t, name]);

	/** The file's time looked at; another one than before: the file read again. */
	const modified = useRef<number>(undefined);
	const look = useEffectEvent(async () => {
		if (files === undefined || saving.pending || looking.pending) return;
		if (document.visibilityState !== "visible" || parent.current?.checkVisibility() !== true) return;
		const found = await looking.overlap(async (ctx) => {
			const { modified: at } = await files.plain.info({ path: path }, ctx);
			if (at === modified.current) return undefined;
			return { at, disk: decoded(await readDisk(files, path, ctx)) };
		});
		// A file out of reach is said at the save; a save meanwhile looks for itself.
		if (found.kind !== "done" || found.value === undefined || saving.pending) return;
		modified.current = found.value.at;
		const { disk } = found.value;
		if (disk !== undefined && sameText(disk, buffer.disk)) return;
		if (disk !== undefined && !unsaved(buffer)) show(disk);
		else setTrouble("changed");
	});
	useEffect(() => {
		if (files === undefined) return;
		void look();
		const timer = setInterval(() => void look(), LOOK_MS);
		return () => clearInterval(timer);
	}, [files]);

	const insert = useComposerOf(session);
	const addToChat = () => {
		const editor = view.current;
		if (editor === undefined || insert === undefined) return;
		const { from, to, empty } = editor.state.selection.main;
		const { doc } = editor.state;
		const mention = {
			kind: "mention",
			type: "pi.files.file",
			subject: { machine, path: path },
			label: name,
		} as MentionPart;
		insert.insert(chipAnd(mention, empty ? " " : t("lines", doc.lineAt(from).number, doc.lineAt(to).number)));
	};

	const status = saving.pending ? "saving" : dirty ? "unsaved" : "saved";
	return (
		<div className={styles.editor} data-file-editor={status} data-file-editor-path={path}>
			<div className={styles.bar}>
				<output className={styles.status} data-unsaved={dirty ? "" : undefined}>
					{files !== undefined && !writable ? t("readOnly") : t(status)}
				</output>
				<Button
					density="compact"
					hierarchy="tertiary"
					onClick={addToChat}
					onMouseDown={(event) => event.preventDefault()}
				>
					{t("insert")}
				</Button>
				<Button density="compact" hierarchy="tertiary" onClick={onView}>
					{t("view")}
				</Button>
				<Button
					density="compact"
					disabled={!dirty || !writable || saving.pending}
					hierarchy="secondary"
					onClick={() => save(false)}
					title="Ctrl+S"
				>
					{t("save")}
				</Button>
			</div>
			{trouble === undefined ? null : (
				<div className={styles.trouble} data-file-editor-trouble={trouble} role="alert">
					<span>{t(trouble)}</span>
					{trouble === "gone" ? null : (
						<Button density="compact" hierarchy="secondary" onClick={discard}>
							{t("reload")}
						</Button>
					)}
					<Button density="compact" disabled={!writable} hierarchy="secondary" onClick={() => save(true)}>
						{t(trouble === "gone" ? "save" : "overwrite")}
					</Button>
				</div>
			)}
			<ErrorLine text={failure ?? saving.error} />
			<div className={styles.text} ref={parent} />
		</div>
	);
}

/** Whether the reader may type, and the editor's name: reconfigured as they change. */
const WRITING = new Compartment();
const LABEL = new Compartment();

function extensionsOf(name: string): Extension {
	return [
		EditorState.lineSeparator.of("\n"),
		// A copy from Windows' programs ends its lines at `\r\n`.
		EditorView.clipboardInputFilter.of((text) => text.replaceAll("\r\n", "\n")),
		WRITING.of(EditorState.readOnly.of(true)),
		LABEL.of([]),
		lineNumbers(),
		highlightActiveLineGutter(),
		highlightActiveLine(),
		drawSelection(),
		history(),
		indentOnInput(),
		bracketMatching(),
		highlightSelectionMatches(),
		search({ top: true }),
		keymap.of([...searchKeymap, ...defaultKeymap, ...historyKeymap, indentWithTab]),
		grammarOf(name),
		syntaxHighlighting(COLOURS),
		THEME,
	];
}

const code = (name: string) => `var(--semantic-color-text-code-${name})`;

const COLOURS = HighlightStyle.define([
	{ tag: [tags.keyword, tags.modifier, tags.operatorKeyword, tags.tagName, tags.heading], color: code("keyword") },
	{ tag: [tags.string, tags.regexp, tags.special(tags.string), tags.monospace], color: code("string") },
	{ tag: [tags.number, tags.bool, tags.null, tags.atom, tags.constant(tags.name)], color: code("number") },
	{
		tag: [tags.function(tags.variableName), tags.function(tags.propertyName), tags.typeName, tags.className],
		color: code("function"),
	},
	{ tag: [tags.comment, tags.meta], color: code("comment") },
	{ tag: [tags.punctuation, tags.operator, tags.processingInstruction], color: code("punctuation") },
	{ tag: [tags.link, tags.url], color: "var(--semantic-color-text-link)" },
	{ tag: tags.strong, fontWeight: "bold" },
	{ tag: tags.emphasis, fontStyle: "italic" },
	{ tag: tags.inserted, color: "var(--semantic-color-text-positive)" },
	{ tag: tags.deleted, color: "var(--semantic-color-text-negative)" },
]);

const THEME: Extension = EditorView.theme({
	"&": { height: "100%", color: "var(--semantic-color-text-primary)", backgroundColor: "transparent" },
	"&.cm-focused": { outline: "none" },
	".cm-content, .cm-line, .cm-gutters": {
		fontFamily: "var(--semantic-typography-code-primary-font-family)",
		fontSize: "13px",
		lineHeight: "1.55",
	},
	".cm-content": { caretColor: "var(--semantic-color-text-primary)" },
	".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--semantic-color-text-primary)" },
	".cm-gutters": {
		backgroundColor: "var(--semantic-color-background-canvas)",
		color: "var(--semantic-color-text-secondary)",
		border: "none",
	},
	".cm-activeLine, .cm-activeLineGutter": {
		backgroundColor: "var(--semantic-color-background-fill-ghost-neutral-hover)",
	},
	"& > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, &.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground":
		{ backgroundColor: "var(--semantic-color-focus-halo)" },
	".cm-panels": {
		backgroundColor: "var(--semantic-color-background-surface)",
		color: "var(--semantic-color-text-primary)",
	},
	".cm-panels-top": { borderBottom: "1px solid var(--semantic-color-border-secondary)" },
	".cm-textfield, .cm-button": {
		backgroundImage: "none",
		backgroundColor: "var(--semantic-color-background-canvas)",
		color: "var(--semantic-color-text-primary)",
		border: "1px solid var(--semantic-color-border-secondary)",
	},
});
