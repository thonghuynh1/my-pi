// A throwaway Pi with sample projects, git worktrees, and sessions, the plugin loaded, its sidebar photographed in
// Edge (or PREVIEW_CHANNEL). Usage: node --import @earendil-works/pi-roam/v1/testing/register --import ./dev/junctions.mjs
// dev/preview.mjs <shots folder>. Playwright comes from my-pi.
import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as ctx, Question, SIGN_IN_STORAGE } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { raiseAsServer, Things } from "@earendil-works/pi-roam/v1/server";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { owner, testServer, thingsStore } from "@earendil-works/pi-roam/v1/testing";

const { chromium } = createRequire(import.meta.url)(
	process.env.PREVIEW_PLAYWRIGHT ?? "../../../node_modules/playwright-core",
);
const root = fileURLToPath(new URL("../", import.meta.url));
const shots = process.argv[2] ?? "shots";
// A copy without node_modules: the built-in plugins in the dev dependency would count as plugins inside this one.
const copies = await mkdtemp(join(tmpdir(), "orca-sidebar-"));
const copy = join(copies, "orca-sidebar");
const left = new Set(["node_modules", "dev", "test"]);
await cp(root, copy, { recursive: true, filter: (path) => !left.has(basename(path)) });

const repos = await mkdtemp(join(tmpdir(), "orca-sidebar-repos-"));
const gitEnv = {
	...process.env,
	GIT_AUTHOR_NAME: "Preview",
	GIT_AUTHOR_EMAIL: "preview@example.com",
	GIT_COMMITTER_NAME: "Preview",
	GIT_COMMITTER_EMAIL: "preview@example.com",
	GIT_TERMINAL_PROMPT: "0",
	LC_ALL: "C",
};
const git = (cwd, ...args) => execFileSync("git", args, { cwd, env: gitEnv, stdio: "ignore" });
const initRepo = async (name, worktrees) => {
	const dir = join(repos, name);
	await mkdir(dir, { recursive: true });
	git(dir, "init", "-b", "main");
	await writeFile(join(dir, "README.md"), `# ${name}\n`);
	git(dir, "add", "README.md");
	git(dir, "commit", "-m", "init");
	for (const wt of worktrees) {
		const wtDir = join(repos, `${name}-${wt.slug}`);
		git(dir, "worktree", "add", "-b", wt.branch, wtDir);
		if (wt.dirty) await writeFile(join(wtDir, "wip.txt"), "uncommitted\n");
	}
	return dir;
};

const myPiRepo = await initRepo("my-pi", [
	{ slug: "wt-sidebar", branch: "feat/worktree-rows", dirty: false },
	{ slug: "wt-cleanup", branch: "fix/locked-cleanup", dirty: true },
]);
const tkitchenRepo = await initRepo("tkitchen", [{ slug: "wt-import", branch: "chore/recipe-import", dirty: false }]);

