// The Archive at the rail's top: a fold listing the archived places and sessions below the root, the newest first. A
// click on one restores and opens it; its bin deletes it after a question. The coding app's own Archive, after the
// tree, is hidden by sidebar.module.css.

import { Button, IconButton } from "@earendil-works/elanor-react";
import type { ArchivedRow, Context, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { bool } from "@earendil-works/pi-roam/v1";
import {
	ArchiveIcon,
	ConfirmSheet,
	DeleteIcon,
	ErrorLine,
	KeyboardArrowDownIcon,
	plugin,
	useAction,
	useArchived,
	useLinks,
	useMessages,
	useNames,
	usePageSlot,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { TimeAgo } from "@earendil-works/pi-roam/v1/web/sessions";
import { useId, useState } from "react";
import { messages } from "./messages.ts";
import { orcaSidebarPlugin } from "./plugin.ts";
import { countText } from "./sessions.ts";
import styles from "./sidebar.module.css";

const SCREEN = { screen: orcaSidebarPlugin.id("rail") } as const;
const INFO = ["info"] as const;

/** Whether the Archive is open, kept per person on this device. */
export const ArchiveOpen = plugin("tp.orca-sidebar").pageSlot<boolean>("archive-open", {
	initial: false,
	stored: { version: 1, schema: bool() },
});

/** The Archive's line and, while open, its rows. */
export function ArchiveSection({ root }: { readonly root: WorkspaceId }) {
	const { t, locale } = useMessages(messages);
	const [open, setOpen] = usePageSlot(ArchiveOpen);
	const archived = useArchived(root, SCREEN);
	const list = useId();
	const count =
		archived.kind === "ready" ? countText({ count: archived.rows.length, more: archived.moreAfter }, locale) : null;
	return (
		<>
			<Button
				aria-controls={open ? list : undefined}
				aria-expanded={open}
				data-orca-archive=""
				hierarchy="tertiary"
				iconStart={<ArchiveIcon />}
				onClick={() => setOpen(!open)}
			>
				<span className={styles.grow}>{t("archive")}</span>
				<span className={styles.quiet}>{count}</span>
				<span aria-hidden="true" className={styles.chevron}>
					<KeyboardArrowDownIcon />
				</span>
			</Button>
			{open ? (
				<section aria-label={t("archived")} className={styles.archive} id={list}>
					{archived.kind === "failed" ? <ErrorLine text={archived.error} /> : null}
					{archived.kind === "unavailable" ? <p className={styles.note}>{t("archiveUnavailable")}</p> : null}
					{archived.kind === "ready" ? (
						<>
							{archived.rows.length === 0 ? <p className={styles.note}>{t("nothingArchived")}</p> : null}
							<ul>
								{archived.rows.map((row) => (
									<ArchivedItem key={row.workspace} root={root} row={row} />
								))}
							</ul>
							{archived.moreAfter ? <More more={archived.more} /> : null}
						</>
					) : null}
				</section>
			) : null}
		</>
	);
}

/** One archived row; plain text where the reader may not move things at its place. */
function ArchivedItem({ row, root }: { readonly row: ArchivedRow; readonly root: WorkspaceId }) {
	const { t } = useMessages(messages);
	const names = useNames();
	const links = useLinks();
	const place = useWorkspace(row.parent, INFO);
	const held = place.kind === "ready" ? place.held : undefined;
	const action = useAction(held);
	const [asking, setAsking] = useState(false);
	const info = held?.data.info;
	const move = held?.can.move;
	const text = (
		<>
			<span className={styles.cut}>{row.name}</span>
			{row.parent === root || info === undefined ? null : (
				<span className={`${styles.cut} ${styles.small}`}>
					{t("archivedIn", names.place(info.kind, info.name))}
				</span>
			)}
		</>
	);
	const time = <TimeAgo at={row.archivedAt} className={styles.quiet} />;
	if (move === undefined)
		return (
			<li className={styles.archived}>
				<span className={styles.archivedText}>{text}</span>
				{time}
			</li>
		);
	const restore = async (ctx: Context) => {
		await move.archiveWorkspace({ workspace: row.workspace, archived: false }, ctx);
		links.open({ kind: "workspace", workspace: row.workspace });
	};
	return (
		<li data-orca-archived={row.workspace}>
			<div className={styles.archived}>
				<button
					aria-description={t("restoreAndOpen")}
					className={styles.archivedText}
					disabled={action.pending}
					onClick={() => action.run(restore)}
					type="button"
				>
					{text}
				</button>
				{time}
				<IconButton
					aria-label={t("deleteOne", row.name)}
					className={styles.bin}
					density="compact"
					hierarchy="tertiary"
					onClick={() => setAsking(true)}
				>
					<DeleteIcon />
				</IconButton>
			</div>
			<ErrorLine text={action.error} />
			{asking ? (
				<ConfirmSheet
					act={t("deleteAct")}
					onClose={() => setAsking(false)}
					onConfirm={(ctx) => move.removeWorkspace({ workspace: row.workspace }, ctx)}
					text={t("deleteText")}
					title={t("deleteTitle", row.name)}
				/>
			) : null}
		</li>
	);
}

/** The list's next page. */
function More({ more }: { readonly more: (ctx: Context) => Promise<null> }) {
	const { t } = useMessages(messages);
	const action = useAction();
	return (
		<>
			<Button hierarchy="tertiary" onClick={() => action.run(more)} pending={action.pending}>
				{t("more")}
			</Button>
			<ErrorLine text={action.error} />
		</>
	);
}
