// The PR radar (Herdr's issues mod, attention.js and dashboard.js): your open PRs and review requests for you or your
// teams across every repo, and the feedback on them you haven't seen. Bounded summaries, not full comment histories; no
// notification writes or organisation-wide crawl. Pure but for the `gh` it is given.

import { type Gh, ghJson } from "./gh.ts";

/** GitHub's aggregate for the current PR head. */
export const ciFields = "ciCommit: commits(last:1) { nodes { commit { statusCheckRollup { state } } } }";

export const activityFields = `comments(last:5) { pageInfo { hasPreviousPage } nodes { id updatedAt author { login } } }
  reviews(last:5) { pageInfo { hasPreviousPage } nodes { id submittedAt state author { login } comments(last:5) { pageInfo { hasPreviousPage } nodes { id updatedAt author { login } } } } }`;

export const prFields = `number title url updatedAt isDraft author { login } repository { nameWithOwner } ${ciFields} ${activityFields}`;

type Login = { readonly login?: string } | null | undefined;
type Paged<T> = { readonly pageInfo?: { readonly hasPreviousPage?: boolean }; readonly nodes?: readonly T[] };
type Comment = { readonly id: string; readonly updatedAt: string; readonly author: Login };
type Review = {
	readonly id: string;
	readonly submittedAt: string | null;
	readonly state: string;
	readonly author: Login;
	readonly comments?: Paged<Comment>;
};

/** A PR as the radar fetches it. */
export type RadarPR = {
	readonly number: number;
	readonly title: string;
	readonly url: string;
	readonly updatedAt: string;
	readonly isDraft: boolean;
	readonly author: Login;
	readonly repository: { readonly nameWithOwner: string };
	readonly ciCommit?: {
		readonly nodes?: readonly { readonly commit?: { readonly statusCheckRollup: { readonly state?: string } | null } }[];
	};
	readonly comments?: Paged<Comment>;
	readonly reviews?: Paged<Review>;
	/** Why it is on the radar: "Your PR", "Your review requested", "Team · org/slug". */
	readonly assignments?: readonly string[];
};

export type FeedbackEvent = {
	readonly id?: string;
	readonly at: string;
	readonly label: string;
	readonly who: string;
	readonly tone: string;
};
export type Feedback = FeedbackEvent & { readonly events: readonly FeedbackEvent[]; readonly limited: boolean };

/** A viewer's attention state: seen feedback by PR, dismissals at an update, removals, and pending unseen feedback. */
export type Attention = {
	readonly seen: Readonly<Record<string, string>>;
	readonly dismissed: Readonly<Record<string, string>>;
	readonly unfollowed?: Readonly<Record<string, boolean>>;
	readonly pending?: Readonly<Record<string, Feedback | FeedbackEvent>>;
};
export const NO_ATTENTION: Attention = { seen: {}, dismissed: {} };

export const prKey = (pr: { repository: { nameWithOwner: string }; number: number }): string =>
	`${pr.repository.nameWithOwner.toLowerCase()}#${pr.number}`;

export const dashboardHidden = (pr: RadarPR, state: Attention = NO_ATTENTION): boolean =>
	Boolean(state.unfollowed?.[prKey(pr)] || state.dismissed?.[prKey(pr)] === pr.updatedAt);

export function dismissPR(pr: RadarPR, state: Attention): Attention {
	return { ...state, dismissed: { ...state.dismissed, [prKey(pr)]: pr.updatedAt } };
}

/** Remove, or Restore one hidden. */
export function togglePR(pr: RadarPR, state: Attention): Attention {
	const key = prKey(pr);
	const unfollowed = { ...state.unfollowed };
	const dismissed = { ...state.dismissed };
	if (dashboardHidden(pr, state)) {
		delete unfollowed[key];
		delete dismissed[key];
	} else unfollowed[key] = true;
	return { ...state, unfollowed, dismissed };
}

const isComment = (event: FeedbackEvent) => ["New comment", "Review comment"].includes(event.label);
const eventKey = (event: FeedbackEvent) => event.id || `${event.label}:${event.who.toLowerCase()}:${event.at}`;

function feedbackEvents(pr: RadarPR, viewer: string): FeedbackEvent[] {
	if (!viewer) return [];
	const other = (author: Login) => Boolean(author?.login && author.login.toLowerCase() !== viewer.toLowerCase());
	const events: FeedbackEvent[] = [];
	for (const comment of pr.comments?.nodes ?? [])
		if (other(comment.author) && comment.updatedAt)
			events.push({ id: comment.id, at: comment.updatedAt, label: "New comment", who: comment.author!.login!, tone: "blue" });
	for (const review of pr.reviews?.nodes ?? []) {
		if (other(review.author) && review.submittedAt && review.state !== "PENDING")
			events.push({
				id: review.id,
				at: review.submittedAt,
				who: review.author!.login!,
				label:
					review.state === "APPROVED"
						? "Approved"
						: review.state === "CHANGES_REQUESTED"
							? "Changes requested"
							: "New review",
				tone: review.state === "APPROVED" ? "green" : review.state === "CHANGES_REQUESTED" ? "orange" : "purple",
			});
		for (const comment of review.comments?.nodes ?? [])
			if (other(comment.author) && comment.updatedAt)
				events.push({
					id: comment.id,
					at: comment.updatedAt,
					label: "Review comment",
					who: comment.author!.login!,
					tone: "blue",
				});
	}
	return events.sort((a, b) => b.at.localeCompare(a.at));
}

