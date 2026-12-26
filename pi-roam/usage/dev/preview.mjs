// A throwaway Pi with made-up accounts, with and without the Orca sidebar, light and dark, in Edge (or PREVIEW_CHANNEL).
// Usage: npm run preview. Playwright comes from my-pi.
import assert from "node:assert/strict";
import { cp, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as ctx, SIGN_IN_STORAGE } from "@earendil-works/pi-roam/v1";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { owner, testServer, thingsStore } from "@earendil-works/pi-roam/v1/testing";

const { chromium } = createRequire(import.meta.url)("../../../node_modules/playwright-core");
const shots = process.argv[2] ?? "shots";
const all = fileURLToPath(new URL("../../", import.meta.url));
const left = new Set(["node_modules", "dev", "test", "shots"]);
const HOUR = 3_600_000;

/** The accounts of the preview, in place of this computer's (`readers-for.ts`). */
const FAKE = `
const at = Date.now(), H = ${HOUR};
const quota = (id, name, windows, more = {}) => ({ id, name, read: async () => ({ kind: "quota", groups: [{ id: "codex", name, shortName: name, windows }], ...more }) });
const w = (id, usedPercent, hours, label = id) => ({ id, label, usedPercent, resetsAt: at + hours * H });
let asked = 0;
export const readersFor = () => [
	quota("codex", "Codex 1", [w("5h", 64, 2.98), w("week", 27, 83)], { plan: "plus", resetCredits: { available: { kind: "known", value: 1 }, applicable: { kind: "unknown" } } }),
	{ id: "claude-1", name: "Claude 1", read: async () => ({ kind: "spend", windows: [w("5h", 12, 4), w("week", 93, 30), w("week-opus", 41, 30, "Opus")], spend: { used: 12.5, limit: 50, currency: "USD" } }) },
	{ id: "antigravity", name: "Antigravity", read: async () => ({ kind: "quota", groups: [{ id: "gemini", name: "Gemini Models", shortName: "AG", windows: [w("5h", 30, 1.5), w("week", 18, 100)] }, { id: "third-party", name: "Claude and GPT models", shortName: "AG", windows: [w("5h", 5, 3)] }] }) },
	{ id: "pi-radius", name: "Radius", read: async () => ({ kind: "balance", available: 48.6, spent: 11.4, currency: "USD", resetsAt: at + 200 * H }) },
	{ id: "cursor", name: "Cursor", read: async () => { throw new Error("Cursor is signed out"); } },
	{ id: "copilot", name: "GitHub Copilot", read: async () => ({ kind: "credits", consumed: 0 }) },
	{ id: "muse", name: "Meta Muse", read: async () => { throw new Error("Its command line is not installed"); } },
	{ id: "cursor-2", name: "Cursor", read: async () => ({ kind: "quota", groups: [{ id: "cursor", name: "Cursor", shortName: "Cursor", windows: [w("month", 32, 400), { id: "api", label: "API", usedPercent: 8 }] }] }) },
];
`;

async function preview(name, plugins, scheme) {
	const temp = await realpath(await mkdtemp(join(tmpdir(), "usage-")));
	process.env.PI_CODING_AGENT_DIR = join(temp, "agent");
	const root = join(temp, "plugins");
	for (const plugin of plugins)
		await cp(join(all, plugin), join(root, plugin), { recursive: true, filter: (path) => !left.has(basename(path)) });
	await writeFile(join(root, "usage", "readers-for.ts"), FAKE);
	const server = await testServer({ plugins: [...plugins.map((plugin) => join(root, plugin))] }, ctx);
	let browser;
	try {
		const me = await owner(server, ctx);
		const things = await thingsStore(server.host, ctx);
		const by = { kind: "person", person: me.person };
		const session = await things.makeWorkspace(
			{ workspace: things.pi, kind: SessionWorkspace.name, name: "Fix the login", input: {}, by },
			ctx,
		);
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
			viewport: { width: 1360, height: 900 },
			colorScheme: scheme,
			deviceScaleFactor: 1.5,
		});
		page.setDefaultTimeout(60_000);
		const errors = [];
		page.on("pageerror", (error) => errors.push(String(error)));
		const origin = `http://127.0.0.1:${server.port}`;
		await page.goto(`${origin}/_pi-roam/signed-in`);
		await page.evaluate(([key, token]) => localStorage.setItem(key, token), [SIGN_IN_STORAGE, issued.token]);
		const shot = async (what) => {
			await page.waitForTimeout(900);
			await page.screenshot({ path: `${shots}/${name}-${what}.png` });
		};
		try {
			await page.goto(`${origin}/w/${things.pi}/${session}`, { waitUntil: "commit", timeout: 120_000 });
			const card = page.locator("[data-usage-card]");
			const turn = page.locator("[data-usage-turn]");
			await turn.waitFor({ timeout: 120_000 });
			assert.equal(await card.count(), 0, "closed until opened");
			await shot("0-closed");
			await turn.click();
			await card.locator('[data-usage-row="Codex"]').waitFor({ timeout: 120_000 });
			assert.equal(await card.locator("[data-usage-row]").count(), 5);
			assert.match(
				await card.locator('[data-usage-row="Codex"]').getAttribute("title"),
				/5h 64% used, Week 27% used/,
			);
			assert.match(await card.locator('[data-usage-row="Radius"]').innerText(), /\$48\.60 left/);
			await shot("1-card");
			await card.locator('[data-usage-row="Antigravity"]').click();
			await page.locator('[data-usage-account="Antigravity"][data-first]').waitFor();
			const details = page.locator("[data-usage-details]");
			await details.locator('[data-usage-account="Claude"]').waitFor();
			// Unused: in the details, not on the card (its count above).
			await details.locator('[data-usage-account="Copilot"]').waitFor();
			await shot("2-details");
			await details.getByText("2 accounts not read").click();
			await details.getByText("Cursor is signed out").waitFor();
			await shot("2b-silent");
			await page.keyboard.press("Escape");
			await details.waitFor({ state: "detached" });
			// Beside the chat, from its "+".
			await page.locator("[data-coding-add]").first().click();
			await page.locator('[data-coding-add-item="tp.usage.pane"]').click();
			await details.locator('[data-usage-account="Codex"]').waitFor();
			await shot("3-pane");
			const collapse = page.locator("[data-orca-collapse], [data-coding-rail-collapse]").first();
			await collapse.click();
			await page.locator("[data-usage-card][data-collapsed]").waitFor();
			await shot("4-collapsed");
			await turn.click();
			await card.waitFor({ state: "detached" });
			await shot("5-collapsed-closed");
			assert.deepEqual(errors, []);
			console.log(name, "ok");
		} catch (error) {
			console.log(
				name,
				page.url(),
				errors,
				(await page.locator("body").innerText()).slice(0, 1200),
				JSON.stringify(server.errors).slice(0, 1500),
			);
			await shot("failed");
			throw error;
		}
	} finally {
		await browser?.close();
		await server.close(ctx);
		await rm(temp, { recursive: true, force: true, maxRetries: 20 });
	}
}

await preview("orca-dark", ["orca-sidebar", "usage"], "dark");
await preview("stock-light", ["usage"], "light");
