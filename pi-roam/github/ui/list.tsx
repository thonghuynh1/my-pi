// The Issues and PRs tabs (Herdr's issues mod, main.js and cache.js): a repo's list for a GitHub search query (Open,
// Assigned to me, Filters, search), 25 to a page, with assignees and status editable, the row's copy menu and Start.
// Lists are cached on disk per repo, tab and query: the cache paints at once, GitHub is asked only when it may have
// changed (a free conditional request), every minute while open; Refresh and the person's own edits always fetch.

import { useCallback, useEffect, useRef, useState } from "react";
import { ghMessage, updatedAgo } from "../core/gh.ts";
import { Glyph } from "./glyph.tsx";
import styles from "./github.module.css";
import { type GitHubHost, useGitHub } from "./host.tsx";
import { Avatar, Btn, copy, Empty, ErrorText, IdBadge, LabelChip, Segment, Spinner, statusOf } from "./kit.tsx";
import {
	age,
	defaultQuery,
	FRESH,
	fieldsFor,
	filterChoices,
	LIMIT,
	type ListEntry,
	type ListItem,
	MAX_AGE,
	PAGE,
	repoChanged,
	SYNC,
} from "./list-data.ts";
import own from "./list.module.css";
import { ActionMenu, type MenuItem } from "./menu.tsx";
import { ReviewBadge, ReviewMenu } from "./reviews.tsx";

/** Lists already read in this page, by `repo|tab|query`: switching tabs back paints without asking the server. */
const HELD = new Map<string, ListEntry>();