/** The feedback on `pr` that `viewer` hasn't seen: kept pending ones and newly loaded ones, newest first. */
export function unseenFeedback(
	pr: RadarPR,
	viewer: string,
	seen: Attention["seen"] = {},
	pending: NonNullable<Attention["pending"]> = {},
): Feedback | null {
	if (!viewer) return null;
	const loaded = feedbackEvents(pr, viewer);
	const saved = pending[prKey(pr)];
	const events = new Map<string, FeedbackEvent>();
	let legacyLimited = false;
	const savedEvents: readonly FeedbackEvent[] =
		saved === undefined ? [] : "events" in saved && Array.isArray(saved.events) ? saved.events : [saved];
	for (const raw of [...savedEvents, ...loaded]) {
		const { at, label, who, tone } = raw;
		if (!who || !at || at <= (seen[prKey(pr)] || "")) continue;
		const match =
			!raw.id && loaded.find((e) => e.label === label && e.who.toLowerCase() === who.toLowerCase() && e.at === at);
		// Without an old id an edited comment can't be told from a new one by the same person: coalesce, never invent.
		const newer =
			!raw.id &&
			!match &&
			loaded.find((e) => e.label === label && e.who.toLowerCase() === who.toLowerCase() && e.at > at);
		if (newer) legacyLimited = true;
		const id = raw.id || (match ? match.id : undefined) || (newer ? newer.id : undefined);
		const event: FeedbackEvent = { id, at, label, who, tone };
		const key = eventKey(event);
		const old = events.get(key);
		if (!old || at >= old.at) events.set(key, event);
	}
	const unseen = [...events.values()].sort((a, b) => b.at.localeCompare(a.at));
	const first = unseen[0];
	if (first === undefined) return null;
	const limited = Boolean(
		legacyLimited ||
			(saved && "limited" in saved && saved.limited) ||
			unseen.length > 200 ||
			pr.comments?.pageInfo?.hasPreviousPage ||
			pr.reviews?.pageInfo?.hasPreviousPage ||
			pr.reviews?.nodes?.some((r) => r.comments?.pageInfo?.hasPreviousPage),
	);
	return { ...first, events: unseen.slice(0, 200), limited };
}

export function feedbackSummary(event: Feedback | null): { label: string; people: string; comments: string } {
	if (!event) return { label: "", people: "", comments: "" };
	const comments = (event.events || [event]).filter(isComment);
	const names = [...new Map(comments.map((e) => [e.who.toLowerCase(), e.who])).values()];
	const people =
		names
			.slice(0, 3)
			.map((name) => `@${name}`)
			.join(", ") + (names.length > 3 ? ` +${names.length - 3} others` : "");
	const count = comments.length;
	const label = count
		? `${count}${event.limited ? "+" : ""} new comment${count === 1 && !event.limited ? "" : "s"}`
		: "";
	return {
		label: isComment(event) ? label : event.label,
		people: isComment(event) ? people : `@${event.who}`,
		comments: !isComment(event) && count ? `${people} · ${label}` : "",
	};
}

export function feedbackTooltip(event: Feedback | null): string {
	if (!event) return "";
	const summary = feedbackSummary(event);
	return [`${summary.people} · ${summary.label}`, summary.comments].filter(Boolean).join("\n");
}

/** Keeps observed unseen feedback even when later summaries roll it out of their window: only a detail read clears it. */
export function trackFeedback(rows: readonly RadarPR[], viewer: string, state: Attention): Attention {
	const pending = { ...state.pending };
	for (const pr of rows) {
		if (!viewer) continue;
		const event = unseenFeedback(pr, viewer, state.seen, pending);
		if (event) pending[prKey(pr)] = event;
	}
	return { ...state, pending };
}

/** The viewer read `repo#number`'s thread up to `at`: its feedback until then is seen. */
export function acknowledge(state: Attention, repo: string, number: number, at: string): Attention {
	const key = `${repo.toLowerCase()}#${number}`;
	const pending = { ...state.pending };
	const kept = pending[key];
	if (kept && kept.at <= at) delete pending[key];
	const seenAt = at > (state.seen?.[key] || "") ? at : state.seen[key]!;
	return { ...state, pending, seen: { ...state.seen, [key]: seenAt } };
}

