// A project's row: its colour tile, and while it is folded how many sessions it holds and their most urgent status
// (sidebar.module.css hides both while it is open).

import { useMessages } from "@earendil-works/pi-roam/v1/web";
import type { RailRow } from "@earendil-works/pi-roam/v1/web/coding";
import { SessionMark } from "@earendil-works/pi-roam/v1/web/sessions";
import { messages } from "./messages.ts";
import { countText, useTally } from "./sessions.ts";
import styles from "./sidebar.module.css";
import { tileOf } from "./tile.ts";

type RowProps = { readonly row: RailRow };

/** The project's tile. */
export function ProjectTile({ row }: RowProps) {
	const { letter, color } = tileOf(row.workspace, row.name);
	return (
		<span aria-hidden="true" className={styles.tile} data-orca-tile={color}>
			{letter}
		</span>
	);
}

/** "3 sessions", nothing for none. */
export function ProjectCount({ row }: RowProps) {
	const { t, locale } = useMessages(messages);
	const tally = useTally(row.workspace);
	return tally === undefined || tally.count === 0 ? null : t("sessions", countText(tally, locale), tally.count === 1);
}

/** The most urgent status among the project's sessions, nothing while all are idle. */
export function ProjectMark({ row }: RowProps) {
	const tally = useTally(row.workspace);
	return tally === undefined || tally.status === "idle" ? null : (
		<SessionMark reason={tally.reason} status={tally.status} />
	);
}
