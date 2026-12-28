// An issue's or PR's viewer (Herdr's issues mod, viewer.js): its thread of comments, reviews and events, labels,
// assignees, reviewers, milestone, linked issues and PRs; for a PR its checks, files with their diffs, merge; comment,
// review, close and reopen. Links to issues and PRs open here, with Back; Back at the first item closes the viewer.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ghMessage } from "../core/gh.ts";
import { Glyph } from "./glyph.tsx";
import { useGitHub } from "./host.tsx";
import { Avatar, Btn, copy, GITHUB_COLORS, LabelChip, Pill, Spinner, statusOf } from "./kit.tsx";
import { ActionMenu } from "./menu.tsx";
import { ReviewBadge, ReviewMenu } from "./reviews.tsx";
import type { ItemRef } from "./route.ts";
import css from "./viewer.module.css";
import {
	basicThread,
	bot,
	checks,
	checkSummary,
	DETAIL,
	type Entry,
	ISSUE_URL,
	type Item,
	type Kept,
	type Label,
	LIST_TTL,
	latestFeedback,
	linkedIssues,
	login,
	MERGE,
	type MergeMethod,
	PR_DETAIL,
	reactions,
	reviewers,
	reviewStatus,
	shown,
	splitDiff,
	timeline,
	ago,
	VIEW_FRESH,
} from "./viewer-model.ts";
import {
	Card,
	ChecksTab,
	type Diff,
	EventLine,
	FilesTab,
	Md,
	None,
	PickRow,
	Section,
} from "./viewer-parts.tsx";

type Ref = { readonly repo: string; readonly number: number };
type Person = { readonly login: string; readonly avatar?: string };
type PrTab = "conversation" | "checks" | "files";
type ReviewChoice = "comment" | "approve" | "changes";

const idOf = (ref: Ref) => `${ref.repo}#${ref.number}`;
/** The item shown is the one asked for (state from the last one may still be there for a render). */
const belongs = (i: Item | null, ref: Ref): i is Item =>
	i !== null &&
	i.number === ref.number &&
	i.url.toLowerCase().includes(`github.com/${ref.repo.toLowerCase()}/`);
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const time = () => new Date().toLocaleTimeString();

