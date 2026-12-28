// The viewer's drawn pieces (Herdr's issues mod: viewer.js's card, event, picker; pr.js's files and checks tabs): each
// takes what it shows and what a press does, the Viewer keeps the state.

import { githubTags } from "@earendil-works/elanor-markdown/core";
import { Markdown } from "@earendil-works/elanor-markdown/react";
import type { ReactNode } from "react";
import { Glyph, type GlyphName } from "./glyph.tsx";
import { Avatar, GITHUB_COLORS, LabelChip, Spinner } from "./kit.tsx";
import css from "./viewer.module.css";
import {
	ago,
	bot,
	type ChangedFile,
	type CheckRow,
	checkSummary,
	type Entry,
	type Label,
	linkify,
	ROLES,
	shown,
} from "./viewer-model.ts";

/** Where a press on a link goes: the viewer opens issues and PRs, the browser the rest. */
export type OnLink = (url: string) => void;

const DIFF_LINES = 400;
const REVIEW_BADGE: Record<string, string> = {
	approved: "Approved",
	changes_requested: "Changes requested",
	commented: "Reviewed",
	dismissed: "Review dismissed",
};

/** A small bordered badge (bot, Author, Owner, a file:line). */
export function Badge({ children }: { readonly children: ReactNode }) {
	return <span className={css.badge}>{children}</span>;
}

/** Markdown as GitHub writes it, #123 linked; a press on a link goes to `onLink`, not the page. */
export function Md({ text, repo, onLink }: { readonly text: string; readonly repo: string; readonly onLink: OnLink }) {
	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: catches the presses of the links inside.
		// biome-ignore lint/a11y/useKeyWithClickEvents: the links themselves take the keys.
		<div
			className={css.markdown}
			onClickCapture={(event) => {
				const link = (event.target as HTMLElement).closest("a");
				if (link === null || !link.href) return;
				event.preventDefault();
				event.stopPropagation();
				onLink(link.href);
			}}
		>
			<Markdown allowedTags={githubTags} breaks text={linkify(text, repo)} />
		</div>
	);
}

/** A comment card: the avatar, who and when on its header bar, roles on the right, then the markdown and reactions. */
export function Card({
	entry,
	author,
	repo,
	onLink,
}: {
	readonly entry: Entry;
	readonly author: string;
	readonly repo: string;
	readonly onLink: OnLink;
}) {
	const role = entry.role ? ROLES[entry.role] : undefined;
	return (
		<div className={css.card}>
			<div className={css.cardHead}>
				<Avatar login={entry.login} size={20} {...(entry.avatar ? { url: entry.avatar } : {})} />
				<strong>{shown(entry.login)}</strong>
				{bot(entry.login) ? <Badge>bot</Badge> : null}
				{entry.url ? (
					<button className={css.linkText} onClick={() => onLink(entry.url!)} type="button">
						{entry.first ? `opened ${ago(entry.at)}` : ago(entry.at)}
					</button>
				) : (
					<span className={css.muted}>{entry.first ? `opened ${ago(entry.at)}` : ago(entry.at)}</span>
				)}
				<span className={css.grow} />
				{!entry.first && entry.login === author ? <Badge>Author</Badge> : null}
				{!entry.first && role ? <Badge>{role}</Badge> : null}
				{entry.review ? <Badge>{REVIEW_BADGE[entry.review] ?? "Reviewed"}</Badge> : null}
				{entry.file ? <Badge>{entry.file}</Badge> : null}
			</div>
			<div className={css.cardBody}>
				{entry.body?.trim() ? (
					<Md onLink={onLink} repo={repo} text={entry.body} />
				) : (
					<em className={css.muted}>No description provided.</em>
				)}
			</div>
			{entry.reactions?.length ? (
				<div className={css.reactions}>
					{entry.reactions.map((r) => (
						<span className={css.reaction} key={r.emoji}>
							<span className={css.emoji}>{r.emoji}</span>
							{r.count}
						</span>
					))}
				</div>
			) : null}
		</div>
	);
}

const EVENT_GLYPH: Record<string, GlyphName> = {
	labels: "tag",
	assign: "user",
	renamed: "pencil",
	milestone: "milestone",
	mention: "link",
	commit: "commit",
};

