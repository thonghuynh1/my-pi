// A throwaway Pi, the plugin loaded, a stand-in for Antigravity first on the PATH: started in a session, continued, and
// started for a project, in Edge (or PREVIEW_CHANNEL). Usage: npm run preview. Playwright comes from my-pi.
import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as ctx, SIGN_IN_STORAGE } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { owner, testServer, thingsStore } from "@earendil-works/pi-roam/v1/testing";

const { chromium } = createRequire(import.meta.url)(
	process.env.PREVIEW_PLAYWRIGHT ?? "../../../node_modules/playwright-core",
);
const root = fileURLToPath(new URL("../", import.meta.url));
const shots = process.argv[2] ?? "shots";
const temp = await realpath(await mkdtemp(join(tmpdir(), "agent-launcher-")));
const left = new Set(["node_modules", "dev", "test", "shots"]);
const copy = join(temp, "agent-launcher");
await cp(root, copy, { recursive: true, filter: (path) => !left.has(basename(path)) });
const orca = join(temp, "orca-sidebar");
await cp(join(root, "../orca-sidebar"), orca, { recursive: true, filter: (path) => !left.has(basename(path)) });
// The stand-in writes how and where it was started, then waits as an agent does.
const bin = join(temp, "bin");
const work = join(temp, "sample");
const log = join(temp, "started.txt");
await mkdir(bin);
await mkdir(work);
await writeFile(log, "");
await writeFile(
	join(bin, "agy.js"),
	`require("fs").appendFileSync(${JSON.stringify(log)}, JSON.stringify([process.cwd(), ...process.argv.slice(2)]) + "\\n");
const rule = "\\u2500".repeat(40), box = rule + "\\n>\\n" + rule + "\\n";
const screens = { idle: box + "? for shortcuts      Gemini", work: "\\u28bf Generating...\\n" + box + "esc to cancel     Gemini",
	ask: "Run it?\\n  \\u2191/\\u2193 Navigate \\u00b7 tab Amend\\nesc to cancel     Gemini" };
const draw = (name) => process.stdout.write("\\x1b[2J\\x1b[HStand-in for Antigravity " + process.argv.slice(2).join(" ") + "\\n" + screens[name] + "\\n");
draw("idle");
const play = ${JSON.stringify(join(temp, "play.txt"))};
let last = "";
setInterval(() => { let now = ""; try { now = require("fs").readFileSync(play, "utf8").trim(); } catch {}
	if (now === last) return; last = now; if (now === "exit") process.exit(0); if (screens[now]) draw(now); }, 100);`,
);
if (process.platform === "win32") await writeFile(join(bin, "agy.cmd"), `@"${process.execPath}" "%~dp0agy.js" %*\r\n`);
else
	await writeFile(join(bin, "agy"), `#!/bin/sh\nexec "${process.execPath}" "${join(bin, "agy.js")}" "$@"\n`, {
		mode: 0o755,
	});
process.env.PATH = `${bin}${delimiter}${process.env.PATH}`;

