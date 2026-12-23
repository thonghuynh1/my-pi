// Dragging a project or a session in the sidebar into a workspace, or out to the top. The coding app's rows are links
// a drag already carries (into a chat, as a mention), but take no drop: the page listens for both, and finds the rows by
// their `data-coding-*` attributes. Should an update rename one, the drop stops working and Move… stays.

import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import {
	ConfirmSheet,
	ErrorLine,
	LayersIcon,
	SheetFrame,
	useAction,
	useMessages,
	useNames,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import type { RailRow } from "@earendil-works/pi-roam/v1/web/coding";
import { type MoveRead, useMove, useMoveRead } from "@earendil-works/pi-roam/v1/web/kit";
import { useEffect, useMemo, useRef, useState } from "react";
import { messages } from "./messages.ts";
import styles from "./workspaces.module.css";

type Asked = { readonly workspace: WorkspaceId; readonly to: WorkspaceId };
/** The row being dragged; `parent` is where the tree shows it, `undefined` for a pinned one. */
type Dragged = { readonly id: string; readonly parent: string | undefined };
type Target = { readonly id: string; readonly element: HTMLElement };

/** A workspace row's icon, which tells its row apart from a project's. */
export function WorkspaceMark({ row }: { readonly row: RailRow }) {
	return (
		<span className={styles.mark} data-workspaces-group={row.workspace}>
			<LayersIcon />
		</span>
	);
}

/** Whether `item`'s own row, not one below it, is a workspace's. */
function isGroup(item: HTMLElement): boolean {
	const id = item.dataset.codingItem;
	return id !== undefined && item.querySelector(`[data-workspaces-group="${CSS.escape(id)}"]`) !== null;
}

/** The project or session row a drag starts at. */
function draggedOf(target: EventTarget | null): Dragged | undefined {
	const row = target instanceof Element ? target.closest<HTMLElement>("[data-coding-rail] [data-coding-row]") : null;
	const item = row?.closest<HTMLElement>("[data-coding-item], [data-coding-pinned-item]");
	const id = row?.dataset.codingRow;
	if (id === undefined || !item || isGroup(item)) return undefined;
	return { id, parent: item.closest<HTMLElement>("[data-coding-level]")?.dataset.codingLevel };
}

/** Where a drop at `target` puts `dragged`: the workspace around it, else the top; `undefined` where it is already. */
function targetOf(target: EventTarget | null, dragged: Dragged): Target | undefined {
	if (!(target instanceof Element)) return undefined;
	const tree = target.closest<HTMLElement>("[data-coding-places]");
	if (tree === null) return undefined;
	let item = target.closest<HTMLElement>("[data-coding-item]");
	while (item !== null && !isGroup(item))
		item = item.parentElement?.closest<HTMLElement>("[data-coding-item]") ?? null;
	const id = item?.dataset.codingItem ?? tree.dataset.codingPlaces;
	return id === undefined || id === dragged.parent ? undefined : { id, element: item ?? tree };
}

/** The page's drags, for its life. */
export function DragHold() {
	const { t } = useMessages(messages);
	const [asked, setAsked] = useState<Asked>();
	const out = JSON.stringify(t("dropOut"));
	useEffect(() => {
		let dragged: Dragged | undefined;
		let over: HTMLElement | undefined;
		let tree: HTMLElement | null = null;
		const light = (element: HTMLElement | undefined) => {
			if (over === element) return;
			over?.removeAttribute("data-workspaces-over");
			element?.setAttribute("data-workspaces-over", "");
			over = element;
		};
		const end = () => {
			light(undefined);
			tree?.removeAttribute("data-workspaces-out");
			tree = null;
			dragged = undefined;
		};
		const start = (event: DragEvent) => {
			end();
			const row = draggedOf(event.target);
			if (row === undefined || event.dataTransfer === null) return;
			dragged = row;
			// The row allows a copy alone, into a chat.
			event.dataTransfer.effectAllowed = "copyMove";
			// Later: a page changed while its drag starts can end the drag.
			setTimeout(() => {
				if (dragged !== row) return;
				tree = document.querySelector<HTMLElement>("[data-coding-rail] [data-coding-places]");
				if (tree === null || row.parent === undefined || row.parent === tree.dataset.codingPlaces) return;
				tree.style.setProperty("--workspaces-out", out);
				tree.setAttribute("data-workspaces-out", "");
			});
		};
		const move = (event: DragEvent) => {
			if (dragged === undefined) return;
			const target = targetOf(event.target, dragged);
			light(target?.element);
			if (target === undefined || event.dataTransfer === null) return;
			event.preventDefault();
			event.dataTransfer.dropEffect = "move";
		};
		const drop = (event: DragEvent) => {
			const target = dragged === undefined ? undefined : targetOf(event.target, dragged);
			if (dragged !== undefined && target !== undefined) {
				event.preventDefault();
				// Both are ids the coding app wrote.
				setAsked({ workspace: dragged.id as WorkspaceId, to: target.id as WorkspaceId });
			}
			end();
		};
		document.addEventListener("dragstart", start);
		document.addEventListener("dragover", move);
		document.addEventListener("drop", drop);
		document.addEventListener("dragend", end);
		return () => {
			end();
			document.removeEventListener("dragstart", start);
			document.removeEventListener("dragover", move);
			document.removeEventListener("drop", drop);
			document.removeEventListener("dragend", end);
		};
	}, [out]);
	return asked === undefined ? null : (
		<Dropped asked={asked} key={`${asked.workspace} ${asked.to}`} onDone={() => setAsked(undefined)} />
	);
}

const INFO = ["info"] as const;

/** A drop: moved once both ends are read. */
function Dropped({ asked, onDone }: { readonly asked: Asked; readonly onDone: () => void }) {
	const { t } = useMessages(messages);
	const names = useNames();
	const moving = useWorkspace(asked.workspace, INFO);
	const into = useWorkspace(asked.to, INFO);
	// Where it was at the drop: the move itself changes it.
	const [from, setFrom] = useState<{ parent: WorkspaceId; kind: string; name: string }>();
	const info = moving.kind === "ready" ? moving.held.data.info : undefined;
	if (from === undefined && info !== undefined && info.parent !== null)
		setFrom({ parent: info.parent, kind: info.kind, name: info.name });
	for (const hold of [moving, into])
		if (from === undefined && (hold.kind === "failed" || hold.kind === "unavailable"))
			return <Refused onClose={onDone} text={hold.kind === "failed" ? hold.error : (hold.why ?? t("notMoved"))} />;
	if (from === undefined || into.kind !== "ready") return null;
	const target = into.held.data.info;
	return <Moving {...from} asked={asked} into={names.place(target.kind, target.name)} onDone={onDone} />;
}

/** The move: at once where it takes nothing away, else after a question. */
function Moving({
	asked,
	parent,
	kind,
	name,
	into,
	onDone,
}: {
	readonly asked: Asked;
	readonly parent: WorkspaceId;
	readonly kind: string;
	readonly name: string;
	readonly into: string;
	readonly onDone: () => void;
}) {
	const { t } = useMessages(messages);
	const { workspace, to } = asked;
	const moved = useMemo(
		() => ({ moving: "workspace", parent, workspace, kind }) as Parameters<typeof useMove>[0],
		[parent, workspace, kind],
	);
	const mover = useMove(moved);
	const read = useMoveRead(moved, to);
	const { run, error } = useAction(mover.owner);
	const begun = useRef(false);
	const same = parent === to;
	const go = read.kind === "ready" && read.takesNothing && !same ? read : undefined;
	useEffect(() => {
		if (same) onDone();
	}, [same, onDone]);
	useEffect(() => {
		if (go === undefined || begun.current) return;
		begun.current = true;
		void run(async (ctx) => {
			await mover.move(to, ctx);
			for (const offer of go.offers) if (offer.byDefault) await offer.run(ctx);
		}).then((result) => {
			if (result.kind !== "done") return;
			unfold(to);
			onDone();
		});
	}, [go, mover, run, to, onDone]);
	// The report read before the move; the move itself changes it.
	const [question, setQuestion] = useState<Extract<MoveRead, { readonly kind: "ready" }>>();
	if (question === undefined && read.kind === "ready" && !read.takesNothing && !same) setQuestion(read);
	if (error !== undefined && question === undefined) return <Refused onClose={onDone} text={error} />;
	if (question !== undefined)
		return (
			<ConfirmSheet
				act={t("moveAct")}
				danger={false}
				data={{ "data-workspaces-confirm": "" }}
				onClose={onDone}
				onConfirm={async (ctx) => {
					await mover.move(to, ctx);
					for (const offer of question.offers) if (offer.byDefault) await offer.run(ctx);
					unfold(to);
				}}
				text={<Taken read={question} />}
				title={t("moveTitle", name, into)}
			/>
		);
	if (read.kind === "failed") return <Refused onClose={onDone} text={read.error} />;
	if (read.kind === "unavailable") return <Refused onClose={onDone} text={read.why ?? t("notMoved")} />;
	return null;
}

/** What it would lose. */
function Taken({ read: { report } }: { readonly read: Extract<MoveRead, { readonly kind: "ready" }> }) {
	const { t } = useMessages(messages);
	const things = report.things.map((thing) => thing.name);
	const people = report.parties.map((party) => party.name);
	const uses = report.groupUses.roles + report.groupUses.invites;
	return (
		<>
			{things.length + report.unseenThings > 0 ? (
				<p>{t("losesThings", things.join(", "), report.unseenThings)}</p>
			) : null}
			{people.length + report.unseenParties > 0 ? (
				<p>{t("losesPeople", people.join(", "), report.unseenParties)}</p>
			) : null}
			{uses > 0 ? <p>{t("losesGroups", uses)}</p> : null}
			{report.choices.length > 0 ? <p>{t("losesChoices")}</p> : null}
		</>
	);
}

function Refused({ text, onClose }: { readonly text: string; readonly onClose: () => void }) {
	const { t } = useMessages(messages);
	return (
		<SheetFrame onClose={onClose} title={t("notMoved")}>
			<ErrorLine text={text} />
		</SheetFrame>
	);
}

/** Opens the workspace moved into, so what was dropped stays in sight. */
function unfold(workspace: WorkspaceId): void {
	document.querySelector<HTMLElement>(`[data-coding-fold="${CSS.escape(workspace)}"][aria-expanded="false"]`)?.click();
}
