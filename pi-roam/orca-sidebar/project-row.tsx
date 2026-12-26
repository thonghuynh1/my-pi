// A project's row: its colour tile, and while it is folded how many sessions and worktrees it holds and their most
// urgent status (sidebar.module.css hides both while it is open).

import { useMessages } from "@earendil-works/pi-roam/v1/web";
import type { RailRow } from "@earendil-works/pi-roam/v1/web/coding";
import { SessionMark } from "@earendil-works/pi-roam/v1/web/sessions";
import { messages } from "./messages.ts";
import { countText, useTally } from "./sessions.ts";
import styles from "./sidebar.module.css";
import { tileOf } from "./tile.ts";
import { useProjectWorktrees } from "./worktrees.tsx";

type RowProps = { readonly row: RailRow };

/** The project's tile. */
export function ProjectTile({ row }: RowProps) {
	const { letter, color } = tileOf(row.workspace, row.name);
	return (
		<span aria-hidden="true" className={styles.tile} data-orca-project={row.workspace} data-orca-tile={color}>
			{letter}
		</span>
	);
}

/** "2 sessions · 1 worktree", "2 worktrees", "3 sessions", or nothing for none. */
export function ProjectCount({ row }: RowProps) {
	const { t, locale } = useMessages(messages);
	const tally = useTally(row.workspace);
	const { snapshot } = useProjectWorktrees(row.workspace);
	const sessionCount = tally?.count ?? 0;
	const worktreeCount = snapshot.kind === "ready" ? snapshot.worktrees.length : 0;
	if (sessionCount === 0 && worktreeCount === 0) return null;
	if (sessionCount > 0 && worktreeCount > 0 && tally !== undefined) {
		return t("sessionsAndWorktrees", countText(tally, locale), worktreeCount.toLocaleString(locale));
	}
	if (sessionCount > 0 && tally !== undefined) {
		return t("sessions", countText(tally, locale), sessionCount === 1);
	}
	return t("worktrees", worktreeCount.toLocaleString(locale), worktreeCount === 1);
}

/** The most urgent status among the project's sessions, nothing while all are idle. */
export function ProjectMark({ row }: RowProps) {
	const tally = useTally(row.workspace);
	return tally === undefined || tally.status === "idle" ? null : (
		<SessionMark reason={tally.reason} status={tally.status} />
	);
}