export function ListTab({ repo, pr }: { readonly repo: string; readonly pr: boolean }) {
	const host = useGitHub();
	// The host's calls through a ref: loads started by timers and effects always use the current ones.
	const hostRef = useRef(host);
	hostRef.current = host;
	const tab = pr ? "prs" : "issues";
	const base = defaultQuery(pr);
	const mine = `${base} assignee:@me`;

	// The query: remembered per tab (null until read), and the search box's text.
	const [query, setQuery] = useState<string | null>(null);
	const [text, setText] = useState("");
	const [entry, setEntry] = useState<ListEntry | null>(null);
	const [loading, setLoading] = useState(false);
	const [loadError, setLoadError] = useState("");
	const [editError, setEditError] = useState("");
	const [page, setPage] = useState(0);
	const keyRef = useRef("");
	const inflight = useRef<{ key: string; at: number } | null>(null);

	useEffect(() => {
		let live = true;
		void hostRef.current
			.memoryGet<string>(`query.${tab}`)
			.catch(() => null)
			.then((saved) => {
				if (!live) return;
				const q = saved?.trim() || base;
				setQuery(q);
				setText(q);
			});
		return () => {
			live = false;
		};
	}, [tab, base]);

	/** The list for `q`: the cache at once, then GitHub only when it may have changed; `force` always fetches. */
	const load = useCallback(
		async (q: string, force: boolean) => {
			const key = `${repo}|${tab}|${q}`;
			const held = HELD.get(key);
			if (!force && age(held) < FRESH) return;
			// A load older than 45 s never blocks a new one.
			if (!force && inflight.current?.key === key && Date.now() - inflight.current.at < 45_000) return;
			const mark = { key, at: Date.now() };
			inflight.current = mark;
			const current = () => keyRef.current === key;
			const h = hostRef.current;
			const store = (next: ListEntry) => {
				HELD.set(key, next);
				if (current()) setEntry(next);
				void h.cacheSet(`list:${key}`, next).catch(() => {});
			};
			setLoading(true);
			setLoadError("");
			try {
				const cached = held ?? (await h.cacheGet<ListEntry>(`list:${key}`).catch(() => null));
				if (cached && !held) {
					HELD.set(key, cached);
					if (current()) setEntry(cached);
				}
				if (!force && age(cached) < FRESH) return;
				const probe = await repoChanged(h.gh, repo, !force && age(cached) < MAX_AGE ? (cached?.etag ?? null) : null);
				if (!probe.changed && cached) {
					store({ ...cached, at: Date.now() });
					return;
				}
				const items = await h.ghJson<ListItem[]>([
					pr ? "pr" : "issue",
					"list",
					"-R",
					repo,
					"--state",
					"all",
					"--search",
					q,
					"--limit",
					String(LIMIT),
					"--json",
					fieldsFor(pr),
				]);
				const rows = [...(items ?? [])];
				if (!/\bsort:/.test(q)) rows.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
				store({ at: Date.now(), etag: probe.etag, items: rows });
			} catch (error) {
				if (current()) setLoadError((error as Error).message);
			} finally {
				if (inflight.current === mark) inflight.current = null;
				if (current()) setLoading(inflight.current !== null && inflight.current.key === key);
			}
		},
		[repo, tab, pr],
	);

	// A new query: what is held for it at once, then a load; again every minute while open.
	useEffect(() => {
		if (query === null) return;
		const key = `${repo}|${tab}|${query}`;
		keyRef.current = key;
		setEntry(HELD.get(key) ?? null);
		setLoading(false);
		setLoadError("");
		void load(query, false);
		const timer = window.setInterval(() => void load(query, false), SYNC);
		return () => window.clearInterval(timer);
	}, [repo, tab, query, load]);

	const apply = useCallback(
		(q: string) => {
			const next = q.trim() || base;
			setQuery(next);
			setText(next);
			setPage(0);
			void hostRef.current.memorySet(`query.${tab}`, next).catch(() => {});
		},
		[base, tab],
	);

	/** An edit through gh (assign, close, reopen), then the list again from GitHub. */
	const edit = useCallback(
		async (args: readonly string[]) => {
			setEditError("");
			try {
				const r = await hostRef.current.gh(args);
				if (r.code !== 0) setEditError(ghMessage(r));
			} catch (error) {
				setEditError((error as Error).message);
			}
			if (query !== null) await load(query, true);
		},
		[query, load],
	);

	const items = entry?.items ?? [];
	const pages = Math.max(1, Math.ceil(items.length / PAGE));
	const at = Math.min(page, pages - 1);
	const shown = items.slice(at * PAGE, (at + 1) * PAGE);
	const q = query ?? base;

	return (
		<div className={styles.card}>
			<div className={styles.cardHead}>
				<Segment on={q === base} onClick={() => apply(base)}>
					Open
				</Segment>
				<Segment on={q === mine} onClick={() => apply(mine)}>
					Assigned to me
				</Segment>
			</div>
			<div className={styles.toolbar}>
				<ActionMenu
					className={styles.btn}
					items={filterChoices(q, pr).map((choice) => ({
						label: choice.label,
						check: choice.check,
						...(choice.hint === undefined ? {} : { hint: choice.hint }),
						onClick: () => apply(choice.query),
					}))}
					label="Filters"
					title="Filters"
					trigger={
						<>
							<Glyph name="filter" />
							<span>Filters</span>
						</>
					}
				/>
				<form
					className={styles.search}
					onSubmit={(event) => {
						event.preventDefault();
						apply(text);
					}}
				>
					<Glyph name="search" />
					<input
						aria-label="Search"
						onChange={(event) => setText(event.target.value)}
						placeholder="Search"
						value={text}
					/>
					{q === base ? null : (
						<button aria-label="Clear search" className={own.clear} onClick={() => apply(base)} title="Clear" type="button">
							<Glyph name="close" />
						</button>
					)}
				</form>
				<Btn
					label={pr ? "New pull request on GitHub" : "New issue on GitHub"}
					onClick={() => host.openUrl(`https://github.com/${repo}/${pr ? "compare" : "issues/new"}`)}
					square
				>
					<Glyph name="plus" />
				</Btn>
				<Btn label="Refresh" onClick={() => void load(q, true)} square>
					{loading ? <Spinner /> : <Glyph name="refresh" />}
				</Btn>
			</div>
			<ErrorText>{editError || loadError}</ErrorText>
			<div className={styles.tableHead}>
				<span className={styles.colId}>ID</span>
				<span className={styles.grow}>TITLE / CONTEXT</span>
				<span className={styles.colAssignees}>ASSIGNEES</span>
				<span className={styles.colStatus}>STATUS</span>
				<span className={styles.colUpdated}>UPDATED</span>
				<span className={styles.colActions} />
			</div>
			{/* Keyed by page: a new page starts at the top. */}
			<div className={styles.rows} key={`${q}|${at}`}>
				{shown.map((item) => (
					<Row edit={edit} host={host} item={item} key={item.number} pr={pr} repo={repo} />
				))}
				{shown.length === 0 ? (
					<Empty>{loading || query === null ? "Loading…" : pr ? "No pull requests match" : "No issues match"}</Empty>
				) : null}
			</div>
			{pages > 1 ? <Pager at={at} go={setPage} pages={pages} /> : null}
		</div>
	);
}

