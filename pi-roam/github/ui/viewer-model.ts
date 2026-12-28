// The viewer's pure parts (Herdr's issues mod: viewer.js, pr.js, details.js): what an issue or PR answers, its REST
// timeline as GitHub draws it, reactions, #123 links, checks, linked issues, reviewers and the diff split by file.

export const FIELDS = "number,title,body,author,state,stateReason,labels,assignees,createdAt,updatedAt,comments,url";
export const DETAIL = `${FIELDS},milestone,closedByPullRequestsReferences,reactionGroups`;
export const PR_DETAIL =
	"number,title,body,author,state,isDraft,labels,assignees,milestone,createdAt,updatedAt,comments,url," +
	"baseRefName,headRefName,reviewRequests,latestReviews,statusCheckRollup,closingIssuesReferences,additions,deletions," +
	"changedFiles,files,mergeStateStatus,reactionGroups";

/** An item opened again within this comes from the disk cache with no request. */
export const VIEW_FRESH = 60_000;
/** Repo labels and assignable people are kept this long. */
export const LIST_TTL = 3_600_000;

export const MERGE = { squash: "Squash and merge", merge: "Create a merge commit", rebase: "Rebase and merge" } as const;
export type MergeMethod = keyof typeof MERGE;

/** github.com links to an issue or PR, which open in the viewer. */
export const ISSUE_URL = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(?:issues|pull)\/(\d+)(?:[/?#].*)?$/;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const EMOJI: Record<string, string> = {
	"+1": "👍",
	"-1": "👎",
	laugh: "😄",
	hooray: "🎉",
	confused: "😕",
	heart: "❤️",
	rocket: "🚀",
	eyes: "👀",
	THUMBS_UP: "👍",
	THUMBS_DOWN: "👎",
	LAUGH: "😄",
	HOORAY: "🎉",
	CONFUSED: "😕",
	HEART: "❤️",
	ROCKET: "🚀",
	EYES: "👀",
};
export const ROLES: Record<string, string> = {
	OWNER: "Owner",
	MEMBER: "Member",
	COLLABORATOR: "Collaborator",
	CONTRIBUTOR: "Contributor",
};

// ---- what gh answers (only the fields the viewer reads) ----

export type User = { readonly login?: string; readonly avatar_url?: string; readonly name?: string; readonly slug?: string; readonly __typename?: string };
export type Label = { readonly name: string; readonly color?: string; readonly description?: string };
export type ReactionGroup = { readonly content: string; readonly users?: { readonly totalCount?: number } };
export type Comment = {
	readonly author?: User | null;
	readonly body?: string;
	readonly createdAt: string;
	readonly authorAssociation?: string;
	readonly reactionGroups?: readonly ReactionGroup[];
	readonly url?: string;
};
export type Review = { readonly author?: User | null; readonly state: string; readonly submittedAt?: string };
export type Check = {
	readonly name?: string;
	readonly context?: string;
	readonly workflowName?: string;
	readonly conclusion?: string;
	readonly state?: string;
	readonly status?: string;
	readonly detailsUrl?: string;
	readonly targetUrl?: string;
};
export type IssueRef = {
	readonly number: number;
	readonly url?: string;
	readonly repository?: { readonly name?: string; readonly owner?: { readonly login?: string } };
};
export type ChangedFile = { readonly path: string; readonly additions: number; readonly deletions: number };

/** An issue's or PR's detail (`gh issue|pr view --json`). */
export type Item = {
	readonly number: number;
	readonly title: string;
	readonly body?: string;
	readonly author?: User | null;
	readonly state: string;
	readonly stateReason?: string | null;
	readonly isDraft?: boolean;
	readonly labels: readonly Label[];
	readonly assignees: readonly User[];
	readonly createdAt: string;
	readonly updatedAt: string;
	readonly comments: readonly Comment[];
	readonly url: string;
	readonly milestone?: { readonly title?: string } | null;
	readonly closedByPullRequestsReferences?: readonly IssueRef[];
	readonly reactionGroups?: readonly ReactionGroup[];
	readonly baseRefName?: string;
	readonly headRefName?: string;
	readonly reviewRequests?: readonly User[];
	readonly latestReviews?: readonly Review[];
	readonly statusCheckRollup?: readonly Check[];
	readonly closingIssuesReferences?: readonly IssueRef[];
	readonly additions?: number;
	readonly deletions?: number;
	readonly changedFiles?: number;
	readonly files?: readonly ChangedFile[];
	readonly mergeStateStatus?: string;
};

export type Reaction = { readonly emoji: string; readonly count: number };

/** One entry of the thread: a comment card, or an event line. */
export type Entry = {
	readonly kind: "comment" | "review" | "labels" | "assign" | "closed" | "reopened" | "renamed" | "milestone" | "mention" | "commit";
	readonly login: string;
	readonly avatar?: string;
	readonly at: string;
	readonly body?: string;
	readonly role?: string;
	readonly reactions?: readonly Reaction[];
	readonly url?: string;
	readonly review?: string;
	readonly file?: string | null;
	readonly first?: boolean;
	readonly added?: Label[] | boolean;
	readonly removed?: Label[];
	readonly who?: string;
	readonly reason?: string | null;
	readonly from?: string;
	readonly to?: string;
	readonly title?: string;
	readonly number?: number;
	readonly state?: string;
	readonly pr?: boolean;
	readonly merged?: boolean;
	readonly repo?: string;
	readonly sha?: string;
};

/** What the disk cache keeps per item (`view:<repo>#<n>`). */
export type Kept = { readonly at: number; readonly kind: boolean; readonly issue: Item; readonly timeline: readonly Entry[] | null };

// ---- small helpers ----

/** gh says app/name for apps, the REST API name[bot]; GitHub shows the name with a bot badge. */
export const login = (user: User | null | undefined): string => user?.login ?? "ghost";
export const shown = (name: string): string => name.replace(/^app\//, "").replace(/\[bot\]$/, "");
export const bot = (name: string): boolean => /^app\/|\[bot\]$/.test(name);

/** As GitHub says it: "3h ago" this month, "on Sep 21" before that. */
export function ago(iso: string): string {
	const s = (Date.now() - Date.parse(iso)) / 1000;
	if (s < 60) return "just now";
	if (s < 3600) return `${Math.round(s / 60)}m ago`;
	if (s < 86400) return `${Math.round(s / 3600)}h ago`;
	if (s < 86400 * 30) return `${Math.round(s / 86400)}d ago`;
	const d = new Date(iso);
	const year = d.getFullYear() === new Date().getFullYear() ? "" : `, ${d.getFullYear()}`;
	return `on ${MONTHS[d.getMonth()]} ${d.getDate()}${year}`;
}

/** #123 and owner/repo#123 outside code become links, as on GitHub. */
export function linkify(markdown: string, repo: string): string {
	return markdown
		.split(/(```[\s\S]*?```|`[^`\n]*`)/)
		.map((part, n) =>
			n % 2
				? part
				: part.replace(
						/(^|[\s(])(?:([\w.-]+\/[\w.-]+))?#(\d+)\b/g,
						(_m, pre: string, other: string | undefined, number: string) =>
							`${pre}[${other ?? ""}#${number}](https://github.com/${other ?? repo}/issues/${number})`,
					),
		)
		.join("");
}

/** GraphQL reaction groups or a REST reactions object, as emoji and counts. */
export function reactions(r: unknown): Reaction[] {
	if (Array.isArray(r))
		return (r as ReactionGroup[])
			.filter((g) => (g.users?.totalCount ?? 0) > 0 && EMOJI[g.content])
			.map((g) => ({ emoji: EMOJI[g.content]!, count: g.users?.totalCount ?? 0 }));
	return Object.entries((r ?? {}) as Record<string, unknown>)
		.filter(([k, n]) => EMOJI[k] && typeof n === "number" && n > 0)
		.map(([k, n]) => ({ emoji: EMOJI[k]!, count: n as number }));
}

// biome-ignore lint/suspicious/noExplicitAny: the REST timeline's events, read loosely.
type Raw = any;

/**
 * The REST timeline as GitHub draws it: comments, reviews, and the events between them (a burst of label changes by
 * one person is one line). Inline review comments never appear in the timeline; they are merged in by time.
 */
export function timeline(raw: readonly Raw[], inline: readonly Raw[] = []): Entry[] {
	const items: Entry[] = [];
	for (const e of raw) {
		const who = e.actor ?? e.user;
		const base = { login: login(who), avatar: who?.avatar_url as string | undefined, at: e.created_at as string };
		switch (e.event) {
			case "commented":
				items.push({ ...base, kind: "comment", body: e.body, role: e.author_association, reactions: reactions(e.reactions), url: e.html_url });
				break;
			case "reviewed": {
				const at = e.submitted_at ?? base.at;
				const review = e.state ?? "commented";
				if (e.body?.trim())
					items.push({ ...base, at, kind: "comment", body: e.body, role: e.author_association, review, url: e.html_url });
				else items.push({ ...base, at, kind: "review", review });
				break;
			}
			case "labeled":
			case "unlabeled": {
				const last = items.at(-1);
				const added = e.event === "labeled";
				if (
					last?.kind === "labels" &&
					last.login === base.login &&
					Date.parse(base.at) - Date.parse(last.at) < 60_000 &&
					Array.isArray(last.added) &&
					last.removed
				)
					(added ? last.added : last.removed).push(e.label);
				else items.push({ ...base, kind: "labels", added: added ? [e.label] : [], removed: added ? [] : [e.label] });
				break;
			}
			case "assigned":
			case "unassigned":
				items.push({ ...base, kind: "assign", added: e.event === "assigned", who: login(e.assignee) });
				break;
			case "closed":
				items.push({ ...base, kind: "closed", reason: e.state_reason });
				break;
			case "reopened":
				items.push({ ...base, kind: "reopened" });
				break;
			case "renamed":
				items.push({ ...base, kind: "renamed", from: e.rename?.from, to: e.rename?.to });
				break;
			case "milestoned":
			case "demilestoned":
				items.push({ ...base, kind: "milestone", added: e.event === "milestoned", title: e.milestone?.title });
				break;
			case "cross-referenced": {
				const s = e.source?.issue;
				if (s)
					items.push({
						...base,
						kind: "mention",
						number: s.number,
						title: s.title,
						state: s.state,
						pr: Boolean(s.pull_request),
						merged: Boolean(s.pull_request?.merged_at),
						repo: s.repository?.full_name,
						url: s.html_url,
					});
				break;
			}
			case "referenced": {
				const repo = /repos\/([^/]+\/[^/]+)\/commits/.exec(e.commit_url ?? "")?.[1];
				if (e.commit_id && repo)
					items.push({ ...base, kind: "commit", sha: e.commit_id, url: `https://github.com/${repo}/commit/${e.commit_id}` });
				break;
			}
		}
	}
	for (const c of inline) {
		if (!c?.body || !c.created_at) continue;
		const line = c.line ?? c.original_line;
		items.push({
			login: login(c.user),
			avatar: c.user?.avatar_url,
			at: c.created_at,
			kind: "comment",
			body: c.body,
			url: c.html_url,
			file: c.path ? `${String(c.path).split("/").pop()}${line ? `:${line}` : ""}` : null,
		});
	}
	if (inline.length) items.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
	return items;
}

/** The thread before the timeline lands: the basic comment list. */
export function basicThread(i: Item): Entry[] {
	return i.comments.map((c) => ({
		kind: "comment",
		login: login(c.author),
		at: c.createdAt,
		body: c.body ?? "",
		role: c.authorAssociation,
		reactions: reactions(c.reactionGroups),
	}));
}

/** The newest comment or review in a PR's thread (ISO), "" if none: how far the viewer has read its feedback. */
export function latestFeedback(i: Item, entries: readonly Entry[] | null): string {
	let latest = "";
	const take = (at: string | undefined) => {
		if (at && at > latest) latest = at;
	};
	for (const c of i.comments) take(c.createdAt);
	for (const r of i.latestReviews ?? []) take(r.submittedAt);
	for (const e of entries ?? []) if (e.kind === "comment" || e.kind === "review") take(e.at);
	return latest;
}

// ---- pull requests (pr.js) ----

export type CheckRow = { readonly name: string; readonly workflow?: string; readonly result: "pass" | "fail" | "pending"; readonly raw: string; readonly url?: string };

/** Check runs and commit statuses, as one list. */
export function checks(i: Item): CheckRow[] {
	return (i.statusCheckRollup ?? []).map((c) => {
		const raw = String(c.conclusion || c.state || c.status || "").toUpperCase();
		const result = ["SUCCESS", "NEUTRAL", "SKIPPED"].includes(raw)
			? "pass"
			: ["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"].includes(raw)
				? "fail"
				: "pending";
		const url = c.detailsUrl ?? c.targetUrl;
		return {
			name: c.name ?? c.context ?? "Check",
			...(c.workflowName ? { workflow: c.workflowName } : {}),
			result,
			raw,
			...(url ? { url } : {}),
		};
	});
}

export function checkSummary(list: readonly CheckRow[]): string {
	const n = (r: CheckRow["result"]) => list.filter((c) => c.result === r).length;
	return (
		[
			[n("fail"), "failed"],
			[n("pending"), "pending"],
			[n("pass"), "passed"],
		] as const
	)
		.filter(([k]) => k)
		.map(([k, w]) => `${k} ${w}`)
		.join(", ");
}

/** GitHub's own links, plus "Closes #N" in the body (GitHub skips those when the base isn't the default branch). */
export function linkedIssues(i: Item, repo: string): { repo: string; number: number }[] {
	const out = new Map<string, { repo: string; number: number }>();
	for (const r of i.closingIssuesReferences ?? []) {
		const full = r.repository?.owner?.login ? `${r.repository.owner.login}/${r.repository.name}` : repo;
		out.set(`${full}#${r.number}`, { repo: full, number: r.number });
	}
	for (const m of (i.body ?? "").matchAll(/\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\s+([\w.-]+\/[\w.-]+)?#(\d+)/gi)) {
		const full = m[1] ?? repo;
		out.set(`${full}#${m[2]}`, { repo: full, number: Number(m[2]) });
	}
	return [...out.values()];
}

/** `gh pr diff`'s whole output, split by file (its b/ path). */
export function splitDiff(text: string): Record<string, string> {
	const files: Record<string, string> = {};
	for (const part of text.split(/^(?=diff --git )/m)) {
		const m = /^diff --git a\/.+? b\/(.+)$/m.exec(part);
		if (m?.[1]) files[m[1]] = part;
	}
	return files;
}

// ---- reviewers (details.js) ----

export type Reviewer = { readonly key: string; readonly name: string; readonly login?: string; readonly state: string; readonly team: boolean };

/** Everyone asked or who reviewed: their latest verdict, a re-request awaiting a fresh one. */
export function reviewers(detail: { readonly reviews?: readonly Review[]; readonly reviewRequests?: readonly User[] }): Reviewer[] {
	const people = new Map<string, Reviewer>();
	const reviews = [...(detail.reviews ?? [])].sort((a, b) => (a.submittedAt || "").localeCompare(b.submittedAt || ""));
	for (const review of reviews) {
		const name = review.author?.login;
		if (!name || review.state === "PENDING") continue;
		const key = `user:${name.toLowerCase()}`;
		const old = people.get(key);
		// A follow-up comment doesn't revoke an approval or a changes-requested review.
		if (review.state === "COMMENTED" && old && ["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(old.state)) continue;
		people.set(key, { key, name: `@${name}`, login: name, state: review.state, team: false });
	}
	for (const request of detail.reviewRequests ?? []) {
		const team = request.__typename === "Team" || Boolean(request.slug && !request.login);
		const name = team ? request.name || request.slug : request.login;
		if (!name) continue;
		const key = `${team ? "team" : "user"}:${(team ? request.slug || name : name).toLowerCase()}`;
		// Re-requested reviews are awaiting a fresh decision, not a current approval.
		people.set(key, { key, name: team ? `Team · ${name}` : `@${name}`, ...(team ? {} : { login: name }), state: "REQUESTED", team });
	}
	return [...people.values()].sort(
		(a, b) => Number(b.state === "APPROVED") - Number(a.state === "APPROVED") || a.name.localeCompare(b.name),
	);
}

export type Tone = "pass" | "fail" | "muted";

export function reviewStatus(state: string): { readonly label: string; readonly tone: Tone } {
	return (
		(
			{
				APPROVED: { label: "✓ Approved", tone: "pass" },
				CHANGES_REQUESTED: { label: "! Changes requested", tone: "fail" },
				DISMISSED: { label: "— Dismissed", tone: "muted" },
				COMMENTED: { label: "Commented", tone: "muted" },
				REQUESTED: { label: "○ Awaiting review", tone: "muted" },
			} as Record<string, { label: string; tone: Tone }>
		)[state] ?? { label: "○ Awaiting review", tone: "muted" }
	);
}
