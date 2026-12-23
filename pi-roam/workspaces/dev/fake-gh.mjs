// The preview's GitHub: loaded into every Node the preview starts, it answers only for the one named gh.
import { basename } from "node:path";

if (basename(process.execPath).startsWith("gh")) {
	const pull = (number, title, repository, more = {}, state = "SUCCESS") => ({
		url: `https://github.com/acme/${repository}/pull/${number}`,
		title,
		number,
		isDraft: false,
		reviewDecision: null,
		repository: { nameWithOwner: `acme/${repository}` },
		commits: { nodes: [{ commit: { statusCheckRollup: { state } } }] },
		...more,
	});
	const review = [
		pull(412, "Add VAT to the checkout summary for business customers", "client-shop"),
		pull(88, "Upgrade Optimizely", "client-portal", {}, "PENDING"),
	];
	const mine = [
		pull(409, "Fix the basket total", "client-shop", { reviewDecision: "APPROVED" }),
		pull(84, "Portal login redirect", "client-portal", {}, "FAILURE"),
		pull(80, "Try the new editor", "client-portal", { isDraft: true }),
	];
	const data = { review: { issueCount: 2, nodes: review }, mine: { issueCount: 3, nodes: mine } };
	process.stdout.write(JSON.stringify({ data }), () => process.exit(0));
	await new Promise(() => {});
}