/** Stops a click from reaching the row (also clicks in a menu's popup, which bubble through React's tree). */
const stop = (event: { stopPropagation: () => void }) => event.stopPropagation();

function Row({
	item,
	repo,
	pr,
	host,
	edit,
}: {
	readonly item: ListItem;
	readonly repo: string;
	readonly pr: boolean;
	readonly host: GitHubHost;
	readonly edit: (args: readonly string[]) => Promise<void>;
}) {
	const status = statusOf(item, pr);
	const kind = pr ? "pr" : "issue";
	const n = String(item.number);
	const assignees = item.assignees ?? [];
	const author = item.author?.login?.replace(/^app\//, "") ?? "ghost";
	const open = () => host.openItem({ repo, number: item.number, pr });

	const assigned = assignees.some((a) => a.login === host.me);
	const assigneeItems: MenuItem[] = [
		...assignees.map((a) => ({ label: a.login, check: true })),
		assigned
			? { label: "Unassign me", onClick: () => void edit([kind, "edit", n, "-R", repo, "--remove-assignee", "@me"]) }
			: { label: "Assign yourself", onClick: () => void edit([kind, "edit", n, "-R", repo, "--add-assignee", "@me"]) },
	];

	const reopen: MenuItem = { label: "Reopen", onClick: () => void edit([kind, "reopen", n, "-R", repo]) };
	const statusItems: MenuItem[] = pr
		? item.state === "OPEN"
			? [{ label: "Close pull request", onClick: () => void edit(["pr", "close", n, "-R", repo]) }]
			: item.state === "CLOSED"
				? [reopen]
				: [{ label: "Merged", check: true }]
		: item.state === "OPEN"
			? [
					{
						label: "Close as completed",
						hint: "Done, fixed, resolved",
						onClick: () => void edit(["issue", "close", n, "-R", repo, "--reason", "completed"]),
					},
					{
						label: "Close as not planned",
						hint: "Won't fix, duplicate, stale",
						onClick: () => void edit(["issue", "close", n, "-R", repo, "--reason", "not planned"]),
					},
				]
			: [reopen];

	const reference = `${repo}#${n}`;
	const numberTitle = `#${n} ${item.title}`;
	const moreItems: MenuItem[] = [
		{ label: "Copy link", hint: item.url, onClick: () => copy(item.url) },
		{ label: "Copy reference", hint: reference, onClick: () => copy(reference) },
		{ label: "Copy number and title", hint: numberTitle, onClick: () => copy(numberTitle) },
		{ label: "Open on GitHub", onClick: () => host.openUrl(item.url) },
	];

	// Start: a worktree for it (the existing one when there is), then a session there. Needs a local checkout.
	const checkout = host.checkout(repo);
	const starting =
		host.starting !== null &&
		host.starting.error === undefined &&
		host.starting.item.repo === repo &&
		host.starting.item.number === item.number;
	const statusStyle = { color: status.color, borderColor: `${status.color}99`, background: `${status.color}1a` };

	return (
		// biome-ignore lint/a11y/useSemanticElements: a row with buttons inside it.
		<div
			className={styles.row}
			onClick={open}
			onKeyDown={(event) => {
				if (event.key === "Enter" && event.target === event.currentTarget) open();
			}}
			role="button"
			tabIndex={0}
		>
			<span className={styles.colId}>
				<IdBadge glyph={status.glyph} number={item.number} />
			</span>
			<div className={styles.titleCell}>
				<div className={styles.title}>{item.title}</div>
				<div className={styles.context}>
					<span>{author}</span>
					<span>{repo.split("/")[1]}</span>
					{(item.labels ?? []).slice(0, 4).map((label) => (
						<LabelChip key={label.name} label={label} />
					))}
				</div>
			</div>
			<span className={styles.colAssignees} onClick={stop} onKeyDown={stop}>
				{assignees.length || host.me ? (
					<ActionMenu
						className={own.assignees}
						items={assigneeItems}
						label="Assignees"
						title="Assignees"
						trigger={
							<>
								{assignees.length === 0 ? <span className={own.none}>–</span> : null}
								{assignees.slice(0, 3).map((a) => (
									<Avatar key={a.login} login={a.login} />
								))}
								{assignees.length > 0 ? <Glyph name="chevron" size={12} /> : null}
							</>
						}
					/>
				) : (
					<span className={own.none}>–</span>
				)}
			</span>
			<span className={styles.colStatus} onClick={stop} onKeyDown={stop}>
				<ActionMenu
					className={own.bare}
					items={statusItems}
					label={`Status: ${status.label}`}
					title="Status"
					trigger={
						<span className={styles.pill} style={statusStyle}>
							<Glyph name={status.glyph} size={12} />
							<span>{status.label}</span>
							<Glyph name="chevron" size={11} />
						</span>
					}
				/>
			</span>
			<span className={`${styles.colUpdated} ${styles.muted}`}>{updatedAgo(item.updatedAt)}</span>
			<span className={styles.colActions} onClick={stop} onKeyDown={stop}>
				{pr ? <ReviewBadge number={item.number} repo={repo} /> : null}
				{pr ? (
					<ReviewMenu
						prs={[
							{
								repo,
								number: item.number,
								title: item.title,
								url: item.url,
								...(item.author?.login ? { author: item.author.login } : {}),
								...(item.headRefName ? { head: item.headRefName } : {}),
							},
						]}
					/>
				) : null}
				{/* The tooltip on a wrapper: a disabled button gets no pointer events. */}
				<span title={checkout ? `Start work on #${n} in a worktree` : `No checkout of ${repo} in your Pi projects`}>
					<Btn
						disabled={checkout === undefined || starting}
						onClick={() =>
							void host.start({
								repo,
								number: item.number,
								title: item.title,
								pr,
								url: item.url,
								...(item.headRefName ? { head: item.headRefName } : {}),
							})
						}
					>
						<span>Start</span>
						{starting ? <Spinner size={14} /> : <Glyph name="arrow" size={14} />}
					</Btn>
				</span>
				<ActionMenu align="end" items={moreItems} label="More" trigger={<Glyph name="dots" />} />
			</span>
		</div>
	);
}

/** Previous, up to five page numbers around the current one, Next. */
function Pager({ at, pages, go }: { readonly at: number; readonly pages: number; readonly go: (page: number) => void }) {
	const from = Math.max(0, Math.min(at - 2, pages - 5));
	const numbers = Array.from({ length: Math.min(5, pages) }, (_, k) => from + k);
	return (
		<nav aria-label="Pages" className={own.pager}>
			<button className={own.nav} disabled={at === 0} onClick={() => go(at - 1)} type="button">
				<Glyph name="left" size={14} />
				Previous
			</button>
			{numbers.map((k) => (
				<button
					aria-current={k === at ? "page" : undefined}
					className={own.page}
					data-on={k === at ? "" : undefined}
					key={k}
					onClick={() => go(k)}
					type="button"
				>
					{k + 1}
				</button>
			))}
			<button className={own.nav} disabled={at >= pages - 1} onClick={() => go(at + 1)} type="button">
				Next
				<Glyph name="right" size={14} />
			</button>
		</nav>
	);
}
