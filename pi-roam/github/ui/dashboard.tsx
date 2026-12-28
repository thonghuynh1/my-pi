// The Dashboard tab (Herdr's issues mod, dashboard.js): your review radar, your open PRs and review requests for you or
// your teams across every repo, with the feedback you haven't seen, CI, Dismiss, Remove/Restore and Open on GitHub. The
// server reads it every five minutes; Refresh asks now.

import { useState } from "react";
import {
	dashboardHidden,
	dismissPR,
	feedbackSummary,
	feedbackTooltip,
	prCIStatus,
	prKey,
	type RadarPR,
	togglePR,
	unseenFeedback,
} from "../core/attention.ts";
import { updatedAgo } from "../core/gh.ts";
import { Glyph, type GlyphName } from "./glyph.tsx";
import styles from "./github.module.css";
import { useGitHub } from "./host.tsx";
import { Avatar, Btn, Empty, ErrorText, GITHUB_COLORS, IdBadge, Pill, Segment, Spinner } from "./kit.tsx";
import { ReviewBadge, ReviewMenu, type ReviewPR } from "./reviews.tsx";

const CI_GLYPH: Record<string, GlyphName> = {
	passed: "pass",
	failed: "fail",
	building: "pending",
	none: "pending",
	unknown: "pending",
};
const CI_COLOR = { pass: GITHUB_COLORS.open, fail: GITHUB_COLORS.fail, pending: GITHUB_COLORS.pending, muted: undefined };

export function Dashboard() {
	const host = useGitHub();
	const { radar, attention } = host;
	const [showHidden, setShowHidden] = useState(false);
	// The PRs ticked for Review selected, by key.
	const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
	const active = radar.rows.filter((pr) => !dashboardHidden(pr, attention));
	const visible = showHidden ? radar.rows : active;
	const checked = radar.at ? new Date(radar.at).toLocaleTimeString() : "";
	return (
		<div className={styles.card}>
			<div className={styles.cardHead}>
				<div className={styles.grow}>
					<div className={styles.cardTitle}>Your review radar</div>
					<div className={styles.muted}>
						{radar.loading && radar.rows.length === 0
							? "Finding your PRs and review requests…"
							: `${active.length} PR${active.length === 1 ? "" : "s"} · your PRs and requests for you or your teams`}
					</div>
				</div>
				{picked.size > 0 ? (
					<>
						<ReviewMenu
							label={`Review ${picked.size} selected`}
							prs={visible.filter((pr) => picked.has(prKey(pr))).map(reviewPR)}
						/>
						<Btn onClick={() => setPicked(new Set())}>Clear</Btn>
					</>
				) : null}
				<Segment on={showHidden} onClick={() => setShowHidden(!showHidden)}>
					{showHidden ? "Hide hidden" : "Show hidden"}
				</Segment>
				<Btn label="Refresh" onClick={() => void host.refreshRadar(true).catch(() => {})} square>
					{radar.loading ? <Spinner /> : <Glyph name="refresh" />}
				</Btn>
			</div>
			<div className={styles.cardSub}>
				<span className={styles.grow}>
					{radar.viewer ? `Signed in as @${radar.viewer}` : "Your PRs & GitHub review assignments"}
				</span>
				{checked ? <span>{radar.loading && radar.rows.length ? `Checked ${checked} · refreshing…` : `Checked ${checked}`}</span> : null}
			</div>
			<ErrorText>{radar.error}</ErrorText>
			{radar.warning ? <div className={styles.warning}>{radar.warning}</div> : null}
			<div className={styles.tableHead}>
				<span className={styles.pick}>
					<input
						aria-label="Select all"
						checked={visible.length > 0 && visible.every((pr) => picked.has(prKey(pr)))}
						onChange={(event) =>
							setPicked(event.target.checked ? new Set(visible.map(prKey)) : new Set())
						}
						type="checkbox"
					/>
				</span>
				<span className={styles.colId}>ID</span>
				<span className={styles.grow}>TITLE / CONTEXT</span>
				<span className={styles.colCi}>CI</span>
				<span className={styles.colStatus}>STATUS</span>
				<span className={styles.colUpdated}>UPDATED</span>
				<span className={styles.colActionsWide} />
			</div>
			<div className={styles.rows}>
				{visible.map((pr) => (
					<RadarRow
						key={prKey(pr)}
						onPick={(on) =>
							setPicked((now) => {
								const next = new Set(now);
								if (on) next.add(prKey(pr));
								else next.delete(prKey(pr));
								return next;
							})
						}
						picked={picked.has(prKey(pr))}
						pr={pr}
					/>
				))}
				{visible.length === 0 ? (
					<Empty>
						{radar.loading
							? "Loading…"
							: radar.error
								? "Nothing to show yet"
								: "A clear radar — no matching open PRs or review requests"}
					</Empty>
				) : null}
			</div>
		</div>
	);
}