/** An event on the timeline: a round icon on the line, then who did what, when. */
export function EventLine({ entry: e, repo, onLink }: { readonly entry: Entry; readonly repo: string; readonly onLink: OnLink }) {
	const [glyph, fill]: [GlyphName, string | null] =
		e.kind === "closed"
			? e.reason === "not_planned"
				? ["skipped", GITHUB_COLORS.skipped]
				: ["done", GITHUB_COLORS.done]
			: e.kind === "reopened"
				? ["issue", GITHUB_COLORS.open]
				: e.kind === "review"
					? e.review === "approved"
						? ["pass", GITHUB_COLORS.open]
						: e.review === "changes_requested"
							? ["fail", GITHUB_COLORS.fail]
							: ["chat", null]
					: [EVENT_GLYPH[e.kind] ?? "dots", null];
	const strong = (text: string, key?: string) => (
		<strong className={css.strong} key={key}>
			{text}
		</strong>
	);
	const parts: ReactNode[] = [];
	switch (e.kind) {
		case "labels": {
			const added = Array.isArray(e.added) ? e.added : [];
			const removed = e.removed ?? [];
			if (added.length) parts.push("added", ...added.map((l: Label) => <LabelChip key={`+${l.name}`} label={l} />));
			if (added.length && removed.length) parts.push("and");
			if (removed.length) parts.push("removed", ...removed.map((l: Label) => <LabelChip key={`-${l.name}`} label={l} />));
			parts.push(added.length + removed.length === 1 ? "label" : "labels");
			break;
		}
		case "assign":
			if (e.who === e.login) parts.push(e.added ? "self-assigned this" : "removed their assignment");
			else parts.push(e.added ? "assigned" : "unassigned", strong(shown(e.who ?? ""), "who"));
			break;
		case "closed":
			parts.push(`closed this as ${e.reason === "not_planned" ? "not planned" : "completed"}`);
			break;
		case "reopened":
			parts.push("reopened this");
			break;
		case "renamed":
			parts.push(
				"changed the title",
				<s key="from">{e.from ?? ""}</s>,
				strong(e.to ?? "", "to"),
			);
			break;
		case "milestone":
			parts.push(e.added ? "added this to the" : "removed this from the", strong(e.title ?? "", "m"), "milestone");
			break;
		case "mention":
			parts.push("mentioned this");
			break;
		case "review":
			parts.push(
				e.review === "approved" ? "approved these changes" : e.review === "changes_requested" ? "requested changes" : "reviewed",
			);
			break;
		case "commit":
			parts.push("added a commit that references this issue");
			break;
	}
	const color =
		e.state === "OPEN" || e.state === "open"
			? GITHUB_COLORS.open
			: e.merged || e.state === "closed"
				? GITHUB_COLORS.done
				: undefined;
	return (
		<div className={css.event}>
			<div className={css.eventLine}>
				<span
					className={css.eventIcon}
					style={fill ? { background: fill, borderColor: fill, color: "#fff" } : undefined}
				>
					<Glyph name={glyph} size={14} />
				</span>
				<div className={css.eventText}>
					<Avatar login={e.login} size={16} {...(e.avatar ? { url: e.avatar } : {})} />
					{strong(shown(e.login))}
					{parts.map((part, n) =>
						typeof part === "string" ? (
							// biome-ignore lint/suspicious/noArrayIndexKey: a fixed sentence.
							<span key={n}>{part}</span>
						) : (
							part
						),
					)}
					<span className={css.underline}>{ago(e.at)}</span>
				</div>
			</div>
			{e.kind === "mention" && e.url ? (
				<button className={css.mention} onClick={() => onLink(e.url!)} type="button">
					<Glyph color={color} name={e.pr ? "pull" : "issue"} size={16} />
					<span className={css.mentionTitle}>{e.title ?? ""}</span>
					<span className={css.muted}>{`${e.repo === repo ? "" : (e.repo ?? "")}#${e.number}`}</span>
				</button>
			) : null}
			{e.kind === "commit" && e.url && e.sha ? (
				<button className={css.sha} onClick={() => onLink(e.url!)} type="button">
					{e.sha.slice(0, 7)}
				</button>
			) : null}
		</div>
	);
}

/** One choice in a sidebar picker: a check, then what it is. */
export function PickRow({
	on,
	onClick,
	children,
}: {
	readonly on: boolean;
	readonly onClick: () => void;
	readonly children: ReactNode;
}) {
	return (
		<button className={css.pickRow} onClick={onClick} type="button">
			<span className={css.check}>{on ? "✓" : ""}</span>
			{children}
		</button>
	);
}

