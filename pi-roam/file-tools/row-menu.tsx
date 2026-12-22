// The menu a right-click on a row of the Files tree opens: edit it, insert it into the session's chat, copy its path, copy its
// path from the session's folder. The tree offers no place for a menu, but each of its rows says what it is to a drag:
// the menu asks the row as a drag's start does, on a drag that never begins.

import { sessionOf, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { MentionPart } from "@earendil-works/pi-roam/v1/mentions";
import { ErrorLine, Menu, useAction, useMessages, usePopup } from "@earendil-works/pi-roam/v1/web";
import { FilePane } from "@earendil-works/pi-roam/v1/web/files";
import { droppedMentions } from "@earendil-works/pi-roam/v1/web/mentions";
import { useConversationLocation } from "@earendil-works/pi-roam/v1/web/sessions";
import { useEffect, useMemo, useState } from "react";
import { chipAnd, useComposerOf } from "./composers.ts";
import { clicked, type Edited, startEditing } from "./editing.tsx";
import { messages } from "./messages.ts";
import { relativePath } from "./relative-path.ts";

type Asked = {
	readonly session: WorkspaceId;
	readonly mention: MentionPart;
	readonly path: string;
	readonly x: number;
	readonly y: number;
};

/** What the tree's row at `target` is; `undefined` for anything else (a folder still loading, a phone's rows). */
function askRow(target: EventTarget | null): Omit<Asked, "x" | "y"> | undefined {
	const row = target instanceof Element ? target.closest("[data-files-entry][draggable='true']") : null;
	if (row === null) return undefined;
	const data = new DataTransfer();
	row.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: data }));
	const dragged = droppedMentions(data);
	const [mention] = dragged?.mentions ?? [];
	const path = data.getData("text/plain");
	return dragged === undefined || mention === undefined || path === ""
		? undefined
		: { session: dragged.from, mention, path };
}

/** The page's one menu, mounted for its life. */
export function RowMenuHold() {
	const popup = usePopup();
	const { onOpenChange } = popup;
	const [asked, setAsked] = useState<Asked>();
	useEffect(() => {
		const open = (event: MouseEvent) => {
			// With Shift the browser's own menu, as elsewhere on the web.
			if (event.defaultPrevented || event.shiftKey) return;
			const row = askRow(event.target);
			if (row === undefined) return;
			event.preventDefault();
			// The menu's key comes from the focused row, at no point of the page.
			const box = (event.target as Element).getBoundingClientRect();
			const keyed = event.clientX === 0 && event.clientY === 0;
			setAsked({ ...row, x: keyed ? box.left + 24 : event.clientX, y: keyed ? box.bottom : event.clientY });
			onOpenChange(true);
		};
		// A click on a row opens its file as Pi does.
		const click = (event: MouseEvent) => {
			const row = askRow(event.target);
			if (row !== undefined) clicked(row.path);
		};
		document.addEventListener("contextmenu", open);
		document.addEventListener("click", click);
		return () => {
			document.removeEventListener("contextmenu", open);
			document.removeEventListener("click", click);
		};
	}, [onOpenChange]);
	const anchor = useMemo(
		() => ({ getBoundingClientRect: () => new DOMRect(asked?.x ?? 0, asked?.y ?? 0, 0, 0) }),
		[asked],
	);
	return (
		<Menu.Root popup={popup}>
			<Menu.Portal>
				<Menu.Positioner align="start" anchor={anchor} side="bottom" sideOffset={2}>
					<Menu.Popup data-file-tools-menu="">
						{asked === undefined ? null : (
							<Items
								asked={asked}
								close={() => onOpenChange(false)}
								key={`${asked.path}:${asked.x}:${asked.y}`}
							/>
						)}
					</Menu.Popup>
				</Menu.Positioner>
			</Menu.Portal>
		</Menu.Root>
	);
}

function Items({ asked, close }: { readonly asked: Asked; readonly close: () => void }) {
	const { t } = useMessages(messages);
	const where = useConversationLocation(sessionOf(asked.session), undefined);
	const folder = where.kind === "ready" ? where.chosen?.folder : undefined;
	const relative = folder === undefined ? undefined : relativePath(folder, asked.path);
	const composer = useComposerOf(asked.session);
	// A folder's label ends at a slash.
	const { subject, label } = asked.mention;
	const spot = label.endsWith("/") ? undefined : (subject as Pick<Edited, "machine" | "path">);
	const copying = useAction();
	const copy = (text: string) =>
		void copying.run(async () => {
			await navigator.clipboard.writeText(text);
			close();
		});
	return (
		<>
			{spot === undefined ? null : (
				<Menu.Item
					data-file-tools="edit"
					disabled={composer?.side === undefined}
					onClick={() => {
						startEditing({ session: sessionOf(asked.session), ...spot });
						// Kept, not pending: the next file clicked doesn't take its tab.
						composer?.side?.open(FilePane, spot);
					}}
				>
					{t("editor")}
				</Menu.Item>
			)}
			<Menu.Item
				data-file-tools="insert"
				disabled={composer === undefined}
				onClick={() => composer?.insert(chipAnd(asked.mention))}
			>
				{composer === undefined ? t("noChat") : t("insert")}
			</Menu.Item>
			<Menu.Item closeOnClick={false} data-file-tools="copy" onClick={() => copy(asked.path)}>
				{t("copyPath")}
			</Menu.Item>
			{relative === undefined ? null : (
				<Menu.Item closeOnClick={false} data-file-tools="copy-relative" onClick={() => copy(relative)}>
					{t("copyRelativePath")}
				</Menu.Item>
			)}
			<ErrorLine text={copying.error === undefined ? undefined : t("copyFailed")} />
		</>
	);
}
