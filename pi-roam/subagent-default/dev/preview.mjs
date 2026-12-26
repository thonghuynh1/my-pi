// A throwaway Pi whose owner changes the default subagent model in Settings, in Edge (or PREVIEW_CHANNEL). Usage: npm
// run preview. Playwright comes from my-pi.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as ctx, SIGN_IN_STORAGE } from "@earendil-works/pi-roam/v1";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { owner, testServer, thingsStore } from "@earendil-works/pi-roam/v1/testing";

const { chromium } = createRequire(import.meta.url)("../../../node_modules/playwright-core");
const shots = process.argv[2] ?? "shots";
const temp = await realpath(await mkdtemp(join(tmpdir(), "subagent-default-")));
process.env.PI_CODING_AGENT_DIR = join(temp, "agent");
const file = join(temp, "agent", "agents", "models.json");
const set = (value) => writeFile(file, JSON.stringify({ agents: { kept: "x" }, subagents: { default: value } }));
await mkdir(join(temp, "agent", "agents"), { recursive: true });
await set("local/small:low");
execFileSync(process.execPath, [fileURLToPath(new URL("deploy.mjs", import.meta.url)), temp]);
const server = await testServer({ plugins: [join(temp, "subagent-default")] }, ctx);
const model = (id, name) => ({ id, name, reasoning: true });
await writeFile(
	join(server.dataDir, "models.json"),
	JSON.stringify({
		providers: {
			local: {
				baseUrl: "http://127.0.0.1:9/v1",
				api: "openai-completions",
				apiKey: "none",
				models: [model("small", "Small One"), model("big", "Big One")],
			},
		},
	}),
);
let browser;
try {
	const me = await owner(server, ctx);
	const things = await thingsStore(server.host, ctx);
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
	const page = await browser.newPage({ viewport: { width: 1300, height: 1000 } });
	page.setDefaultTimeout(60_000);
	const errors = [];
	page.on("pageerror", (error) => errors.push(String(error)));
	const origin = `http://127.0.0.1:${server.port}`;
	await page.goto(`${origin}/_pi-roam/signed-in`);
	await page.evaluate(([key, token]) => localStorage.setItem(key, token), [SIGN_IN_STORAGE, issued.token]);
	await page.goto(`${origin}/w/${things.pi}/settings`, { waitUntil: "commit", timeout: 120_000 });
	const row = page.locator("[data-subagent-default]");
	const shot = async (name) => {
		await page.waitForTimeout(500);
		await page.screenshot({ path: `${shots}/${name}.png` });
	};
	try {
		await row.waitFor({ timeout: 120_000 });
		await row.getByText("Small One").first().waitFor();
		await row.scrollIntoViewIfNeeded();
		await shot("1-row");
		await row
			.getByRole("button", { name: /Small One/ })
			.or(row.getByRole("combobox").first())
			.first()
			.click();
		await page.getByText("Big One").first().waitFor();
		await shot("2-list");
		await page.getByText("Big One").first().click();
		await row.getByText("Big One").first().waitFor();
		await page.waitForTimeout(1000);
		assert.deepEqual(JSON.parse(await readFile(file, "utf8")), {
			agents: { kept: "x" },
			subagents: { default: "local/big:low" },
		});
		// The pi CLI changes it: the row follows.
		await set("gone/other:high");
		await row.getByText("other").first().waitFor();
		await page.getByText("other isn't available here").waitFor();
		await shot("3-gone");
		await set("inherit");
		await row.getByText("other").first().waitFor({ state: "detached" });
		await page.getByText("Subagents use the main agent's model").waitFor();
		await shot("4-none");
		assert.deepEqual(errors, []);
		console.log("preview ok");
	} catch (error) {
		console.log("url", page.url(), errors, (await page.locator("body").innerText()).slice(0, 1500));
		await shot("failed");
		throw error;
	}
} finally {
	await browser?.close();
	await server.close(ctx);
	await rm(temp, { recursive: true, force: true, maxRetries: 20 });
}
