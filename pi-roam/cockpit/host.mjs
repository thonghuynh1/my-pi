// A process of its own: code-viewer's projections cockpit for every repo asked for, on one address of this computer.
// It runs code-viewer's own server code (from the checkout in argv) under one listener, so Pi's page allows one origin.
// A page names its repo and plan in its address (`/projections?at=<key>&plan=<id>`); what it then fetches names that
// page (`Referer`). Its stdin is its lifeline and how Pi names repos: a line `{ key, root }` each; at its end it goes.

import { createServer } from "node:http";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";

const [checkout, ...ports] = process.argv.slice(2);
const load = (name) => import(pathToFileURL(join(checkout, "app/modules/projections/lib/server", `${name}.ts`)).href);
const [{ routeProjectionRequest }, { createProjectionsHub }, scan, { readIndicateReport }] = await Promise.all([
	load("routes"),
	load("watch"),
	load("scan"),
	load("cover-indicate"),
]);
const webDir = join(checkout, "dist/web");
/** By key: a repo's root and the hub telling its pages of changes. */
const repos = new Map();

/** What code-viewer reads of the plans under `roots`: decisions, tests, feedback and wires. */
async function read(roots) {
	const { byId, items } = await scan.scanPlanSpecs(roots);
	return Promise.all(
		items.map(async (item) => {
			const { specPath, coveragePath } = byId.get(item.id);
			const [report, coverage] = await Promise.all([
				readIndicateReport({ dirPath: join(specPath, "..") }),
				scan.readJsonFile(coveragePath),
			]);
			const scenarios = report?.scenarios ?? [];
			const wires = coverage?.summary;
			return {
				id: item.id,
				title: item.title,
				feature: item.feature,
				folder: join(specPath, ".."),
				decisions: { waiting: item.openDecisions, total: item.totalDecisions },
				tests: {
					passed: scenarios.filter(({ status }) => status === "passed").length,
					failed: scenarios.filter(({ status }) => status === "failed").length,
					total: scenarios.length,
				},
				feedback: {
					open: report?.openTotal ?? 0,
					blockers: report?.openBlockers ?? 0,
					fixed: report?.fixedTotal ?? 0,
				},
				wires:
					wires === undefined
						? { known: false, wired: 0, total: 0 }
						: {
								known: true,
								wired: wires.wiresWired,
								total: wires.wiresWired + wires.wiresIsland + wires.wiresBroken,
							},
			};
		}),
	);
}

/** The plans under `roots` as code-viewer lists them, `plan` first: a page opens the first one. */
async function index(roots, plan) {
	const { items, scanMs } = await scan.scanPlanSpecs(roots);
	return { items: [...items.filter(({ id }) => id === plan), ...items.filter(({ id }) => id !== plan)], scanMs };
}

const reply = (response) => ({
	openSse: () => {
		response.writeHead(200, { "cache-control": "no-cache", "content-type": "text/event-stream; charset=utf-8" });
		return {
			end: () => response.end(),
			onClose: (listener) => response.on("close", listener),
			write: (chunk) => response.write(chunk),
		};
	},
	sendBody: (status, type, body) => response.writeHead(status, { "content-type": type }).end(body),
	sendJson: (status, data) =>
		response.writeHead(status, { "content-type": "application/json; charset=utf-8" }).end(JSON.stringify(data)),
	sendNoContent: () => response.writeHead(204).end(),
});

let origin = "";
const server = createServer(async (request, response) => {
	const to = reply(response);
	try {
		// This computer's pages by this very address only: no name pointed here, no other site's page writing.
		const from = request.headers.origin;
		if (`http://${request.headers.host}` !== origin || (from !== undefined && from !== origin))
			return to.sendJson(403, { error: "Forbidden" });
		const url = new URL(request.url, origin);
		const page = url.searchParams.has("at") ? url : new URL(request.headers.referer ?? origin);
		const repo = repos.get(page.searchParams.get("at"));
		if (repo !== undefined || url.pathname.startsWith("/assets/") || url.pathname === "/favicon.ico") {
			if (url.pathname === "/cockpit/summary") return to.sendJson(200, await read(repo.roots));
			if (url.pathname === "/api/plans/index")
				return to.sendJson(200, await index(repo.roots, page.searchParams.get("plan")));
			const context = {
				roots: repo === undefined ? [] : repo.roots,
				hub: repo?.hub,
				webDir,
			};
			const readBody = async () => {
				const chunks = [];
				for await (const chunk of request) chunks.push(chunk);
				return Buffer.concat(chunks).toString("utf8");
			};
			return await routeProjectionRequest({ method: request.method, pathname: url.pathname, readBody }, context, to);
		}
		to.sendJson(404, { error: "Unknown repo" });
	} catch (error) {
		if (!response.headersSent) to.sendJson(500, { error: String(error?.message ?? error) });
	}
});

const listen = (port) =>
	new Promise((done) => {
		const failed = () => done(false);
		server.once("error", failed);
		server.listen(port, "127.0.0.1", () => {
			server.off("error", failed);
			done(true);
		});
	});
for (const port of ports.map(Number)) {
	if (!(await listen(port))) continue;
	origin = `http://127.0.0.1:${port}`;
	break;
}
if (origin === "") {
	console.error(`none of the ports ${ports.join(", ")} is free`);
	process.exit(1);
}

const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
	const { key, root, roots } = JSON.parse(line);
	const list = Array.isArray(roots) ? roots : [root];
	if (!repos.has(key)) repos.set(key, { roots: list, hub: createProjectionsHub(list) });
	console.log(JSON.stringify({ key }));
});
lines.on("close", () => process.exit(0));
console.log(JSON.stringify({ origin }));