const server = await testServer({ plugins: [copy] }, ctx);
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
	const project = (name, folder = server.home) => make(things.pi, Project.name, name, { folder });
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
	const myPi = await project("my-pi", myPiRepo);
	const tstack = await project("tstack");
	await project("tkitchen", tkitchenRepo);
	const ainho = await project("aiNho");
	await session(myPi, "Build Orca sidebar plugin", 2, "working", { run: "busy", busy: 1 });
	await session(myPi, "Subagent viewer cleanup", 180);
	const waiting = await session(tstack, "Fleet history compaction", 6);
	await session(tstack, "Retry worktree cleanup after a very long session name", 60, "failed", {
		run: "failed",
		reason: "overloaded",
	});
	await session(ainho, "Tidy session import", 1500);
	await session(things.pi, "Orca sidebar prototype", 1);
	for (const [name, parent] of [
		["Herdr mirror experiments", myPi],
		["Old session bridge", tstack],
	]) {
		const id = await session(parent, name, 4000);
		// Refused while the session is still being made.
		for (let tries = 0; ; tries += 1)
			try {
				await things.setArchived({ parent, workspace: id, archived: true }, ctx);
				break;
			} catch (error) {
				if (tries === 50) throw error;
				await new Promise((done) => setTimeout(done, 200));
			}
	}

	const asked = await server.host.root(
		async (c) =>
			raiseAsServer(
				await c.get(Things, {}),
				Question,
				{
					workspace: waiting,
					input: { question: "Compact the old history?" },
					why: "Preview",
					by: { kind: "agent", session: waiting },
				},
				c,
			),
		ctx,
	);
	console.log("asked", asked.status);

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
	await page.goto(`${origin}/w/${things.pi}/${tstack}/${waiting}`);
	try {
		await page.waitForSelector("[data-orca-foot]", { timeout: 60_000 });
	} catch (error) {
		await shot("failed");
		throw error;
	}
	await page.waitForTimeout(1000);
	await shot("1-start");
	for (const name of ["my-pi", "aiNho", "tkitchen"])
		await page.getByRole("button", { name: `Show what is in ${name}` }).click();
	await page.waitForSelector("[data-orca-worktrees]", { timeout: 15_000 });
	await page.mouse.move(800, 500);
	await shot("2-open");
	const dirtyRow = page.locator('[data-orca-wt-name="fix/locked-cleanup"]');
	await dirtyRow.hover();
	await shot("2b-worktree-hover");
	await dirtyRow.locator("[data-orca-wt-remove]").click();
	await shot("2c-worktree-confirm");
	await page.getByRole("button", { name: "Cancel" }).click();
	const removableRow = page.locator('[data-orca-wt-name="chore/recipe-import"]');
	await removableRow.hover();
	await removableRow.locator("[data-orca-wt-remove]").click();
	await page.getByRole("button", { name: "Remove", exact: true }).click();
	await removableRow.waitFor({ state: "detached", timeout: 15_000 });
	const branchKept = execFileSync("git", ["branch", "--list", "chore/recipe-import"], {
		cwd: tkitchenRepo,
		env: gitEnv,
		encoding: "utf8",
	}).trim();
	console.log("removed chore/recipe-import, branch kept:", branchKept);
	if (branchKept !== "chore/recipe-import") throw new Error("Expected git branch to be kept after UI removal");
	await shot("2d-worktree-removed");
	await page.locator("[data-orca-archive]").click();
	await page.locator("[data-orca-archived]").first().hover();
	await shot("3-archive");
	await page.locator("[data-orca-archive]").click();
	await page.locator("[data-orca-things]").click();
	await page.mouse.move(800, 500);
	await shot("4-all-things");
	await page.locator("[data-orca-things]").click();
	await page.locator("[data-orca-things]").click();
	await page.getByRole("link", { name: "Subagent viewer cleanup" }).hover();
	await shot("5-hover");
	await page.getByRole("link", { name: "Subagent viewer cleanup" }).click({ button: "right" });
	await shot("6-menu");
	await page.getByRole("menuitem", { name: "Pin", exact: true }).click();
	await page.mouse.move(800, 500);
	await shot("7-pinned-needs");
	console.log(
		"needs you:",
		await page.locator("[data-orca-foot]").innerText(),
		"| badge",
		await page.evaluate(
			(id) => getComputedStyle(document.querySelector(`[data-coding-row="${id}"]`), "::before").content,
			waiting,
		),
	);
	await page.locator("[data-orca-collapse]").click();
	console.log("focus after collapse:", await page.evaluate(() => document.activeElement?.getAttribute("aria-label")));
	await shot("8-collapsed");
	await page.locator("[data-orca-archive-icon]").click();
	await shot("9-archive-from-icons");
	await page.locator("[data-orca-archived] button").first().click();
	await shot("10-restored");
	console.log("url", page.url());
	await page.setViewportSize({ width: 390, height: 800 });
	await page.locator("[data-coding-rail-open]").click();
	await shot("11-phone");
	console.log("page errors", errors, "server errors", server.errors);
} finally {
	await browser?.close();
	await server.close(ctx);
	await rm(copies, { recursive: true, force: true });
	await rm(repos, { recursive: true, force: true });
}
process.exit(0);