/** What a review's message reads of a radar PR. */
function reviewPR(pr: RadarPR): ReviewPR {
	return {
		repo: pr.repository.nameWithOwner,
		number: pr.number,
		title: pr.title,
		url: pr.url,
		...(pr.author?.login ? { author: pr.author.login } : {}),
	};
}

function RadarRow({
	pr,
	picked,
	onPick,
}: {
	readonly pr: RadarPR;
	readonly picked: boolean;
	readonly onPick: (on: boolean) => void;
}) {
	const host = useGitHub();
	const { attention, radar } = host;
	const login = pr.author?.login || "unknown";
	const repo = pr.repository.nameWithOwner;
	const feedback = unseenFeedback(pr, radar.viewer, attention.seen, attention.pending);
	const summary = feedbackSummary(feedback);
	const ci = prCIStatus(pr);
	const hidden = dashboardHidden(pr, attention);
	const removed = Boolean(attention.unfollowed?.[prKey(pr)]);
	const status = pr.isDraft
		? { label: "Draft", color: GITHUB_COLORS.skipped, glyph: "draft" as const }
		: { label: "Open", color: GITHUB_COLORS.open, glyph: "pull" as const };
	return (
		// biome-ignore lint/a11y/useSemanticElements: a row with buttons inside it.
		<div
			className={styles.row}
			onClick={() => host.openItem({ repo, number: pr.number, pr: true })}
			onKeyDown={(event) => {
				if (event.key === "Enter") host.openItem({ repo, number: pr.number, pr: true });
			}}
			role="button"
			tabIndex={0}
		>
			{/* biome-ignore lint/a11y/noStaticElementInteractions: keeps the row's click off the box. */}
			<span className={styles.pick} onClick={(event) => event.stopPropagation()} onKeyDown={() => {}}>
				<input aria-label={`Select #${pr.number}`} checked={picked} onChange={(event) => onPick(event.target.checked)} type="checkbox" />
			</span>
			<span className={styles.colId}>
				<IdBadge glyph="pull" number={pr.number} />
			</span>
			<div className={styles.titleCell}>
				<div className={styles.title}>{pr.title}</div>
				<div className={styles.context}>
					<Avatar login={login} />
					<span>{login.replace(/^app\//, "")}</span>
					<span>{repo}</span>
					<ReviewBadge number={pr.number} repo={repo} />
					{(pr.assignments ?? []).map((label) => (
						<span className={styles.assignment} data-team={label.startsWith("Team") ? "" : undefined} key={label}>
							{label}
						</span>
					))}
				</div>
				{feedback ? (
					<div className={styles.feedback} title={feedbackTooltip(feedback)}>
						<Glyph color={GITHUB_COLORS.orange} name="bell" size={14} />
						<strong>{summary.label}</strong>
						<span>{summary.people}</span>
						{summary.comments ? <span>{summary.comments}</span> : null}
					</div>
				) : null}
			</div>
			<span className={styles.colCi} title={`${ci.label} · latest commit`}>
				<Glyph color={CI_COLOR[ci.tone]} name={CI_GLYPH[ci.state] ?? "pending"} />
			</span>
			<span className={styles.colStatus}>
				<Pill status={status} />
			</span>
			<span className={`${styles.colUpdated} ${styles.muted}`}>{updatedAgo(pr.updatedAt)}</span>
			<span className={styles.colActionsWide}>
				<ReviewMenu prs={[reviewPR(pr)]} />
				{hidden ? (
					<span className={styles.hiddenTag}>{removed ? "Removed" : "Dismissed"}</span>
				) : (
					<Btn onClick={() => void host.setAttention(dismissPR(pr, attention))}>Dismiss</Btn>
				)}
				<Btn onClick={() => void host.setAttention(togglePR(pr, attention))}>{hidden ? "Restore" : "Remove"}</Btn>
				<Btn label="Open on GitHub" onClick={() => host.openUrl(pr.url)} square>
					<Glyph name="external" size={14} />
				</Btn>
			</span>
		</div>
	);
}
