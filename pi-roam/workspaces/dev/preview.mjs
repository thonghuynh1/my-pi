// A throwaway Pi with sample projects and sessions, the plugin loaded, its sidebar photographed beside the Orca sidebar's look, GitHub played by fake-gh.mjs, in Edge (or
// PREVIEW_CHANNEL). Usage: node --import @earendil-works/pi-roam/v1/testing/register --import ./dev/junctions.mjs
// dev/preview.mjs <shots folder>. Playwright comes from my-pi.
import { cp, mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as ctx, SIGN_IN_STORAGE } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { DocumentKind } from "@earendil-works/pi-roam/v1/markdown-documents";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { owner, testServer, thingsStore } from "@earendil-works/pi-roam/v1/testing";

import { WorkspaceKind } from "../contract.ts";

const { chromium } = createRequire(import.meta.url)(
	process.env.PREVIEW_PLAYWRIGHT ?? "../../../node_modules/playwright-core",
);
const root = fileURLToPath(new URL("../", import.meta.url));
const shots = process.argv[2] ?? "shots";
// A copy without node_modules: the built-in plugins in the dev dependency would count as plugins inside this one.
const copies = await mkdtemp(join(tmpdir(), "workspaces-"));
const copy = join(copies, "workspaces");
const left = new Set(["node_modules", "dev", "test"]);
await cp(root, copy, { recursive: true, filter: (path) => !left.has(basename(path)) });
const orca = join(copies, "orca-sidebar");
await cp(join(root, "../orca-sidebar"), orca, { recursive: true, filter: (path) => !left.has(basename(path)) });
// GitHub's command line is a copy of Node that fake-gh.mjs answers for, first on the PATH.
const bin = join(copies, "bin");
await cp(process.execPath, join(bin, process.platform === "win32" ? "gh.exe" : "gh"));
process.env.PATH = `${bin}${delimiter}${process.env.PATH}`;
process.env.NODE_OPTIONS = `--import ${new URL("./fake-gh.mjs", import.meta.url)}`;
const server = await testServer({ plugins: [copy, orca] }, ctx);
let browser;
try {
	const me = await owner(server, ctx);
	const by = { kind: "person", person: me.person };
	const things = await thingsStore(server.host, ctx);
	const minutes = (n) => Date.now() - n * 60_000;
	const make = async (workspace, kind, name, input) => {
		const made = await things.makeWorkspace({ workspace, kind, name, input, by }, ctx);
		return made.workspace ?? made;
	};
	const project = (place, name) => make(place, Project.name, name, { folder: server.home });
	const session = async (place, name, ago, attention = "none", summary = {}) => {
		const id = await make(place, SessionWorkspace.name, name, {});
		await things.setFacts(
			{
				row: id,
				kind: SessionWorkspace.name,
				touchedAt: minutes(ago),
				attention,
				summary: { run: "idle", busy: 0, answeredAt: 0, main: "1", ...summary },
			},
			ctx,
		);
		return id;
	};
	const workspace = (name, input) => make(things.pi, WorkspaceKind.name, name, input);
	const home = await workspace("Home", {});
	const work = await workspace("Work", { pullRequests: { owner: "acme" } });
	const myPi = await project(home, "my-pi");
	const tstack = await project(home, "tstack");
	const shop = await project(work, "client-shop");
	await project(work, "client-portal");
	// Something its sessions get from Work: moving out of it asks.
	await things.make({ workspace: work, kind: DocumentKind.name, name: "Client rules", input: {}, by }, ctx);
	const loose = await project(things.pi, "loose-project");
	const homeSession = await session(myPi, "Build the sidebar", 2);
	await session(tstack, "Fleet history", 60);
	const workSession = await session(shop, "Fix the basket", 5);
	await session(work, "Weekly notes", 90);

	const issued = await server.host.root(
		async (c) =>
			(await c.get(SignIns, {})).issue(
				{
					person: me.person,
					name: me.name,
					provider: "test",
					subject: me.person,
					label: "preview",
					kind: "browser",
				},
				c,
			),
		ctx,
	);
	browser = await chromium.launch({ channel: process.env.PREVIEW_CHANNEL ?? "msedge" });
	const page = await browser.newPage({
		viewport: { width: 1100, height: 820 },
		deviceScaleFactor: 1.5,
		colorScheme: process.env.PREVIEW_SCHEME ?? "light",
	});
	const errors = [];
	page.on("pageerror", (error) => errors.push(String(error)));
	page.on("console", (line) => line.type() === "error" && errors.push(line.text()));
	const origin = `http://127.0.0.1:${server.port}`;
	await page.goto(`${origin}/_pi-roam/signed-in`);
	await page.evaluate(([key, token]) => localStorage.setItem(key, token), [SIGN_IN_STORAGE, issued.token]);
	const shot = async (name) => {
		await page.waitForTimeout(500);
		await page.screenshot({ path: `${shots}/${name}.png` });
		console.log("shot", name);
	};
	const at = async (path) => {
		await page.goto(`${origin}/w/${[things.pi, ...path].join("/")}`);
		await page.waitForSelector("[data-coding-rail]", { timeout: 60_000 });
		await page.waitForTimeout(2500);
	};
	const pulls = () => page.locator("[data-workspaces-pulls]").count();
	await at([work, shop, workSession]);
	await shot("1-work-session");
	console.log("pulls in a work session:", await pulls());
	await at([home, myPi, homeSession]);
	await shot("2-home-session");
	console.log("pulls in a home session:", await pulls());
	await at([work]);
	await shot("3-work");
	console.log("pulls at Work:", await pulls());
	await at([work, shop]);
	console.log("pulls in a work project:", await pulls());
	await at([]);
	console.log("pulls at the root:", await pulls());
	const row = (id) => page.locator(`[data-coding-rail] [data-coding-row="${id}"]`);
	const parentOf = async (id) =>
		await row(id).evaluate((element) => element.closest("[data-coding-level]").dataset.codingLevel);
	const names = new Map([
		[things.pi, "the top"],
		[home, "Home"],
		[work, "Work"],
	]);
	const box = await row(loose).boundingBox();
	const onto = await row(home).boundingBox();
	await page.mouse.move(box.x + 30, box.y + 10);
	await page.mouse.down();
	await page.mouse.move(box.x + 40, box.y - 10, { steps: 4 });
	await page.mouse.move(onto.x + 30, onto.y + 10, { steps: 4 });
	await shot("7-dragging");
	await page.mouse.up();
	await page.waitForTimeout(2000);
	await shot("8-dropped");
	console.log("dragged into:", names.get(await parentOf(loose)));
	await row(loose).dragTo(row(work));
	await page.waitForTimeout(2000);
	console.log("then into:", names.get(await parentOf(loose)));
	const away = await row(loose).boundingBox();
	await page.mouse.move(away.x + 30, away.y + 10);
	await page.mouse.down();
	await page.mouse.move(away.x + 40, away.y + 20, { steps: 4 });
	await page.waitForTimeout(300);
	const tree = await page.locator("[data-coding-places]").boundingBox();
	await page.mouse.move(tree.x + 60, tree.y + tree.height - 12, { steps: 4 });
	await shot("9-out");
	await page.mouse.up();
	await page.waitForTimeout(1500);
	await shot("10-asked");
	console.log("asked:", await page.locator("[data-workspaces-confirm]").innerText(), await page.locator("[data-workspaces-confirm]").count(), names.get(await parentOf(loose)));
	await page.getByRole("button", { name: "Move", exact: true }).click();
	await page.waitForTimeout(2000);
	console.log("then out to:", names.get(await parentOf(loose)));
	const more = page.locator("[data-coding-rail-actions] button[aria-haspopup]").first();
	if (await more.count()) {
		await more.click();
		await shot("4-new-menu");
		await page.getByRole("menuitem", { name: /workspace/i }).click();
		await page.getByRole("checkbox").first().click();
		await shot("5-new-workspace");
		await page.getByPlaceholder("Empty: all of GitHub").fill("acme");
		await page
			.getByRole("button", { name: /^(make|create|add)/i })
			.last()
			.click();
		await page.waitForTimeout(3000);
		await shot("6-made");
		console.log("pulls in the workspace made:", await pulls());
	}
	console.log("page errors", errors, "server errors", server.errors);
} finally {
	await browser?.close();
	await server.close(ctx);
	await rm(copies, { recursive: true, force: true });
}
process.exit(0);
