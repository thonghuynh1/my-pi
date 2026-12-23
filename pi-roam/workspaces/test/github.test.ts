// What GitHub is asked for, and its answer as the sidebar's rows.
import assert from "node:assert/strict";
import { it } from "node:test";
import { pullsOf, searchesOf } from "../github.ts";

const node = (more: object, state: string | null = null) => ({
	url: "https://github.com/acme/shop/pull/7",
	title: "Fix the basket",
	number: 7,
	isDraft: false,
	reviewDecision: null,
	repository: { nameWithOwner: "acme/shop" },
	commits: { nodes: [{ commit: { statusCheckRollup: state === null ? null : { state } } }] },
	...more,
});

it("limits the search to the owner, where there is one", () => {
	assert.match(searchesOf("acme").review, /user:acme review-requested:@me$/);
	assert.doesNotMatch(searchesOf("").mine, /user:/);
});

it("reads checks and reviews, and links only to a web page", () => {
	const { review, mine, reviewCount } = pullsOf({
		data: {
			review: { issueCount: 12, nodes: [node({ reviewDecision: "APPROVED" }, "SUCCESS")] },
			mine: {
				issueCount: 3,
				nodes: [
					node({ reviewDecision: "CHANGES_REQUESTED" }, "FAILURE"),
					node({ url: "javascript:alert(1)" }, "PENDING"),
					node({ commits: { nodes: [] } }),
				],
			},
		},
	});
	assert.equal(reviewCount, 12);
	assert.deepEqual([review[0]?.checks, review[0]?.review], ["passed", "approved"]);
	assert.deepEqual(
		mine.map((pull) => [pull.checks, pull.review]),
		[
			["failed", "changes"],
			["pending", "none"],
			["none", "none"],
		],
	);
	assert.equal(mine[1]?.url, "https://github.com/pulls");
});
