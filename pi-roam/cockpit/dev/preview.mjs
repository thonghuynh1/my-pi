// A throwaway Pi with a session in a repo whose plans are a copy of real ones (PREVIEW_PLANS: a feature's folder with
// `slices/`), changed as an agent would while Edge (or PREVIEW_CHANNEL, or the program PREVIEW_BROWSER) shows them. Usage: npm run preview. Needs
// code-viewer (`viewer.ts`); Playwright comes from my-pi.
import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as ctx, SIGN_IN_STORAGE } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { owner, testServer, thingsStore } from "@earendil-works/pi-roam/v1/testing";

const { chromium } = createRequire(import.meta.url)(
	process.env.PREVIEW_PLAYWRIGHT ?? "../../../node_modules/playwright-core",
);
const plans = process.env.PREVIEW_PLANS ?? "F:/MyWork/tstack/.scratch/unified-agent-runtime";
const shots = process.argv[2] ?? "shots";
const root = fileURLToPath(new URL("../", import.meta.url));
const temp = await realpath(await mkdtemp(join(tmpdir(), "cockpit-")));
const left = new Set(["node_modules", "dev", "test", "shots"]);
await cp(root, join(temp, "cockpit"), { recursive: true, filter: (path) => !left.has(basename(path)) });
const work = join(temp, "tstack");
const plain = join(temp, "plain");
await mkdir(join(work, ".git"), { recursive: true });
await mkdir(join(plain, ".git"), { recursive: true });
const slices = join(work, ".scratch", "feature", "slices");
await cp(join(plans, "slices"), slices, { recursive: true });
// The feature's ledger, where there is one: the cockpit check reads it.
await cp(join(plans, "ledger.md"), join(work, ".scratch", "feature", "ledger.md")).catch(() => {});
const slice = join(slices, "s05-one-delivery-channel-and-session-identity");
const change = async (file, by) => {
	const path = join(slice, file);
	await writeFile(path, by(await readFile(path, "utf8")));
};
// A blocker to fix, however far the real slice is.
await change("feedback.md", (text) => text.replace(/- Status: .*/, "- Status: open"));
await change("plan.md", (text) => `${text}\n`);
const server = await testServer({ plugins: [join(temp, "cockpit")] }, ctx);
let browser;
try {
	const me = await owner(server, ctx);
	const by = { kind: "person", person: me.person };
	const things = await thingsStore(server.host, ctx);
	const make = async (workspace, kind, name, input) => {
		const made = await things.makeWorkspace({ workspace, kind, name, input, by }, ctx);
		return made.workspace ?? made;
	};
	const project = await make(things.pi, Project.name, "tstack", { folder: work });
	const session = await make(project, SessionWorkspace.name, "Build slice 5", {});
	const other = await make(things.pi, Project.name, "plain", { folder: plain });
	const bare = await make(other, SessionWorkspace.name, "No plans here", {});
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
	browser = await chromium.launch(
		process.env.PREVIEW_BROWSER === undefined
			? { channel: process.env.PREVIEW_CHANNEL ?? "msedge" }
			: { executablePath: process.env.PREVIEW_BROWSER },
	);
	const page = await browser.newPage({ viewport: { width: 1500, height: 900 } });
	page.setDefaultTimeout(30_000);
	const errors = [];
	page.on("pageerror", (error) => errors.push(String(error)));
	page.on("console", (line) => line.type() === "error" && errors.push(line.text().slice(0, 300)));
	const origin = `http://127.0.0.1:${server.port}`;
	await page.goto(`${origin}/_pi-roam/signed-in`);
	await page.evaluate(([key, token]) => localStorage.setItem(key, token), [SIGN_IN_STORAGE, issued.token]);
	const shot = async (name) => {
		await page.waitForTimeout(500);
		await page.screenshot({ path: `${shots}/${name}.png` });
		console.log("shot", name);
	};
	const open = (of, at) =>
		page.goto(`${origin}/w/${things.pi}/${of}/${at}`, { waitUntil: "commit", timeout: 120_000 });
	const pane = page.locator("[data-cockpit]");
	const says = (text) => pane.getByText(text, { exact: false }).first().waitFor();
	try {
		// Opens by itself, beside the chat, at the plan changed last.
		await open(project, session);
		await page
			.locator('[data-cockpit="s05-typed-first-pointer"] [data-cockpit-stage="verify"]')
			.waitFor({ timeout: 120_000 });
		assert.ok(await page.locator('[data-pane-tab="transcript"]').first().isVisible());
		const frame = page.frameLocator("[data-cockpit] iframe");
		await frame.getByText("Typed first pointer (ticket 07, slice 5)").first().waitFor();
		const box = await page.locator("[data-cockpit] iframe").boundingBox();
		assert.ok(box.height > 450, `the cockpit fills the pane: ${box.height}`);
		await shot("1-opened");
		// A page loaded before the plugin was there refuses the frame: a reload is offered, and helps.
		await page.addInitScript(() => {
			if (sessionStorage.getItem("older") === null) return;
			new MutationObserver((_, seen) => {
				if (document.head === null) return;
				seen.disconnect();
				const policy = document.createElement("meta");
				policy.httpEquiv = "Content-Security-Policy";
				policy.content = "frame-src blob:";
				document.head.append(policy);
			}).observe(document, { childList: true, subtree: true });
		});
		await page.evaluate(() => sessionStorage.setItem("older", "1"));
		await page.reload({ waitUntil: "commit" });
		await page.locator("[data-cockpit-refused]").waitFor({ timeout: 60_000 });
		await shot("1b-refused");
		await page.evaluate(() => sessionStorage.removeItem("older"));
		await page.getByRole("button", { name: "Reload page" }).click();
		await frame.getByText("Typed first pointer (ticket 07, slice 5)").first().waitFor({ timeout: 60_000 });
		// The agent works: a blocker is fixed, a task opens again, a decision comes up.
		const blockers = Number(/(\d+)/.exec(await pane.locator("dd").nth(1).innerText())[1]);
		await change("feedback.md", (text) => text.replace(/(- Status: )(?:open|proposed)/, "$1verified"));
		const start = Date.now();
		await pane
			.locator("dd")
			.nth(1)
			.getByText(String(blockers - 1), { exact: false })
			.waitFor();
		console.log("blockers", blockers, "->", blockers - 1, "after ms", Date.now() - start);
		await pane.locator("[data-marked]").first().waitFor();
		await shot("2-blocker-fixed");
		await change("plan.spec.json", (text) => {
			const spec = JSON.parse(text);
			Object.assign(spec.decisions[0], { status: "open" });
			delete spec.decisions[0].choice;
			return JSON.stringify(spec, null, 2);
		});
		await says("1 decision waits for you");
		await change("tasks/28-live-typed-pointer.md", (text) => text.replace("status: closed", "status: in-progress"));
		await page.locator('[data-cockpit-stage="build"]').waitFor();
		await shot("3-back-to-build");
		// A decision made in the cockpit is kept where the agent reads it.
		await frame
			.getByRole("button", { name: /When the rule input box reads empty/ })
			.first()
			.click();
		await pane.getByText("1 decision waits for you").waitFor({ state: "detached" });
		assert.match(await readFile(join(slice, "plan.decisions.json"), "utf8"), /emptyBox/);
		// Another plan picked: the frame goes with it.
		await pane.locator("select").selectOption("captain-screen-inspection-and-unblock");
		await page.locator('[data-cockpit-stage="done"]').waitFor();
		await frame.getByText("ACCEPTED").first().waitFor();
		await shot("4-other-plan");
		// Closed, it stays closed.
		await page.locator("[data-pane-tab]", { hasText: "Cockpit" }).click({ button: "middle" });
		await pane.waitFor({ state: "detached" });
		await page.reload({ waitUntil: "commit" });
		await page.locator('[data-pane-tab="transcript"]').first().waitFor({ timeout: 60_000 });
		await page.waitForTimeout(7000);
		assert.equal(await pane.count(), 0, "closed, it stays closed");
		// A repo without plans opens nothing, and says so when asked.
		await open(other, bare);
		await page.locator('[data-pane-tab="transcript"]').first().waitFor({ timeout: 60_000 });
		await page.waitForTimeout(6000);
		assert.equal(await page.locator("[data-pane-tab]", { hasText: "Cockpit" }).count(), 0);
		await page.locator("[data-pane-tabs] button[aria-haspopup]").first().click();
		await page.getByRole("menuitem", { name: "Cockpit" }).click();
		await page.getByText("No cockpit yet.").waitFor();
		await shot("5-none");
		console.log("ALL CHECKS PASSED");
	} catch (error) {
		await shot("failed");
		console.log(String(error?.stack ?? error).slice(0, 1500));
	}
	console.log("page errors", errors);
	console.log(
		"server errors",
		server.errors.map((each) => JSON.stringify(each).slice(0, 220)),
	);
} finally {
	await browser?.close();
	await server.close(ctx);
	await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }).catch(() => {});
}
process.exit(0);