export function Viewer({ item }: { readonly item: ItemRef }) {
	const host = useGitHub();
	// The host changes with the radar; effects and handlers read it here rather than depend on it.
	const hostRef = useRef(host);
	hostRef.current = host;

	// Where the viewer is, and where Back goes.
	const [cur, setCur] = useState<Ref>({ repo: item.repo, number: item.number });
	const [history, setHistory] = useState<readonly Ref[]>([]);
	const curRef = useRef(cur);
	curRef.current = cur;
	const id = idOf(cur);

	// Per item: whether it is a PR (a link may point at either), and what was loaded, for going back without a wait.
	const kinds = useRef(new Map<string, boolean>([[idOf(item), item.pr]]));
	const memo = useRef(new Map<string, { issue: Item; timeline: readonly Entry[] | null }>());

	const [issueState, setIssue] = useState<Item | null>(null);
	const [thread, setThread] = useState<{ id: string; list: readonly Entry[] } | null>(null);
	const [loading, setLoading] = useState(true);
	const [threadLoading, setThreadLoading] = useState(true);
	const [threadFailed, setThreadFailed] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [loadedAt, setLoadedAt] = useState<string | null>(null);
	const [nonce, setNonce] = useState(0);
	const force = useRef(false);

	// The composer, the menus and panels, the PR's tabs: reset when the viewer goes to another item.
	const [reply, setReply] = useState("");
	const [writeTab, setWriteTab] = useState<"write" | "preview">("write");
	const [reviewOpen, setReviewOpen] = useState(false);
	const [reviewChoice, setReviewChoice] = useState<ReviewChoice>("comment");
	const [prTab, setPrTab] = useState<PrTab>("conversation");
	const [mergeMethod, setMergeMethod] = useState<MergeMethod>("squash");
	const [confirmMerge, setConfirmMerge] = useState(false);
	const [editingLabels, setEditingLabels] = useState(false);
	const [picking, setPicking] = useState<"assignees" | "reviewers" | null>(null);
	const [find, setFind] = useState("");
	const [openFiles, setOpenFiles] = useState<ReadonlySet<string>>(new Set());
	const [diffs, setDiffs] = useState<Readonly<Record<string, Diff | null>>>({});
	const [labels, setLabels] = useState<Readonly<Record<string, readonly Label[]>>>({});
	const [people, setPeople] = useState<Readonly<Record<string, readonly Person[]>>>({});
	const [busy, setBusy] = useState<string | null>(null);

	const issue = belongs(issueState, cur) ? issueState : null;
	const entries = thread?.id === id ? thread.list : null;
	const pr = kinds.current.get(id) ?? Boolean(issue?.url.includes("/pull/"));
	const prRef = useRef(pr);
	prRef.current = pr;

	/** Loads again; `fresh` skips the disk cache (Refresh, after a change made here). */
	const reload = useCallback((fresh: boolean) => {
		force.current = fresh;
		setNonce((n) => n + 1);
	}, []);

	// The item: from memory or the disk cache at once, then from GitHub unless it was read within VIEW_FRESH. Detail
	// first, so the page paints; the paginated timeline (and a PR's inline review comments) lands behind it.
	// biome-ignore lint/correctness/useExhaustiveDependencies: loads again when the item or nonce changes.
	useEffect(() => {
		let live = true;
		const { repo, number } = cur;
		const key = idOf(cur);
		const fresh = force.current;
		force.current = false;
		const h = hostRef.current;
		const known = memo.current.get(key);
		if (known) {
			setIssue(known.issue);
			if (known.timeline) setThread({ id: key, list: known.timeline });
		}
		setError(null);
		setLoading(true);
		setThreadLoading(true);
		setThreadFailed(false);
		let done = false;
		void (async () => {
			try {
				const kept = await h.cacheGet<Kept>(`view:${key}`).catch(() => null);
				if (!live) return;
				if (kept?.issue && !known) {
					if (!kinds.current.has(key)) kinds.current.set(key, kept.kind);
					memo.current.set(key, { issue: kept.issue, timeline: kept.timeline });
					setIssue(kept.issue);
					if (kept.timeline) setThread({ id: key, list: kept.timeline });
					if (kept.at) setLoadedAt(new Date(kept.at).toLocaleTimeString());
				}
				if (kept?.issue && !fresh && Date.now() - kept.at < VIEW_FRESH) return;
				// A link may point at either: the issues API marks pull requests.
				if (!kinds.current.has(key)) {
					const isPr = await h
						.ghJson<boolean>(["api", `repos/${repo}/issues/${number}`, "--jq", ".pull_request != null"])
						.catch(() => false);
					kinds.current.set(key, isPr);
				}
				const isPr = kinds.current.get(key) === true;
				const detail = await h.ghJson<Item>(
					isPr
						? ["pr", "view", String(number), "-R", repo, "--json", PR_DETAIL]
						: ["issue", "view", String(number), "-R", repo, "--json", DETAIL],
				);
				const before = memo.current.get(key)?.timeline ?? null;
				memo.current.set(key, { issue: detail, timeline: before });
				if (live) setIssue(detail);
				void h.cacheSet(`view:${key}`, { at: Date.now(), kind: isPr, issue: detail, timeline: before } satisfies Kept).catch(() => {});
				const [pages, inline] = await Promise.all([
					h.ghJson<unknown[][]>(["api", "--paginate", "--slurp", `repos/${repo}/issues/${number}/timeline?per_page=100`]).catch(() => null),
					isPr
						? h.ghJson<unknown[][]>(["api", "--paginate", "--slurp", `repos/${repo}/pulls/${number}/comments?per_page=100`]).catch(() => null)
						: null,
				]);
				if (pages) {
					const list = timeline(pages.flat(), inline?.flat() ?? []);
					memo.current.set(key, { issue: detail, timeline: list });
					if (live) setThread({ id: key, list });
					void h.cacheSet(`view:${key}`, { at: Date.now(), kind: isPr, issue: detail, timeline: list } satisfies Kept).catch(() => {});
				} else if (live) setThreadFailed(true);
				done = true;
			} catch (e) {
				if (live) setError(message(e));
			} finally {
				if (live) {
					setLoading(false);
					setThreadLoading(false);
					if (done) setLoadedAt(time());
				}
			}
		})();
		return () => {
			live = false;
		};
	}, [cur, nonce]);

	// Opening a PR marks the feedback it shows seen (the Dashboard's bell), once the thread has loaded: up to its latest
	// comment or review, when the radar has unseen feedback for it or remembers an older read.
	const acked = useRef(new Map<string, string>());
	const attention = host.attention;
	useEffect(() => {
		if (!issue || !pr) return;
		const latest = latestFeedback(issue, entries);
		const key = `${cur.repo.toLowerCase()}#${cur.number}`;
		if (!latest || (acked.current.get(key) ?? "") >= latest) return;
		const seen = attention.seen?.[key];
		if (!attention.pending?.[key] && !(seen && seen < latest)) return;
		acked.current.set(key, latest);
		void hostRef.current.acknowledge(cur.repo, cur.number, latest).catch(() => acked.current.delete(key));
	}, [issue, entries, pr, cur, attention]);

	// ---- navigation ----

	const resetView = useCallback(() => {
		setEditingLabels(false);
		setConfirmMerge(false);
		setReviewOpen(false);
		setPicking(null);
		setPrTab("conversation");
		setOpenFiles(new Set());
		setThreadFailed(false);
		setLoadedAt(null);
		setError(null);
		setIssue(null);
	}, []);

	const go = useCallback(
		(repo: string, number: number) => {
			const now = curRef.current;
			if (repo.toLowerCase() === now.repo.toLowerCase() && number === now.number) return;
			setHistory((list) => [...list, now]);
			resetView();
			setCur({ repo, number });
		},
		[resetView],
	);

	const back = useCallback(() => {
		if (history.length === 0) {
			hostRef.current.closeItem();
			return;
		}
		const prev = history[history.length - 1]!;
		setHistory(history.slice(0, -1));
		resetView();
		setCur(prev);
	}, [history, resetView]);

	// Anyone can write an issue, so its links open only when they're web links; github.com issues and PRs open here.
	const link = useCallback(
		(url: string) => {
			const m = ISSUE_URL.exec(url);
			if (m?.[1] && m[2]) go(m[1], Number(m[2]));
			else if (/^https?:\/\//i.test(url)) hostRef.current.openUrl(url);
		},
		[go],
	);

	// ---- changes ----

	// One gh call at a time: quick successive toggles wait their turn; the item reloads once they're all done.
	const chain = useRef<Promise<void>>(Promise.resolve());
	const pending = useRef(0);
	const change = useCallback(
		(label: string, args: readonly string[], after?: () => void) => {
			const { repo, number } = curRef.current;
			const key = idOf(curRef.current);
			const kind = prRef.current ? "pr" : "issue";
			pending.current += 1;
			setBusy(label);
			setError(null);
			chain.current = chain.current.then(async () => {
				setBusy(label);
				try {
					const r = await hostRef.current.gh([kind, args[0]!, String(number), "-R", repo, ...args.slice(1)]);
					if (r.code !== 0) throw new Error(ghMessage(r));
					after?.();
				} catch (e) {
					if (idOf(curRef.current) === key) setError(message(e));
				} finally {
					pending.current -= 1;
					if (pending.current === 0) {
						setBusy(null);
						if (idOf(curRef.current) === key) reload(true);
					}
				}
			});
		},
		[reload],
	);

	const cleared = useCallback(() => {
		setReply("");
		setWriteTab("write");
	}, []);

	const text = reply.trim();
	const comment = () => {
		if (text) change("Commenting", ["comment", "--body", text], cleared);
	};

	// GitHub's Submit review: the comment box is the review body. Approve takes no body; Comment and Request changes
	// need one, as on GitHub.
	const review = () => {
		const flag = reviewChoice === "approve" ? "--approve" : reviewChoice === "changes" ? "--request-changes" : "--comment";
		const args = ["review", flag, ...(text ? ["--body", text] : [])];
		setReviewOpen(false);
		const label = { approve: "Approving", changes: "Requesting changes", comment: "Submitting review" }[reviewChoice];
		change(label, args, cleared);
	};

	// Closing or reopening takes what's in the comment box along, as on GitHub.
	const setState = (close: boolean, reason?: "completed" | "not planned") => {
		const args = close ? ["close", ...(reason && !pr ? ["--reason", reason] : [])] : ["reopen"];
		if (text) args.push("--comment", text);
		change(close ? "Closing" : "Reopening", args, cleared);
	};

	const merge = () => {
		if (!confirmMerge) {
			setConfirmMerge(true);
			return;
		}
		setConfirmMerge(false);
		change("Merging", ["merge", `--${mergeMethod}`]);
	};

	// A change shown before gh confirms it, also where a reload starts from (so it doesn't flicker back).
	const optimistic = (next: Item) => {
		const kept = memo.current.get(id);
		memo.current.set(id, { issue: next, timeline: kept?.timeline ?? null });
		setIssue(next);
	};

	// Shown at once; the reload after gh confirms it.
	const toggleLabel = (l: Label) => {
		if (!issue) return;
		const has = issue.labels.some((x) => x.name === l.name);
		optimistic({ ...issue, labels: has ? issue.labels.filter((x) => x.name !== l.name) : [...issue.labels, l] });
		change("Saving labels", ["edit", has ? "--remove-label" : "--add-label", l.name]);
	};

	// Shown at once, like labels; reviewers can't include the PR's author.
	const togglePerson = (kind: "assignees" | "reviewers", name: string) => {
		if (!issue) return;
		if (kind === "assignees") {
			const has = issue.assignees.some((a) => a.login === name);
			optimistic({
				...issue,
				assignees: has ? issue.assignees.filter((a) => a.login !== name) : [...issue.assignees, { login: name }],
			});
			change("Saving assignees", ["edit", has ? "--remove-assignee" : "--add-assignee", name]);
		} else {
			const requests = issue.reviewRequests ?? [];
			const has = requests.some((r) => r.login === name);
			optimistic({ ...issue, reviewRequests: has ? requests.filter((r) => r.login !== name) : [...requests, { login: name }] });
			change("Saving reviewers", ["edit", has ? "--remove-reviewer" : "--add-reviewer", name]);
		}
	};

	// The repo's labels and everyone assignable, each loaded once per repo and kept on disk for LIST_TTL.
	const repo = cur.repo;
	useEffect(() => {
		if (!editingLabels || labels[repo]) return;
		let live = true;
		const h = hostRef.current;
		void (async () => {
			const kept = await h.cacheGet<{ at: number; list: Label[] }>(`labels:${repo}`).catch(() => null);
			let list = kept && Date.now() - kept.at < LIST_TTL ? kept.list : null;
			if (!list) {
				list = await h
					.ghJson<Label[]>(["label", "list", "-R", repo, "--limit", "200", "--json", "name,color,description"])
					.then((all) => all.sort((a, b) => a.name.localeCompare(b.name)))
					.catch(() => null);
				if (list) void h.cacheSet(`labels:${repo}`, { at: Date.now(), list }).catch(() => {});
			}
			if (live) setLabels((now) => ({ ...now, [repo]: list ?? kept?.list ?? [] }));
		})();
		return () => {
			live = false;
		};
	}, [editingLabels, repo, labels]);

	useEffect(() => {
		if (picking === null || people[repo]) return;
		let live = true;
		const h = hostRef.current;
		void (async () => {
			const kept = await h.cacheGet<{ at: number; list: Person[] }>(`assignees:${repo}`).catch(() => null);
			let list = kept && Date.now() - kept.at < LIST_TTL ? kept.list : null;
			if (!list) {
				const r = await h
					.gh(["api", "--paginate", `repos/${repo}/assignees?per_page=100`, "--jq", ".[] | [.login, .avatar_url] | @tsv"])
					.catch(() => null);
				if (r?.code === 0) {
					list = r.stdout
						.trim()
						.split("\n")
						.filter(Boolean)
						.map((line) => {
							const [name, avatar] = line.split("\t");
							return { login: name ?? "", ...(avatar ? { avatar } : {}) };
						})
						.sort((a, b) => a.login.localeCompare(b.login, undefined, { sensitivity: "base" }));
					void h.cacheSet(`assignees:${repo}`, { at: Date.now(), list }).catch(() => {});
				}
			}
			if (live) setPeople((now) => ({ ...now, [repo]: list ?? kept?.list ?? [] }));
		})();
		return () => {
			live = false;
		};
	}, [picking, repo, people]);

	// The whole diff once per PR, split by file; only opened files draw it.
	const toggleFile = (path: string) => {
		const next = new Set(openFiles);
		if (next.has(path)) next.delete(path);
		else next.add(path);
		setOpenFiles(next);
		if (diffs[id] !== undefined) return;
		setDiffs((now) => ({ ...now, [id]: null }));
		const key = id;
		void hostRef.current
			.gh(["pr", "diff", String(cur.number), "-R", cur.repo])
			.then((r): Diff => (r.code === 0 ? { files: splitDiff(r.stdout) } : { error: ghMessage(r) || "Could not load the diff" }))
			.catch((e): Diff => ({ error: message(e) }))
			.then((diff) => setDiffs((now) => ({ ...now, [key]: diff })));
	};

	const editPeople = (kind: "assignees" | "reviewers") => {
		setPicking((now) => (now === kind ? null : kind));
		setFind("");
	};

	// ---- drawing ----

	const checkList = useMemo(() => (issue && pr ? checks(issue) : []), [issue, pr]);

	const bar = (
		<div className={css.bar}>
			<Btn label={history.length ? "Back" : "Back to the list"} onClick={back}>
				<Glyph name="back" size={14} />
				Back
			</Btn>
			<span className={css.where}>{pr ? `${cur.repo} · pull request` : cur.repo}</span>
			<span className={css.barError} title={issue && error ? error : undefined}>
				{issue && error ? error : ""}
			</span>
			{loading || busy ? (
				<span className={css.status}>
					<Spinner size={12} />
					{busy ?? (threadLoading && issue ? "Loading comments…" : "Refreshing")}
				</span>
			) : null}
			{issue && !loading && !busy && loadedAt ? <span className={css.loaded}>{`Loaded ${loadedAt}`}</span> : null}
			{issue && !loading && !busy ? (
				<Btn
					onClick={() => {
						// The diff is read again too, when a file opens.
						setDiffs((now) => {
							const { [id]: _gone, ...rest } = now;
							return rest;
						});
						reload(true);
					}}
				>
					<Glyph name="refresh" size={14} />
					Refresh
				</Btn>
			) : null}
			{issue ? (
				<ActionMenu
					align="end"
					className={css.menuButton}
					items={[
						{ label: "Copy link", hint: issue.url, onClick: () => copy(issue.url) },
						{ label: "Copy reference", hint: `${cur.repo}#${cur.number}`, onClick: () => copy(`${cur.repo}#${cur.number}`) },
						{ label: "Copy number", hint: `#${cur.number}`, onClick: () => copy(`#${cur.number}`) },
						{
							label: "Copy number and title",
							hint: `#${cur.number} ${issue.title}`,
							onClick: () => copy(`#${cur.number} ${issue.title}`),
						},
					]}
					label="Copy"
					trigger={
						<>
							<Glyph name="copy" size={14} />
							Copy
						</>
					}
				/>
			) : null}
			{issue ? (
				<Btn onClick={() => host.openUrl(issue.url)}>
					<Glyph name="external" size={14} />
					Open on GitHub
				</Btn>
			) : null}
		</div>
	);

	if (!issue)
		return (
			<div className={css.viewer}>
				<div className={css.header}>{bar}</div>
				<div className={css.loadingLine}>
					{loading ? (
						<>
							<Spinner size={14} />
							{`Loading #${cur.number}…`}
						</>
					) : (
						<span className={css.errorText}>{error ?? ""}</span>
					)}
				</div>
			</div>
		);

	const status = statusOf(issue, pr);
	const author = login(issue.author);
	const talk = !pr || prTab === "conversation";
	const prs = issue.closedByPullRequestsReferences ?? [];
	const startItem = {
		repo: cur.repo,
		number: issue.number,
		title: issue.title,
		pr,
		url: issue.url,
		...(issue.body ? { body: issue.body } : {}),
		...(pr && issue.headRefName ? { head: issue.headRefName } : {}),
	};
	const checkout = host.checkout(cur.repo);

	return (
		<div className={css.viewer}>
			<div className={css.header} data-pr={pr ? "" : undefined}>
				{bar}
				<div className={css.titleRow}>
					<h2 className={css.title}>
						{issue.title} <span className={css.number}>{`#${issue.number}`}</span>
					</h2>
					<Btn
						label={checkout ? "Start work in a worktree and a new session" : `No checkout of ${cur.repo} in your projects`}
						onClick={() => void host.start(startItem)}
					>
						<Glyph name="arrow" size={14} />
						Start
					</Btn>
				</div>
				<div className={css.stateRow}>
					<span className={css.bigPill} style={{ background: status.color }}>
						<Glyph name={status.glyph} size={16} />
						{status.label}
					</span>
					{pr ? (
						<>
							<strong>{shown(author)}</strong>
							<span className={css.muted}>
								<code className={css.branch}>{issue.baseRefName ?? ""}</code> ←{" "}
								<code className={css.branch}>{issue.headRefName ?? ""}</code>
							</span>
							<span className={css.muted}>{`· updated ${ago(issue.updatedAt)}`}</span>
						</>
					) : (
						<span className={css.muted}>
							<strong>{shown(author)}</strong>
							{` opened this ${ago(issue.createdAt)} · ${issue.comments.length} comment${issue.comments.length === 1 ? "" : "s"}`}
						</span>
					)}
					{prs.map((p) => (
						<button className={css.prPill} key={p.number} onClick={() => p.url && link(p.url)} type="button">
							<Glyph color={GITHUB_COLORS.done} name="pull" size={14} />#{p.number}
						</button>
					))}
				</div>
				{pr ? (
					<div className={css.prTabs}>
						{(
							[
								["conversation", "chat", "Conversation", 0],
								["checks", "checks", "Checks", checkList.length],
								["files", "file", "Files changed", issue.changedFiles ?? 0],
							] as const
						).map(([tab, glyph, label, count]) => (
							<button
								className={css.prTab}
								data-on={prTab === tab ? "" : undefined}
								key={tab}
								onClick={() => setPrTab(tab)}
								type="button"
							>
								<Glyph name={glyph} size={16} />
								{label}
								{count ? <span className={css.badge}>{count}</span> : null}
							</button>
						))}
						{issue.additions !== undefined ? (
							<span className={css.diffStat}>
								<span style={{ color: GITHUB_COLORS.open }}>{`+${issue.additions}`}</span>
								<span style={{ color: GITHUB_COLORS.fail }}>{`−${issue.deletions ?? 0}`}</span>
							</span>
						) : null}
					</div>
				) : null}
			</div>
			<div className={css.body}>
				<div className={css.main} key={`${id}-${pr ? prTab : "issue"}`}>
					{talk ? (
						<>
							<Card
								author={author}
								entry={{
									kind: "comment",
									first: true,
									login: author,
									at: issue.createdAt,
									body: issue.body ?? "",
									reactions: reactions(issue.reactionGroups),
								}}
								onLink={link}
								repo={cur.repo}
							/>
							{(entries ?? basicThread(issue)).map((e, n) => (
								// biome-ignore lint/suspicious/noArrayIndexKey: the thread's order is fixed.
								<div className={css.entry} key={n}>
									<div className={css.joint} />
									{e.kind === "comment" ? (
										<Card author={author} entry={e} onLink={link} repo={cur.repo} />
									) : (
										<EventLine entry={e} onLink={link} repo={cur.repo} />
									)}
								</div>
							))}
							{threadLoading ? (
								<div className={css.threadStatus}>
									<Spinner size={13} />
									{entries ? "Checking for new comments…" : "Loading comments and events…"}
								</div>
							) : threadFailed ? (
								<div className={css.threadFailed}>
									Couldn't load the full conversation — showing basic comments. Press Refresh to try again.
								</div>
							) : null}
							<Composer
								busy={Boolean(busy)}
								issue={issue}
								me={host.me}
								onClose={(reason) => setState(true, reason)}
								onComment={comment}
								onLink={link}
								onReopen={() => setState(false)}
								onReview={review}
								pr={pr}
								repo={cur.repo}
								reply={reply}
								reviewChoice={reviewChoice}
								reviewOpen={reviewOpen}
								setReply={setReply}
								setReviewChoice={setReviewChoice}
								setReviewOpen={setReviewOpen}
								setWriteTab={setWriteTab}
								writeTab={writeTab}
							/>
						</>
					) : prTab === "checks" ? (
						<ChecksTab list={checkList} onLink={link} />
					) : (
						<FilesTab
							changed={issue.changedFiles ?? 0}
							diff={diffs[id]}
							files={issue.files ?? []}
							onToggle={toggleFile}
							open={openFiles}
						/>
					)}
				</div>
				<aside className={css.sidebar}>
					{pr ? (
						<PrCard
							busy={Boolean(busy)}
							confirmMerge={confirmMerge}
							issue={issue}
							mergeMethod={mergeMethod}
							onCancelMerge={() => setConfirmMerge(false)}
							onClose={() => setState(true)}
							onMerge={merge}
							onReady={() => change("Marking ready", ["ready"])}
							onReopen={() => setState(false)}
							setMergeMethod={(m) => {
								setMergeMethod(m);
								setConfirmMerge(false);
							}}
						/>
					) : null}
					<Section
						action={{ label: picking === "assignees" ? "Done" : "Edit", onClick: () => editPeople("assignees") }}
						title="Assignees"
					>
						{picking === "assignees" ? (
							<PeoplePicker
								all={people[repo]}
								author={author}
								find={find}
								isOn={(name) => issue.assignees.some((a) => a.login === name)}
								kind="assignees"
								onToggle={(name) => togglePerson("assignees", name)}
								setFind={setFind}
							/>
						) : issue.assignees.length ? (
							<div className={css.list}>
								{issue.assignees.map((a) => (
									<div className={css.person} key={a.login}>
										<Avatar login={a.login ?? ""} size={20} />
										{a.login}
									</div>
								))}
							</div>
						) : (
							<None>
								No one
								{host.me ? (
									<>
										{" · "}
										<button
											className={css.action}
											onClick={() => change("Assigning", ["edit", "--add-assignee", "@me"])}
											type="button"
										>
											Assign yourself
										</button>
									</>
								) : null}
							</None>
						)}
					</Section>
					{pr ? (
						<Section
							action={{ label: picking === "reviewers" ? "Done" : "Edit", onClick: () => editPeople("reviewers") }}
							title="Reviewers"
						>
							{picking === "reviewers" ? (
								<PeoplePicker
									all={people[repo]}
									author={author}
									find={find}
									isOn={(name) => (issue.reviewRequests ?? []).some((r) => r.login === name)}
									kind="reviewers"
									onToggle={(name) => togglePerson("reviewers", name)}
									setFind={setFind}
								/>
							) : (
								<Reviewers issue={issue} />
							)}
						</Section>
					) : null}
					<Section
						action={{ label: editingLabels ? "Done" : "Edit", onClick: () => setEditingLabels(!editingLabels) }}
						title="Labels"
					>
						{editingLabels ? (
							labels[repo] === undefined ? (
								<None>Loading labels…</None>
							) : labels[repo].length === 0 ? (
								<None>Couldn't load labels for this repo</None>
							) : (
								<div className={css.picker}>
									{labels[repo].map((l) => (
										<PickRow
											key={l.name}
											on={issue.labels.some((x) => x.name === l.name)}
											onClick={() => toggleLabel(l)}
										>
											<span className={css.swatch} style={{ background: `#${l.color ?? "888888"}` }} />
											<span className={css.pickText}>
												<strong>{l.name}</strong>
												{l.description ? <span className={css.pickHint}>{l.description}</span> : null}
											</span>
										</PickRow>
									))}
								</div>
							)
						) : issue.labels.length ? (
							<div className={css.chips}>
								{issue.labels.map((l) => (
									<LabelChip key={l.name} label={l} />
								))}
							</div>
						) : (
							<None>No labels</None>
						)}
					</Section>
					<Section title="Milestone">
						{issue.milestone?.title ? (
							<div className={css.person}>
								<Glyph name="milestone" size={14} />
								{issue.milestone.title}
							</div>
						) : (
							<None>No milestone</None>
						)}
					</Section>
					{pr ? (
						<Section action={{ label: "View", onClick: () => setPrTab("checks") }} title="Checks">
							<None>{checkSummary(checkList) || "No checks reported yet"}</None>
						</Section>
					) : null}
					{pr ? (
						<Section title="Linked issues">
							{linkedIssues(issue, cur.repo).length ? (
								<div className={css.list}>
									{linkedIssues(issue, cur.repo).map((l) => (
										<button
											className={css.linkRow}
											key={`${l.repo}#${l.number}`}
											onClick={() => go(l.repo, l.number)}
											type="button"
										>
											<Glyph color={GITHUB_COLORS.open} name="issue" size={14} />
											<strong>{`${l.repo === cur.repo ? "" : l.repo}#${l.number}`}</strong>
										</button>
									))}
								</div>
							) : (
								<None>No linked issues</None>
							)}
						</Section>
					) : (
						<Section title="Development">
							{prs.length ? (
								<div className={css.list}>
									{prs.map((p) => (
										<button
											className={css.linkRow}
											key={p.number}
											onClick={() => p.url && link(p.url)}
											type="button"
										>
											<Glyph color={GITHUB_COLORS.done} name="pull" size={14} />
											<span className={css.pickText}>
												<strong>{`#${p.number}`}</strong>
												<span className={css.pickHint}>{`${p.repository?.owner?.login ?? ""}/${p.repository?.name ?? ""}`}</span>
											</span>
										</button>
									))}
								</div>
							) : (
								<None>No branches or pull requests</None>
							)}
						</Section>
					)}
					<Section title="Participants">
						<Participants entries={entries} issue={issue} />
					</Section>
				</aside>
			</div>
		</div>
	);
}

/** Everyone who wrote or did something here, in order of appearance, people only. */
function Participants({ issue, entries }: { readonly issue: Item; readonly entries: readonly Entry[] | null }) {
	const people = new Map<string, string | undefined>();
	const all: [string, string | undefined][] = [
		[login(issue.author), undefined],
		...issue.comments.map((c): [string, string | undefined] => [login(c.author), undefined]),
		...(entries ?? []).map((e): [string, string | undefined] => [e.login, e.avatar]),
	];
	for (const [name, url] of all) if (!bot(name)) people.set(name, people.get(name) ?? url);
	return (
		<div className={css.chips}>
			{[...people].slice(0, 18).map(([name, url]) => (
				<Avatar key={name} login={name} size={24} {...(url ? { url } : {})} />
			))}
		</div>
	);
}

const TONE = { pass: GITHUB_COLORS.open, fail: GITHUB_COLORS.fail, muted: undefined };

/** Who was asked and who reviewed, with each one's latest verdict. */
function Reviewers({ issue }: { readonly issue: Item }) {
	const list = reviewers({ reviews: issue.latestReviews ?? [], reviewRequests: issue.reviewRequests ?? [] });
	if (!list.length) return <None>No reviewers requested.</None>;
	return (
		<div className={css.list}>
			{list.map((r) => {
				const s = reviewStatus(r.state);
				return (
					<div className={css.person} key={r.key}>
						{r.login ? <Avatar login={r.login} size={20} /> : <Glyph name="user" size={20} />}
						<span className={css.personName}>{r.name}</span>
						<span className={css.reviewState} style={{ color: TONE[s.tone] }}>
							{s.label}
						</span>
					</div>
				);
			})}
		</div>
	);
}

/** Everyone who can be assigned in the repo, filtered; a press adds or removes them. */
function PeoplePicker({
	kind,
	all,
	author,
	find,
	setFind,
	isOn,
	onToggle,
}: {
	readonly kind: "assignees" | "reviewers";
	readonly all: readonly Person[] | undefined;
	readonly author: string;
	readonly find: string;
	readonly setFind: (value: string) => void;
	readonly isOn: (name: string) => boolean;
	readonly onToggle: (name: string) => void;
}) {
	if (!all) return <None>Loading people…</None>;
	const q = find.trim().toLowerCase();
	const list = all.filter((p) => !(kind === "reviewers" && p.login === author) && (!q || p.login.toLowerCase().includes(q)));
	return (
		<div className={css.picker}>
			<input
				// biome-ignore lint/a11y/noAutofocus: the picker was just opened to type in.
				autoFocus
				className={css.find}
				onChange={(event) => setFind(event.target.value)}
				placeholder="Filter people"
				value={find}
			/>
			<div className={css.pickList}>
				{list.map((p) => (
					<PickRow key={p.login} on={isOn(p.login)} onClick={() => onToggle(p.login)}>
						<Avatar login={p.login} size={20} {...(p.avatar ? { url: p.avatar } : {})} />
						<span className={css.personName}>{p.login}</span>
					</PickRow>
				))}
			</div>
			{list.length ? null : <None>{all.length ? "No one matches" : "Couldn't load people for this repo"}</None>}
		</div>
	);
}

/** The PR's own card: merge (pick a method, then confirm), ready for review, close or reopen. */
function PrCard({
	issue,
	busy,
	mergeMethod,
	setMergeMethod,
	confirmMerge,
	onMerge,
	onCancelMerge,
	onReady,
	onClose,
	onReopen,
}: {
	readonly issue: Item;
	readonly busy: boolean;
	readonly mergeMethod: MergeMethod;
	readonly setMergeMethod: (m: MergeMethod) => void;
	readonly confirmMerge: boolean;
	readonly onMerge: () => void;
	readonly onCancelMerge: () => void;
	readonly onReady: () => void;
	readonly onClose: () => void;
	readonly onReopen: () => void;
}) {
	const status = statusOf(issue, true);
	const label = MERGE[mergeMethod];
	const why = (
		{
			DIRTY: "Has conflicts with the base branch.",
			BLOCKED: "Merging is blocked: reviews or checks are required.",
			BEHIND: "Behind the base branch.",
			UNSTABLE: "Some checks are failing.",
		} as Record<string, string>
	)[issue.mergeStateStatus ?? ""];
	const can = !busy && !issue.isDraft;
	return (
		<div className={css.prCard}>
			<div className={css.prCardHead}>
				<Glyph name="pull" size={16} />
				<strong className={css.grow}>Pull request</strong>
				<Pill status={status} />
			</div>
			{issue.state === "MERGED" ? (
				<None>This pull request was merged.</None>
			) : issue.state === "CLOSED" ? (
				<button className={css.wide} disabled={busy} onClick={onReopen} type="button">
					<Glyph name="pull" size={14} />
					Reopen pull request
				</button>
			) : (
				<>
					{issue.isDraft ? (
						<button className={css.wide} disabled={busy} onClick={onReady} type="button">
							Ready for review
						</button>
					) : null}
					{confirmMerge ? (
						<div className={css.mergeRow}>
							<button className={css.primary} disabled={busy} onClick={onMerge} type="button">
								{`Confirm: ${label.toLowerCase()}`}
							</button>
							<Btn label="Cancel" onClick={onCancelMerge} square>
								<Glyph name="close" size={14} />
							</Btn>
						</div>
					) : (
						<div className={css.mergeRow}>
							<button className={css.primary} disabled={!can} onClick={onMerge} type="button">
								<Glyph name="merge" size={14} />
								{label}
							</button>
							<ActionMenu
								align="end"
								className={css.primarySquare}
								items={(Object.keys(MERGE) as MergeMethod[]).map((m) => ({
									label: MERGE[m],
									check: m === mergeMethod,
									onClick: () => setMergeMethod(m),
								}))}
								label="Merge method"
								trigger={<Glyph name="down" size={14} />}
							/>
						</div>
					)}
					{why ? <None>{why}</None> : null}
					<button className={css.wide} disabled={busy} onClick={onClose} type="button">
						<Glyph color={GITHUB_COLORS.fail} name="pull-closed" size={14} />
						Close pull request
					</button>
				</>
			)}
		</div>
	);
}

/** Add a comment: Write and Preview, then Comment, close or reopen, and for an open PR Submit review. */
function Composer({
	issue,
	pr,
	repo,
	me,
	busy,
	reply,
	setReply,
	writeTab,
	setWriteTab,
	reviewOpen,
	setReviewOpen,
	reviewChoice,
	setReviewChoice,
	onComment,
	onReview,
	onClose,
	onReopen,
	onLink,
}: {
	readonly issue: Item;
	readonly pr: boolean;
	readonly repo: string;
	readonly me: string;
	readonly busy: boolean;
	readonly reply: string;
	readonly setReply: (value: string) => void;
	readonly writeTab: "write" | "preview";
	readonly setWriteTab: (tab: "write" | "preview") => void;
	readonly reviewOpen: boolean;
	readonly setReviewOpen: (open: boolean) => void;
	readonly reviewChoice: ReviewChoice;
	readonly setReviewChoice: (choice: ReviewChoice) => void;
	readonly onComment: () => void;
	readonly onReview: () => void;
	readonly onClose: (reason?: "completed" | "not planned") => void;
	readonly onReopen: () => void;
	readonly onLink: (url: string) => void;
}) {
	const open = issue.state === "OPEN";
	const text = Boolean(reply.trim());
	return (
		<div className={css.composer}>
			<div className={css.composerTitle}>Add a comment</div>
			<div className={css.composerBox}>
				<div className={css.writeTabs}>
					{(["write", "preview"] as const).map((tab) => (
						<button
							className={css.writeTab}
							data-on={writeTab === tab ? "" : undefined}
							key={tab}
							onClick={() => setWriteTab(tab)}
							type="button"
						>
							{tab === "write" ? "Write" : "Preview"}
						</button>
					))}
				</div>
				{writeTab === "write" ? (
					<textarea
						className={css.textarea}
						onChange={(event) => setReply(event.target.value)}
						onKeyDown={(event) => {
							if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
								event.preventDefault();
								if (!busy) onComment();
							}
						}}
						placeholder="Use Markdown to format your comment"
						rows={5}
						value={reply}
					/>
				) : (
					<div className={css.preview}>
						{text ? <Md onLink={onLink} repo={repo} text={reply} /> : <span className={css.muted}>Nothing to preview</span>}
					</div>
				)}
				<div className={css.composerBar}>
					<span className={`${css.grow} ${css.muted}`}>Markdown is supported · Ctrl+Enter comments</span>
					{pr && issue.state !== "MERGED" ? (
						open ? (
							<Btn disabled={busy} onClick={() => onClose()}>
								<Glyph color={GITHUB_COLORS.fail} name="pull-closed" size={14} />
								{text ? "Close with comment" : "Close pull request"}
							</Btn>
						) : (
							<Btn disabled={busy} onClick={onReopen}>
								<Glyph color={GITHUB_COLORS.open} name="pull" size={14} />
								{text ? "Reopen with comment" : "Reopen pull request"}
							</Btn>
						)
					) : null}
					{pr && open ? (
						<Btn disabled={busy} onClick={() => setReviewOpen(!reviewOpen)}>
							Submit review
							<Glyph name="chevron" size={12} />
						</Btn>
					) : null}
					{!pr ? (
						open ? (
							<span className={css.split}>
								<Btn disabled={busy} onClick={() => onClose("completed")}>
									<Glyph color={GITHUB_COLORS.done} name="done" size={14} />
									{text ? "Close with comment" : "Close issue"}
								</Btn>
								<ActionMenu
									align="end"
									className={css.splitMore}
									items={[
										{ label: "Close as completed", hint: "Done, closed, fixed, resolved", onClick: () => onClose("completed") },
										{ label: "Close as not planned", hint: "Won't fix, can't repro, stale", onClick: () => onClose("not planned") },
									]}
									label="More ways to close"
									trigger={<Glyph name="chevron" size={12} />}
								/>
							</span>
						) : (
							<Btn disabled={busy} onClick={onReopen}>
								<Glyph color={GITHUB_COLORS.open} name="issue" size={14} />
								{text ? "Reopen with comment" : "Reopen issue"}
							</Btn>
						)
					) : null}
					<Btn disabled={!text || busy} onClick={onComment} solid>
						Comment
					</Btn>
				</div>
				{pr && open && reviewOpen ? (
					<ReviewPanel
						busy={busy}
						choice={reviewChoice}
						issue={issue}
						me={me}
						onSubmit={onReview}
						setChoice={setReviewChoice}
						text={text}
					/>
				) : null}
			</div>
		</div>
	);
}