/** How many PRs on the radar have feedback the viewer hasn't seen (the GitHub button's count). */
export function unseenCount(rows: readonly RadarPR[], viewer: string, state: Attention): number {
	return rows.filter(
		(pr) => !dashboardHidden(pr, state) && unseenFeedback(pr, viewer, state.seen, state.pending) !== null,
	).length;
}

export type Radar = { readonly viewer: string; readonly rows: readonly RadarPR[]; readonly warning: string };

/** Your open PRs and review requests for you or your teams (at most 20 teams, 25 PRs per search). */
export async function radar(gh: Gh, current: () => boolean = () => true): Promise<Radar | null> {
	const warnings: string[] = [];
	const teams: string[] = [];
	try {
		const result = await ghJson<{ organization: { login: string }; slug: string }[]>(gh, ["api", "user/teams?per_page=21"]);
		if (!Array.isArray(result)) throw new Error("GitHub returned no team list");
		teams.push(...result.slice(0, 20).map((t) => `${t.organization.login}/${t.slug}`));
		if (result.length > 20) warnings.push("Showing assignments for the first 20 teams only.");
	} catch (e) {
		warnings.push(`Team assignments unavailable (check GitHub read:org access): ${(e as Error).message || e}`);
	}
	if (!current()) return null;
	const searches = [
		{ query: "is:pr is:open author:@me", label: "Your PR" },
		{ query: "is:pr is:open review-requested:@me", label: "Your review requested" },
		...teams.map((team) => ({ query: `is:pr is:open team-review-requested:${team}`, label: `Team · ${team}` })),
	];
	const rows = new Map<string, RadarPR>();
	let viewer = "";
	let limited = false;
	for (let start = 0; start < searches.length && current(); start += 6) {
		const batch = searches.slice(start, start + 6);
		try {
			const query = `query { viewer { login } ${batch
				.map(
					(s, i) => `s${i}: search(type:ISSUE,first:25,query:${JSON.stringify(`${s.query} sort:updated-desc`)}) {
        pageInfo { hasNextPage } nodes { ... on PullRequest { ${prFields} } }
      }`,
				)
				.join(" ")} }`;
			type Answer = {
				data?: Record<string, { pageInfo?: { hasNextPage?: boolean }; nodes?: RadarPR[] } | undefined> & {
					viewer?: { login: string };
				};
				errors?: { message: string }[];
			};
			const response = await ghJson<Answer>(gh, ["api", "graphql", "-f", `query=${query}`], true);
			if (!current()) return null;
			const data = response.data;
			if (!data?.viewer) throw new Error("GitHub returned no viewer");
			viewer = data.viewer.login;
			for (const error of response.errors ?? []) warnings.push(error.message);
			batch.forEach((s, i) => {
				const connection = data[`s${i}`] as { pageInfo?: { hasNextPage?: boolean }; nodes?: RadarPR[] } | undefined;
				if (!connection) {
					warnings.push(`${s.label}: search unavailable`);
					return;
				}
				limited ||= Boolean(connection.pageInfo?.hasNextPage);
				for (const pr of connection.nodes ?? []) {
					if (!pr?.repository || !pr.number) continue;
					const key = prKey(pr);
					const old = rows.get(key);
					rows.set(key, { ...pr, assignments: [...new Set([...(old?.assignments ?? []), s.label])] });
				}
			});
		} catch (e) {
			warnings.push(String((e as Error).message || e));
		}
	}
	if (!current()) return null;
	if (!viewer) throw new Error(warnings.join("; ") || "Dashboard unavailable");
	if (limited)
		warnings.push(
			"Showing the 25 most recently updated PRs per discovery search (your PRs or review assignments). More may exist on GitHub.",
		);
	return {
		viewer,
		rows: [...rows.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
		warning: [...new Set(warnings)].join("\n"),
	};
}

export type CI = { readonly state: string; readonly label: string; readonly tone: "pass" | "fail" | "pending" | "muted" };

/** A list card's CI: GitHub's rollup for the latest head commit; missing data is unknown, never green. */
export function prCIStatus(pr: RadarPR): CI {
	const commit = pr.ciCommit?.nodes?.[0]?.commit;
	if (commit?.statusCheckRollup === null) return { state: "none", label: "No CI checks", tone: "muted" };
	const state = commit?.statusCheckRollup?.state;
	if (state === "SUCCESS") return { state: "passed", label: "CI passed", tone: "pass" };
	if (state === "FAILURE" || state === "ERROR") return { state: "failed", label: "CI failed", tone: "fail" };
	if (state === "PENDING" || state === "EXPECTED") return { state: "building", label: "CI building", tone: "pending" };
	return { state: "unknown", label: "CI status unavailable", tone: "muted" };
}