/** A sidebar section: its title (and Edit), then its body. */
export function Section({
	title,
	action,
	children,
}: {
	readonly title: string;
	readonly action?: { readonly label: string; readonly onClick: () => void } | undefined;
	readonly children: ReactNode;
}) {
	return (
		<section className={css.section}>
			<div className={css.sectionHead}>
				<span className={css.grow}>{title}</span>
				{action ? (
					<button className={css.action} onClick={action.onClick} type="button">
						{action.label}
					</button>
				) : null}
			</div>
			{children}
		</section>
	);
}

/** A quiet line: "No one", "Loading labels…". */
export function None({ children }: { readonly children: ReactNode }) {
	return <div className={css.none}>{children}</div>;
}

// ---- pull requests (pr.js) ----

/** The diff once loaded: by file, or why it couldn't be. */
export type Diff = { readonly files: Record<string, string> } | { readonly error: string };

function Patch({ text }: { readonly text: string }) {
	const lines = text.split("\n");
	const start = lines.findIndex((l) => l.startsWith("@@"));
	if (start < 0) return <None>{/Binary files/.test(text) ? "Binary file not shown" : "No content changes"}</None>;
	const shownLines = lines.slice(start, start + DIFF_LINES);
	const more = lines.length - start - shownLines.length;
	return (
		<div className={css.patch}>
			{shownLines.map((l, n) => (
				<div
					className={css.patchLine}
					data-kind={l.startsWith("+") ? "add" : l.startsWith("-") ? "del" : l.startsWith("@@") ? "hunk" : undefined}
					// biome-ignore lint/suspicious/noArrayIndexKey: a diff's lines, fixed.
					key={n}
				>
					{l || " "}
				</div>
			))}
			{more > 0 ? <None>{`${more} more lines · Open on GitHub to see all`}</None> : null}
		</div>
	);
}

/** Files changed: each file a row that opens to its diff (the whole diff loads once, on the first open). */
export function FilesTab({
	files,
	changed,
	diff,
	open,
	onToggle,
}: {
	readonly files: readonly ChangedFile[];
	readonly changed: number;
	readonly diff: Diff | null | undefined;
	readonly open: ReadonlySet<string>;
	readonly onToggle: (path: string) => void;
}) {
	if (!files.length) return <None>No files changed.</None>;
	return (
		<div className={css.files}>
			{files.map((f) => {
				const isOpen = open.has(f.path);
				return (
					<div className={css.file} key={f.path}>
						<button className={css.fileHead} onClick={() => onToggle(f.path)} type="button">
							<Glyph name={isOpen ? "down" : "right"} size={14} />
							<span className={css.filePath}>{f.path}</span>
							<span style={{ color: GITHUB_COLORS.open }}>{`+${f.additions}`}</span>
							<span style={{ color: GITHUB_COLORS.fail }}>{`−${f.deletions}`}</span>
						</button>
						{!isOpen ? null : !diff ? (
							<None>
								<Spinner size={12} /> Loading diff…
							</None>
						) : "error" in diff ? (
							<div className={css.errorLine}>{diff.error}</div>
						) : diff.files[f.path] ? (
							<Patch text={diff.files[f.path]!} />
						) : (
							<None>No diff for this file</None>
						)}
					</div>
				);
			})}
			{changed > files.length ? <None>{`Showing ${files.length} of ${changed} files · Open on GitHub to see all`}</None> : null}
		</div>
	);
}

const CHECK_COLOR = { pass: GITHUB_COLORS.open, fail: GITHUB_COLORS.fail, pending: GITHUB_COLORS.pending };

/** Checks: the summary, then each check run or status; one with a link opens it. */
export function ChecksTab({ list, onLink }: { readonly list: readonly CheckRow[]; readonly onLink: OnLink }) {
	if (!list.length)
		return (
			<div className={css.noChecks}>
				<Glyph name="pending" size={20} />
				<span>No checks reported yet</span>
			</div>
		);
	return (
		<div className={css.checks}>
			<div className={css.checksHead}>{checkSummary(list)}</div>
			{list.map((c, n) => (
				<button
					className={css.checkRow}
					disabled={!c.url}
					// biome-ignore lint/suspicious/noArrayIndexKey: checks may share names.
					key={n}
					onClick={() => c.url && onLink(c.url)}
					type="button"
				>
					<Glyph color={CHECK_COLOR[c.result]} name={c.result} size={16} />
					<span className={css.checkName}>
						<span className={css.ellipsis}>{c.name}</span>
						{c.workflow ? <span className={`${css.muted} ${css.ellipsis}`}>{c.workflow}</span> : null}
					</span>
					<span className={css.muted}>{c.raw.toLowerCase().replace(/_/g, " ")}</span>
				</button>
			))}
		</div>
	);
}
