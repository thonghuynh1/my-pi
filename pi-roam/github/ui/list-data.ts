// The Issues and PRs lists' data (Herdr's issues mod, main.js and cache.js): the default queries, the fields asked, the
// disk cache's ages, the conditional "has the repo changed?" probe and the Filters' query edits.

import type { GhResult } from "../core/gh.ts";

/** One row of `gh issue list` / `gh pr list --json`. */
export type ListItem = {
	readonly number: number;
	readonly title: string;
	readonly author?: { readonly login: string } | null;
	readonly state: string;
	readonly stateReason?: string | null;
	readonly isDraft?: boolean;
	readonly labels?: readonly { readonly name: string; readonly color?: string }[];
	readonly assignees?: readonly { readonly login: string }[];
	readonly updatedAt: string;
	readonly url: string;
	readonly headRefName?: string;
};

/** A cached list: when it was known to be current, the probe's ETag then, its rows. */
export type ListEntry = { readonly at: number; readonly etag: string | null; readonly items: readonly ListItem[] };

export const PAGE = 25;
export const LIMIT = 200;
/** How often an open list checks again. */
export const SYNC = 60_000;
// Within FRESH nothing is asked; after it, a conditional request (free when unchanged) decides; past MAX_AGE the list
// is fetched anyway.
export const FRESH = 60_000;
export const MAX_AGE = 15 * 60_000;

export const defaultQuery = (pr: boolean): string => (pr ? "is:pr is:open" : "is:issue is:open");

export const fieldsFor = (pr: boolean): string =>
	pr
		? "number,title,author,state,isDraft,labels,assignees,updatedAt,url,headRefName"
		: "number,title,author,state,stateReason,labels,assignees,updatedAt,url";

/** How old a cached entry is (ms), Infinity when there is none. */
export const age = (entry: ListEntry | null | undefined): number => (entry?.at ? Date.now() - entry.at : Number.POSITIVE_INFINITY);

/**
 * Has anything in the repo changed since `etag`? GitHub's newest-updated issue (PRs count) asked conditionally: a 304
 * doesn't count against the rate limit. `changed` is true when unsure.
 */
export async function repoChanged(
	gh: (args: readonly string[]) => Promise<GhResult>,
	repo: string,
	etag: string | null,
): Promise<{ readonly changed: boolean; readonly etag: string | null }> {
	const args = ["api", "-i", `repos/${repo}/issues?state=all&sort=updated&direction=desc&per_page=1`];
	if (etag) args.splice(2, 0, "-H", `If-None-Match: ${etag}`);
	// gh fails on a 304, but its headers are still in stdout.
	const r = await gh(args).catch(() => null);
	const out = r?.stdout ?? "";
	if (/^HTTP\/[\d.]+ 304/m.test(out)) return { changed: false, etag };
	const tag = /^etag:\s*(.+?)\s*$/im.exec(out)?.[1] ?? null;
	return { changed: true, etag: tag };
}

/** One Filters entry: the query it writes, whether it is on now. */
export type FilterChoice = { readonly label: string; readonly check: boolean; readonly query: string; readonly hint?: string };

const squash = (s: string): string => s.replace(/\s+/g, " ").trim();

/** The Filters menu: GitHub search qualifiers written into the query `q`. */
export function filterChoices(q: string, pr: boolean): FilterChoice[] {
	const toggle = (token: string) => (q.includes(token) ? squash(q.replace(token, "")) : `${q} ${token}`);
	const state = (s: string) => squash(`${q.replace(/\bis:(open|closed|merged)\b/g, "")} ${s}`);
	const sort = (s: string) => `${squash(q.replace(/\bsort:\S+/g, ""))} sort:${s}`;
	return [
		{ label: "Open", check: /\bis:open\b/.test(q), query: state("is:open") },
		{ label: "Closed", check: /\bis:closed\b/.test(q), query: state("is:closed") },
		...(pr ? [{ label: "Merged", check: /\bis:merged\b/.test(q), query: state("is:merged") }] : []),
		{ label: "Assigned to me", check: q.includes("assignee:@me"), query: toggle("assignee:@me") },
		{ label: "Created by me", check: q.includes("author:@me"), query: toggle("author:@me") },
		{ label: "No assignee", check: q.includes("no:assignee"), query: toggle("no:assignee") },
		{ label: "Recently updated", check: /sort:updated-desc/.test(q) || !/sort:/.test(q), query: sort("updated-desc") },
		{ label: "Newest", check: /sort:created-desc/.test(q), query: sort("created-desc") },
		{ label: "Most commented", check: /sort:comments-desc/.test(q), query: sort("comments-desc") },
		{ label: "Reset", check: false, query: defaultQuery(pr), hint: defaultQuery(pr) },
	];
}
