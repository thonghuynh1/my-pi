// The GitHub modal route's piece of the address: its tab, and the issue or PR open in it, so a reload or a copied link
// opens the same thing: `?modal=tp.github.github/prs/item/owner/name/pr/12`.

import type { RouteShape } from "@earendil-works/pi-roam/v1/web";
import { githubPlugin } from "../plugin.ts";

export const GitHubModalRoute = githubPlugin.modalRoute("github");

export const TABS = ["dashboard", "issues", "prs", "reviews"] as const;
export type Tab = (typeof TABS)[number];

/** An issue or PR, by its repo (`owner/name`) and number. */
export type ItemRef = { readonly repo: string; readonly number: number; readonly pr: boolean };

export type GitHubRoute = { readonly tab: Tab; readonly item?: ItemRef };

const NAME = /^[\w.-]+$/;

export const githubRoute: RouteShape<GitHubRoute> = {
	parse: (segments) => {
		const [tab, item, owner, name, kind, number, ...rest] = segments;
		if (tab === undefined) return { value: { tab: "dashboard" }, inner: [] };
		const known = TABS.find((each) => each === tab);
		if (known === undefined) return undefined;
		if (item === undefined) return { value: { tab: known }, inner: [] };
		if (
			item !== "item" ||
			owner === undefined ||
			name === undefined ||
			!NAME.test(owner) ||
			!NAME.test(name) ||
			(kind !== "pr" && kind !== "issue") ||
			number === undefined ||
			!/^\d{1,9}$/.test(number)
		)
			return undefined;
		return {
			value: { tab: known, item: { repo: `${owner}/${name}`, number: Number(number), pr: kind === "pr" } },
			inner: rest,
		};
	},
	format: ({ tab, item }) =>
		item === undefined
			? [tab]
			: [tab, "item", ...item.repo.split("/"), item.pr ? "pr" : "issue", String(item.number)],
};
