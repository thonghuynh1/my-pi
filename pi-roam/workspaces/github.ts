// The signed-in account's pull requests, read with GitHub's own command line: its sign-in is the one used, and Pi
// keeps no token.

import { execFile } from "node:child_process";
import type { Failure, Pull, Pulls, PullsAnswer } from "./contract.ts";

const FIELDS = `issueCount nodes { ... on PullRequest {
	url title number isDraft reviewDecision repository { nameWithOwner }
	commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
} }`;
const QUERY = `query($review: String!, $mine: String!) {
	review: search(query: $review, type: ISSUE, first: 10) { ${FIELDS} }
	mine: search(query: $mine, type: ISSUE, first: 10) { ${FIELDS} }
}`;

/** What GitHub is asked for: open ones in repositories not archived, of `owner` where it names one. */
export function searchesOf(owner: string): { readonly review: string; readonly mine: string } {
	const open = `is:pr is:open archived:false sort:updated-desc${owner === "" ? "" : ` user:${owner}`}`;
	return { review: `${open} review-requested:@me`, mine: `${open} author:@me` };
}

/** Reads them for `owner`; never rejects. */
export function readPulls(owner: string): Promise<PullsAnswer> {
	const { review, mine } = searchesOf(owner);
	const args = ["api", "graphql", "-f", `query=${QUERY}`, "-f", `review=${review}`, "-f", `mine=${mine}`];
	return new Promise((resolve) => {
		const fail = (reason: Failure) => resolve({ kind: "failed", reason });
		execFile("gh", args, { timeout: 20_000, windowsHide: true, maxBuffer: 4_000_000 }, (error, stdout, stderr) => {
			if (error !== null) {
				const signedOut = /gh auth login|HTTP 401/.test(stderr);
				fail(error.code === "ENOENT" ? "missing" : signedOut ? "signed-out" : "failed");
				return;
			}
			try {
				resolve({ kind: "ready", pulls: pullsOf(JSON.parse(stdout)) });
			} catch {
				fail("failed");
			}
		});
	});
}

type Node = {
	readonly url: string;
	readonly title: string;
	readonly number: number;
	readonly isDraft: boolean;
	readonly reviewDecision: string | null;
	readonly repository: { readonly nameWithOwner: string };
	readonly commits: {
		readonly nodes: readonly { readonly commit: { readonly statusCheckRollup: { readonly state: string } | null } }[];
	};
};
type Found = { readonly issueCount: number; readonly nodes: readonly Node[] };

/** GitHub's answer as `Pulls`. */
export function pullsOf(answer: { readonly data: { readonly review: Found; readonly mine: Found } }): Pulls {
	const { review, mine } = answer.data;
	return {
		review: review.nodes.map(pullOf),
		reviewCount: review.issueCount,
		mine: mine.nodes.map(pullOf),
		mineCount: mine.issueCount,
	};
}

function pullOf(node: Node): Pull {
	const state = node.commits.nodes[0]?.commit.statusCheckRollup?.state;
	return {
		// Only GitHub's pages: the address becomes a link.
		url: node.url.startsWith("https://") ? node.url : "https://github.com/pulls",
		title: node.title,
		repository: node.repository.nameWithOwner,
		number: node.number,
		draft: node.isDraft,
		checks:
			state === undefined
				? "none"
				: state === "SUCCESS"
					? "passed"
					: state === "FAILURE" || state === "ERROR"
						? "failed"
						: "pending",
		review:
			node.reviewDecision === "APPROVED"
				? "approved"
				: node.reviewDecision === "CHANGES_REQUESTED"
					? "changes"
					: "none",
	};
}
