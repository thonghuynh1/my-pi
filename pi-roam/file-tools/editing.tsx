// The files being edited in place: Edit opens a file's own tab (the File pane) and draws the editor there instead of the
// file's viewers, until View, or a click on the file in the tree, shows them again. The File pane has no place for
// this, so the editor is drawn into its element, found by the file it says it shows.

import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { createPortal } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useState, useSyncExternalStore } from "react";
import { kept } from "./buffers.ts";
import styles from "./editor.module.css";
import { bufferKey, OpenFile } from "./editor.tsx";

/** A file of a session's machine, by its full path. */
export type Edited = { readonly session: SessionId; readonly machine: MachineId; readonly path: string };

let edited: ReadonlyMap<string, Edited> = new Map();
const readers = new Set<() => void>();

function change(next: Map<string, Edited>): void {
	edited = next;
	for (const read of readers) read();
}

/** Shows the editor in `file`'s tab. */
export function startEditing(file: Edited): void {
	change(new Map(edited).set(file.path, file));
}

/** Shows file `path` as Pi does again; its unsaved changes are kept for the next Edit. */
export function stopEditing(path: string): void {
	if (!edited.has(path)) return;
	const next = new Map(edited);
	next.delete(path);
	change(next);
}

/** The file clicked in the tree: shown as Pi does, unless that would hide unsaved changes. */
export function clicked(path: string): void {
	const file = edited.get(path);
	if (file !== undefined && kept(bufferKey(file)) === undefined) stopEditing(path);
}

const follow = (read: () => void) => {
	readers.add(read);
	return () => readers.delete(read);
};

type Place = { readonly element: HTMLElement; readonly host: HTMLElement; readonly file: Edited };

/** The attribute the File pane says its file by. */
const PANE = "data-files-pane-file";
const hosts = new WeakMap<Element, HTMLElement>();

/** The File panes on the page showing a file of `files`, each with the element its editor goes into. */
function placesOf(files: ReadonlyMap<string, Edited>): readonly Place[] {
	return [...document.querySelectorAll<HTMLElement>(`[${PANE}]`)].flatMap((element) => {
		const file = files.get(element.getAttribute(PANE) ?? "");
		if (file === undefined) {
			hosts.get(element)?.remove();
			return [];
		}
		let host = hosts.get(element);
		if (host === undefined) {
			host = document.createElement("div");
			host.className = styles.host ?? "";
			hosts.set(element, host);
		}
		if (host.parentElement !== element) element.append(host);
		return [{ element, host, file }];
	});
}

/** The page's editors, mounted for its life. */
export function EditorsHold() {
	const files = useSyncExternalStore(follow, () => edited);
	const [places, setPlaces] = useState<readonly Place[]>([]);
	useEffect(() => {
		const look = () =>
			setPlaces((before) => {
				const now = placesOf(files);
				const same =
					now.length === before.length &&
					now.every((each, at) => each.host === before[at]?.host && each.file === before[at]?.file);
				return same ? before : now;
			});
		look();
		if (files.size === 0) return;
		// A pane comes and goes with its tab, and takes another file in place.
		const observer = new MutationObserver(look);
		observer.observe(document.body, { subtree: true, childList: true, attributeFilter: [PANE] });
		return () => observer.disconnect();
	}, [files]);
	return places.map(({ host, file }) =>
		createPortal(<OpenFile {...file} key={bufferKey(file)} onView={() => stopEditing(file.path)} />, host, file.path),
	);
}