const server = await testServer({ plugins: [copy, orca] }, ctx);
let browser;
try {
	const me = await owner(server, ctx);
	const by = { kind: "person", person: me.person };
	const things = await thingsStore(server.host, ctx);
	const make = async (workspace, kind, name, input) => {
		const made = await things.makeWorkspace({ workspace, kind, name, input, by }, ctx);
		return made.workspace ?? made;
	};
	const project = await make(things.pi, Project.name, "sample", { folder: work });
	const session = await make(project, SessionWorkspace.name, "Try agents", {});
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
	const page = await browser.newPage({ viewport: { width: 1300, height: 860 } });
	page.setDefaultTimeout(30_000);
	const errors = [];
	page.on("pageerror", (error) => errors.push(String(error)));
	page.on("console", (line) => line.type() === "error" && errors.push(line.text()));
	const origin = `http://127.0.0.1:${server.port}`;
	await page.goto(`${origin}/_pi-roam/signed-in`);
	await page.evaluate(([key, token]) => localStorage.setItem(key, token), [SIGN_IN_STORAGE, issued.token]);
	const shot = async (name) => {
		await page.waitForTimeout(600);
		await page.screenshot({ path: `${shots}/${name}.png` });
		console.log("shot", name);
	};
	const started = async (count) => {
		for (let tries = 0; tries < 150; tries += 1) {
			const lines = (await readFile(log, "utf8")).trim().split("\n").filter(Boolean);
			if (lines.length >= count) return JSON.parse(lines[count - 1]);
			await page.waitForTimeout(200);
		}
		throw new Error(`agent ${count} never started`);
	};
	try {
		await page.goto(`${origin}/w/${things.pi}/${project}/${session}`, { waitUntil: "commit", timeout: 120_000 });
		await page.locator("[data-agent-launcher]").click({ timeout: 120_000 });
		await page.locator('[data-agent="antigravity"]').waitFor();
		await shot("1-sheet");
		await page.locator('[data-agent="antigravity"]').click();
		assert.deepEqual(await started(1), [work]);
		// The tabs of the row the chat's tab is in, by their names.
		const row = () =>
			page.evaluate(() => {
				const bands = [...document.querySelectorAll("[data-pane-tabs]")];
				const chat = bands.find((band) => band.querySelector('[data-pane-tab="transcript"]'));
				return [...chat.querySelectorAll("[data-pane-tab]")].map((tab) => tab.innerText.trim());
			});
		const chat = () => page.locator('[data-pane-tab="transcript"]').first().click();
		const tabs = async (names) => {
			for (let tries = 0; tries < 60; tries += 1) {
				if (JSON.stringify(await row()) === JSON.stringify(names)) return;
				await page.waitForTimeout(100);
			}
			assert.deepEqual(await row(), names);
		};
		await tabs(["Chat", "Antigravity"]);
		await page.locator("[data-agent-tab]").first().waitFor();
		await shot("2-started");
		await chat();
		await page.locator("[data-agent-launcher]").click();
		await page.locator('[data-agent-resume="antigravity"]').click();
		assert.deepEqual(await started(2), [work, "--continue"]);
		await tabs(["Chat", "Antigravity", "Antigravity 2"]);
		await shot("3-second");
		// What the agents do shows under their session; both play the same screens.
		const play = (name) => writeFile(join(temp, "play.txt"), name);
		const state = (name, is) =>
			page.waitForSelector(`[data-agent-rows="${session}"] [data-agent-row="${name}"][data-agent-state="${is}"]`);
		await state("Antigravity", "idle");
		await play("work");
		await state("Antigravity", "working");
		await shot("3d-working");
		await play("ask");
		await state("Antigravity", "needs");
		await shot("3e-needs");
		await play("work");
		await state("Antigravity", "working");
		await play("idle");
		// The one in front is seen as it ends; the other is done until it is looked at.
		await state("Antigravity", "done");
		await state("Antigravity 2", "idle");
		await shot("3f-done");
		const fold = page.locator(`[data-coding-fold="${project}"]`);
		await fold.click();
		await page.waitForSelector('[data-agents-hidden] [data-agent-row="Antigravity"][data-agent-state="done"]');
		assert.equal(await page.locator("[data-agents-hidden] [data-agent-row]").count(), 1);
		await shot("3g-folded");
		await page.locator('[data-agents-hidden] [data-agent-row="Antigravity"]').click();
		await page.locator("[data-agents-hidden]").waitFor({ state: "detached" });
		await fold.click();
		await state("Antigravity", "idle");
		await page.locator('[data-agent-row="Antigravity 2"]').click();
		// A tab closed leaves its agent running: shown again from the sheet, then ended there.
		await page.keyboard.press("Escape");
		await page.locator("[data-pane-tab]", { hasText: "Antigravity 2" }).click({ button: "middle" });
		await tabs(["Chat", "Antigravity"]);
		await chat();
		await page.locator("[data-agent-launcher]").click();
		await page.locator('[data-agent-running="Antigravity 2"]').waitFor();
		await shot("3b-running");
		await page.locator('[data-agent-running="Antigravity 2"]').click();
		await tabs(["Chat", "Antigravity", "Antigravity 2"]);
		await chat();
		await page.locator("[data-agent-launcher]").click();
		await page.getByRole("button", { name: "End Antigravity 2" }).click();
		await page.getByRole("button", { name: "End", exact: true }).last().click();
		await page.locator('[data-agent-running="Antigravity 2"]').waitFor({ state: "detached" });
		await page.locator('[data-agent="shell"]').click();
		await tabs(["Chat", "Antigravity", "Terminal"]);
		assert.equal(await page.locator('[data-agent-row="Terminal"]').count(), 0, "a shell is no agent");
		await shot("3c-ended");
		await page.reload({ waitUntil: "commit" });
		await page.locator('[data-pane-tab="transcript"]').first().waitFor({ timeout: 60_000 });
		await tabs(["Chat", "Antigravity", "Terminal"]);
		const projectRow = page.locator(`[data-coding-rail] [data-coding-row="${project}"]`);
		await projectRow.click({ button: "right" });
		await shot("4-project-menu");
		await page.getByRole("menuitem", { name: "New agent…" }).click();
		await page.locator('[data-agent-sheet="project"] [data-agent="antigravity"]').waitFor();
		await shot("5-project-sheet");
		await page.locator('[data-agent="antigravity"]').click();
		assert.deepEqual(await started(3), [work]);
		await tabs(["Chat", "Antigravity"]);
		await shot("6-project-started");
		assert.ok(!page.url().includes(session), "in a session of its own");
		// An agent that leaves its terminal to the shell leaves the sidebar.
		await play("exit");
		await page.locator("[data-agent-row]").first().waitFor({ state: "detached" });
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
