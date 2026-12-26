// A throwaway Pi with made-up accounts, with and without the Orca sidebar, light and dark, in Edge (or PREVIEW_CHANNEL).
// Usage: npm run preview. Playwright comes from my-pi.
import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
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
const w = (id, usedPercent, hours, label = id) => ({ id, label, usedPercent, resetsAt: at + hours * H });
const codex = (name, windows, value) => ({ kind: "quota", plan: "plus", resetCredits: { available: { kind: "known", value }, applicable: { kind: "unknown" } }, groups: [{ id: "codex", name, shortName: name, windows }] });
const never = { key: "a".repeat(64), generation: "a".repeat(64), identity: "known" };
export const readersFor = (logins) => [
	...logins.map(({ id, name }) => ({ id: "pi-" + id, name, scope: async () => ({ ...never, key: (name === "Codex home" ? "b" : "c").repeat(64) }), read: async () => name === "Codex home" ? codex(name, [w("5h", globalThis.spent ? 0 : 64, 2.98), w("week", 27, 83)], globalThis.spent ? 0 : 1) : codex(name, [w("5h", 3, 4.5), w("week", 9, 120)], 0) })),
	{ id: "claude-1", name: "Claude 1", read: async () => ({ kind: "spend", windows: [w("5h", 12, 4), w("week", 93, 30), w("week-opus", 41, 30, "Opus")], spend: { used: 12.5, limit: 50, currency: "USD" } }) },
	{ id: "antigravity", name: "Antigravity", read: async () => ({ kind: "quota", groups: [{ id: "gemini", name: "Gemini Models", shortName: "AG", windows: [w("5h", 30, 1.5), w("week", 18, 100)] }] }) },
	{ id: "pi-radius", name: "Radius", read: async () => ({ kind: "balance", available: 48.6, spent: 11.4, currency: "USD", resetsAt: at + 200 * H }) },
	{ id: "copilot", name: "GitHub Copilot", read: async () => ({ kind: "credits", consumed: 0 }) },
	{ id: "cursor", name: "Cursor", read: async () => { throw new Error("Cursor is signed out"); } },
];
`;

/**
 * Two Codex logins (`logins.ts`): the preview's endpoints of that name, whose provider answers for its reset credits
 * here. The first spending is lost on its way back, after it was sent.
 */
const LOGINS = `
import { appendFileSync } from "node:fs";
import { idOf, NO_KIND, PI_WORKSPACE, ThingsList, Workspace } from "@earendil-works/pi-roam/v1";
import { ModelProvider } from "@earendil-works/pi-roam/v1/providers";
const now = async (member, ctx) => { const watched = await member.watch(ctx); try { return watched.value; } finally { await watched.stop(); } };
const real = globalThis.fetch;
globalThis.fetch = async (url, init) => {
	if (!String(url).startsWith("https://chatgpt.com/")) return real(url, init);
	const answer = (body) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
	if (init.method !== "POST") return answer({ credits: [{ id: "credit-1", title: "Weekly limit reset", reset_type: "weekly", status: "available", expires_at: "2027-01-31T00:00:00Z" }] });
	appendFileSync(process.env.PREVIEW_SPENT, init.body + "\\n");
	if (!globalThis.lost) { globalThis.lost = true; throw new Error("connection lost"); }
	globalThis.spent = true;
	return answer({ outcome: "reset" });
};
const token = "h." + Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "account-4821" } })).toString("base64url") + ".s";
export const piLogins = (runtime, ctx) => runtime.value.host.root(async (root) => {
	const { workspace } = await now((await root.get(Workspace, { workspace: PI_WORKSPACE })).info, root);
	const { rows } = await now((await root.get(ThingsList, { workspace, kind: NO_KIND, from: "here" })).list, root);
	return rows.filter((row) => /^Codex/.test(row.name)).map((row) => ({ id: idOf(ModelProvider, row), provider: "openai-codex", kind: "pi.providers.openai-codex", name: row.name, token: async () => token }));
}, ctx);
`;

async function preview(name, plugins, scheme) {
	const temp = await realpath(await mkdtemp(join(tmpdir(), "usage-")));
	process.env.PI_CODING_AGENT_DIR = join(temp, "agent");
	const root = join(temp, "plugins");
	for (const plugin of plugins)
		await cp(join(all, plugin), join(root, plugin), { recursive: true, filter: (path) => !left.has(basename(path)) });
	await writeFile(join(root, "usage", "readers-for.ts"), FAKE);
	await writeFile(join(root, "usage", "logins.ts"), LOGINS);
	const agent = join(temp, "agent");
	await mkdir(join(agent, "agents"), { recursive: true });
	process.env.PREVIEW_SPENT = join(temp, "spent.jsonl");
	for (const key of ["lost", "spent"]) delete globalThis[key];
	const setting = join(agent, "agents", "models.json");
	await writeFile(setting, JSON.stringify({ subagents: { default: "openai-codex/sol:high" } }));
	const usage = {
		at: Date.now(),
		value: {
			kind: "quota",
			groups: [
				{
					id: "gemini",
					name: "Gemini Models",
					shortName: "AG",
					windows: [
						{ id: "5h", label: "5h", usedPercent: 30, resetsAt: Date.now() + HOUR },
						{ id: "week", label: "week", usedPercent: 18, resetsAt: Date.now() + 90 * HOUR },
					],
				},
			],
		},
	};
	const agy = (email) => ({ email, usage });
	await writeFile(
		join(agent, "agy-accounts.json"),
		JSON.stringify({ active: "anna@example.com", accounts: [agy("anna@example.com"), agy("work@example.com")] }),
	);
	const server = await testServer({ plugins: [...plugins.map((plugin) => join(root, plugin))] }, ctx);
	const endpoint = {
		baseUrl: "http://127.0.0.1:9/v1",
		api: "openai-completions",
		apiKey: "none",
		models: [
			{ id: "luna", name: "GPT-6 Luna", reasoning: true },
			{ id: "sol", name: "GPT-6.2 Sol", reasoning: true },
		],
	};
	await writeFile(
		join(server.dataDir, "models.json"),
		JSON.stringify({ providers: { "Codex home": endpoint, "Codex work": endpoint } }),
	);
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
			await card.locator('[data-usage-row="Codex work"]').waitFor({ timeout: 120_000 });
			assert.equal(await card.locator("[data-usage-row]").count(), 6);
			assert.match(
				await card.locator('[data-usage-row="Codex home"]').getAttribute("title"),
				/5h 64% used, Week 27% used/,
			);
			assert.match(await card.locator('[data-usage-row="Radius"]').innerText(), /\$48\.60 left/);
			await shot("1-card");
			await card.locator('[data-usage-row="Antigravity 1"]').click();
			await page.locator('[data-usage-account="Antigravity 1"][data-first]').waitFor();
			const details = page.locator("[data-usage-details]");
			await details.locator('[data-usage-account="Claude"]').waitFor();
			// Unused: in the details, not on the card (its count above).
			await details.locator('[data-usage-account="Copilot"]').waitFor();
			await shot("2-details");
			await details.getByText("1 account not read").click();
			await details.getByText("Cursor is signed out").waitFor();
			await shot("2b-silent");
			await page.keyboard.press("Escape");
			await details.waitFor({ state: "detached" });
			// Beside the chat, from its "+".
			await page.locator("[data-coding-add]").first().click();
			await page.locator('[data-coding-add-item="tp.usage.pane"]').click();
			await details.locator('[data-usage-account="Codex home"]').waitFor();
			await shot("3-pane");
			// The subagents' account, moved to the other login with its model and level; then new sessions, which had none.
			const home = details.locator('[data-usage-account="Codex home"]');
			const work = details.locator('[data-usage-account="Codex work"]');
			const saved = async () => JSON.parse(await readFile(setting, "utf8")).subagents;
			await details.locator('[data-usage-role="Subagents"][aria-pressed="true"]').getByText("GPT-6.2 Sol").waitFor();
			const first =
				(await home.locator('[data-usage-role="Subagents"][aria-pressed="true"]').count()) === 1 ? home : work;
			const second = first === home ? work : home;
			for (const [from, to] of [
				[first, second],
				[second, first],
			]) {
				await to.locator('[data-usage-role="Subagents"][aria-pressed="false"]').click();
				await to.locator('[data-usage-role="Subagents"][aria-pressed="true"]').waitFor();
				await from.locator('[data-usage-role="Subagents"][aria-pressed="false"]').waitFor();
				assert.equal((await saved()).default, "openai-codex/sol:high");
			}
			assert.equal(typeof (await saved()).login, "string");
			await work.locator('[data-usage-role="New sessions"]').click();
			await work.locator('[data-usage-role="New sessions"][aria-pressed="true"]').getByText("GPT-6.2 Sol").waitFor();
			await shot("6-roles");
			// A reset: asked once more, lost on its way back, tried again as the same one.
			await home.locator("[data-usage-reset]").click();
			await home.getByText("Weekly limit reset").waitFor();
			await home.getByRole("button", { name: "Use this one" }).click();
			await page.getByText("of the account ending in 4821", { exact: false }).waitFor();
			await shot("7-ask");
			await page.getByRole("button", { name: "Use the reset" }).click();
			await home.locator('[data-end="unsure"]').waitFor();
			await shot("8-unsure");
			await home.getByRole("button", { name: "Try again" }).click();
			await home.locator('[data-end="accepted"]').waitFor();
			const sent = (await readFile(process.env.PREVIEW_SPENT, "utf8"))
				.trim()
				.split("\n")
				.map((line) => JSON.parse(line));
			assert.equal(sent.length, 2);
			assert.deepEqual(sent[0], sent[1], "the same spending, not a second");
			await home.getByText("0% used").first().waitFor();
			await shot("9-accepted");
			await details.locator('[data-usage-account="Antigravity 2"]').scrollIntoViewIfNeeded();
			await details.locator('[data-usage-account="Antigravity 2"]').getByText("Switch to this account").waitFor();
			await shot("10-antigravity");
			await details.getByRole("button", { name: "Add account" }).click();
			await page.getByText("Model provider", { exact: false }).first().waitFor();
			await shot("11-add");
			await page.keyboard.press("Escape");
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

await preview("orca-dark", ["orca-sidebar", "subagent-default", "usage"], "dark");
await preview("stock-light", ["subagent-default", "usage"], "light");