/** The review panel under the composer: pick a verdict, then Submit. Authors can't approve or block their own PR. */
function ReviewPanel({
	issue,
	me,
	busy,
	text,
	choice,
	setChoice,
	onSubmit,
}: {
	readonly issue: Item;
	readonly me: string;
	readonly busy: boolean;
	readonly text: boolean;
	readonly choice: ReviewChoice;
	readonly setChoice: (choice: ReviewChoice) => void;
	readonly onSubmit: () => void;
}) {
	const own = Boolean(me) && login(issue.author).replace(/^app\//, "").toLowerCase() === me.toLowerCase();
	const options = [
		{ id: "comment", title: "Comment", note: "Comment without a verdict", glyph: "chat", tint: undefined, disabled: false },
		{
			id: "approve",
			title: "Approve",
			note: own ? "You can't approve your own pull request" : "Approve these changes",
			glyph: "pass",
			tint: GITHUB_COLORS.open,
			disabled: own,
		},
		{
			id: "changes",
			title: "Request changes",
			note: own ? "You can't request changes on your own pull request" : "Block merging until the feedback is addressed",
			glyph: "fail",
			tint: GITHUB_COLORS.fail,
			disabled: own,
		},
	] as const;
	const picked = options.find((o) => o.id === choice) ?? options[0];
	const needsBody = choice !== "approve";
	const canSubmit = !busy && !picked.disabled && (!needsBody || text);
	const hint = picked.disabled
		? picked.note
		: needsBody && !text
			? choice === "changes"
				? "Request changes needs a comment above"
				: "Write a comment above first"
			: choice === "approve" && !text
				? "The comment above is optional"
				: "The comment above goes in the review";
	return (
		<div className={css.reviewPanel}>
			{options.map((o) => (
				<button
					className={css.reviewOption}
					disabled={o.disabled}
					key={o.id}
					onClick={() => setChoice(o.id)}
					type="button"
				>
					<span className={css.check}>{choice === o.id ? "✓" : ""}</span>
					<Glyph color={o.disabled ? undefined : o.tint} name={o.glyph} size={16} />
					<span className={css.pickText}>
						<strong>{o.title}</strong>
						<span className={css.pickHint}>{o.note}</span>
					</span>
				</button>
			))}
			<div className={css.reviewFoot}>
				<span className={`${css.grow} ${css.muted}`}>{hint}</span>
				<Btn disabled={!canSubmit} onClick={onSubmit} solid>
					Submit review
				</Btn>
			</div>
		</div>
	);
}
