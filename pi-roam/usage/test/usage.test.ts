// The pace, what a page gets of an account, the readers of Pi's logins and the board over them.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, it } from "node:test";
import { UsageBoard } from "../board.ts";
import type { Account } from "../contract.ts";
import { type LoginProvider, loginReader } from "../core/login-readers.ts";
import { parseClaudeApi } from "../core/model.ts";
import { ProviderUsageMonitor } from "../core/monitor.ts";
import { levelOf, paceOf } from "../core/pace.ts";
import type { ProviderReader } from "../core/readers.ts";
import { SharedUsageCache } from "../core/shared-cache.ts";
import { accountView } from "../core/view.ts";
import { inUse, span } from "../format.ts";
import { loginOf, movedTo } from "../roles.ts";

const HOUR = 3_600_000;
let folder: string;
before(async () => {
	folder = await mkdtemp(join(tmpdir(), "usage-test-"));
	process.env.PI_CODING_AGENT_DIR = join(folder, "agent");
});
after(() => rm(folder, { recursive: true, force: true }));

it("says whether a limit lasts at the rate so far", () => {
	const now = 100 * HOUR;
	// Two of five hours passed, 64% used: the rest goes in 1h 7m30s.
	const fast = paceOf(64, now + 3 * HOUR, 5 * 3600, now)!;
	assert.equal(Math.round(fast.elapsed), 40);
	assert.equal(fast.runsOutAt! - now, 1.125 * HOUR);
	assert.equal(levelOf(64, fast), "warn");
	const slow = paceOf(27, now + 3 * HOUR, 5 * 3600, now)!;
	assert.equal(slow.runsOutAt, undefined);
	assert.equal(levelOf(27, slow), "ok");
	assert.ok(slow.aheadSeconds < 0);
	assert.equal(paceOf(50, undefined, 5 * 3600, now), undefined);
	assert.equal(paceOf(50, now - 1, 5 * 3600, now), undefined, "past its reset nothing is known");
	assert.equal(levelOf(95), "high");
	assert.equal(levelOf(8, paceOf(8, now + 4.9 * HOUR, 5 * 3600, now)), "ok", "a little use early says nothing");
});

it("says a span in its two largest units", () => {
	assert.deepEqual(
		[83, 3, 2.98, 0.05, 0].map((hours) => span(hours * HOUR)),
		["3d 11h", "3h", "2h 59m", "3m", "1m"],
	);
});

it("keeps an older reading as one, and tells why there is none", () => {
	const value = { kind: "balance", available: 4, currency: "USD" } as const;
	const old = accountView({ id: "pi-r", name: "Radius", status: "error", error: "down", value, lastSuccess: 7 });
	assert.deepEqual([old.freshness, old.problem, old.readAt, old.balance?.available], ["stale", "down", 7, 4]);
	assert.equal(accountView({ id: "muse", name: "Muse", status: "error", error: "no" }).freshness, "failed");
	assert.equal(accountView({ id: "muse", name: "Muse", status: "loading" }).freshness, "loading");
});

it("reads a model's own weekly limit beside Claude's windows", () => {
	const metric = parseClaudeApi({
		five_hour: { utilization: 12, resets_at: "2026-12-26T20:00:00Z" },
		seven_day: { utilization: 40, resets_at: null },
		limits: [
			{
				kind: "weekly_scoped",
				percent: 71,
				resets_at: "2026-12-30T00:00:00Z",
				scope: { model: { display_name: "Opus" } },
			},
			{ kind: "other", percent: 1 },
		],
	});
	assert.ok(metric.kind === "spend");
	assert.deepEqual(
		metric.windows.map(({ id, label, usedPercent }) => [id, label, usedPercent]),
		[
			["5h", "5h", 12],
			["week", "week", 40],
			["week-opus", "Opus", 71],
		],
	);
});

/** A login's reader over a provider answering `status` and `body`; the addresses and keys it was asked with. */
function reader(provider: LoginProvider, status: number, body: unknown, headers: Record<string, string> = {}) {
	const asked: string[] = [];
	const fetcher = (async (url: string, init: RequestInit) => {
		asked.push(`${url} ${new Headers(init.headers).get("authorization")}`);
		return new Response(JSON.stringify(body), {
			status,
			headers: { "content-type": "application/json", ...headers },
		});
	}) as typeof fetch;
	return { asked, reader: loginReader({ id: "t1", provider, name: "Mine", token: async () => "secret" }, fetcher) };
}
const signal = new AbortController().signal;

it("reads Radius's credit with Pi's login and keeps it for every pi, never the token", async () => {
	const { asked, reader: radius } = reader("radius", 200, {
		currency: "usd",
		balance: { available: 48.6 },
		current_period: { actual_charged: 11.4, ends_at: "2027-01-01T00:00:00Z" },
	});
	const cache = new SharedUsageCache({ root: join(folder, "cache") });
	const first = await cache.read(radius, signal);
	assert.equal(first.status, "available");
	assert.deepEqual(await cache.read(radius, signal), first);
	assert.deepEqual(asked, ["https://radius.pi.dev/v1/billing Bearer secret"], "asked once");
	assert.ok(first.value?.kind === "balance" && first.value.available === 48.6 && first.value.spent === 11.4);
	assert.ok(!JSON.stringify(first).includes("secret"));
});

it("says what a provider refused, and waits as long as it asks", async () => {
	await assert.rejects(reader("anthropic", 401, {}).reader.read(signal), /Mine refused the login/);
	await assert.rejects(reader("anthropic", 429, {}, { "retry-after": "900" }).reader.read(signal), (error: Error) => {
		assert.equal((error as Error & { retryAfterMs?: number }).retryAfterMs, 900_000);
		return /limits how often/.test(error.message);
	});
	await assert.rejects(reader("radius", 200, { hello: 1 }).reader.read(signal), /could not be read/);
});

it("puts Pi's logins under their names, tells why one fails, and follows a new login", async () => {
	let logins = [{ id: "a", provider: "openai-codex" as const, name: "Codex", kind: "k", token: async () => "x" }];
	let changes = 0;
	const quota = {
		kind: "quota",
		groups: [{ id: "codex", name: "C", shortName: "C", windows: [{ id: "5h", label: "5h", usedPercent: 3 }] }],
	} as const;
	const board = new UsageBoard({
		logins: async () => logins,
		changed: () => {
			changes++;
		},
		readers: (now) => [
			...now.map(
				({ id, name }): ProviderReader => ({
					id: `pi-${id}`,
					name,
					read: async () => ({
						...quota,
						groups: [...quota.groups].map((g) => ({ ...g, windows: [...g.windows] })),
					}),
				}),
			),
			{
				id: "cursor",
				name: "Cursor",
				read: async () => {
					throw new Error("signed out");
				},
			},
			{ id: "claude-1", name: "Claude 1", read: async () => ({ kind: "spend", windows: [] }) },
			{ id: "claude-2", name: "Claude 2", read: async () => ({ kind: "spend", windows: [] }) },
		],
		monitor: (readers) => new ProviderUsageMonitor(readers),
	});
	await board.refresh();
	assert.deepEqual(
		board.accounts().map(({ name, pi, freshness }) => [name, pi, freshness]),
		[
			["Codex", true, "ok"],
			["Cursor", false, "failed"],
			["Claude 1", false, "ok"],
			["Claude 2", false, "ok"],
		],
	);
	assert.ok(changes > 0);
	logins = [...logins, { ...logins[0]!, id: "b", name: "Second" }];
	await board.refresh();
	assert.deepEqual(
		board
			.accounts()
			.slice(0, 2)
			.map(({ name }) => name),
		["Codex", "Second"],
	);
	board.close();
});

it("counts an account as in use once something of it is used, spent or left", () => {
	const account = (more: Partial<Account>): Account => ({
		id: "x",
		name: "X",
		mark: "",
		pi: false,
		freshness: "ok",
		meters: [],
		...more,
	});
	const meter = (used: number) => ({ id: ":5h", group: "", label: "", used });
	for (const idle of [
		{},
		{ meters: [meter(0), meter(0)] },
		{ credits: 0 },
		{ balance: { available: 0, spent: 0, currency: "USD" } },
	])
		assert.equal(inUse(account(idle)), false, JSON.stringify(idle));
	for (const used of [
		{ meters: [meter(0), meter(0.4)] },
		{ credits: 3 },
		{ balance: { available: 2, currency: "USD" } },
		{ spend: { used: 1, currency: "USD" } },
	])
		assert.equal(inUse(account(used)), true, JSON.stringify(used));
});

it("moves a role to another login with its model where that one offers it", () => {
	const rows = (["a", "b", "c", "empty"] as const).map((provider) => ({
		provider,
		name: provider,
		providerName: provider,
		models: { a: ["sol", "luna"], b: ["luna", "sol"], c: ["opus"], empty: [] }[provider].map((model) => ({
			model,
			name: model,
		})),
	})) as unknown as Parameters<typeof movedTo>[1];
	type Choice = NonNullable<Parameters<typeof movedTo>[2]>;
	const on = (provider: string, model: string, thinking = "high") => ({ provider, model, thinking }) as Choice;
	assert.deepEqual(movedTo("b", rows, on("a", "sol"), null), on("b", "sol"));
	assert.deepEqual(
		movedTo("b", rows, on("c", "opus"), on("a", "sol", "low")),
		on("b", "sol"),
		"the other role's model, its own level",
	);
	assert.deepEqual(movedTo("c", rows, on("a", "sol"), on("b", "luna")), on("c", "opus"), "else the first offered");
	assert.deepEqual(movedTo("a", rows, null, null), on("a", "sol", "medium"));
	assert.equal(movedTo("empty", rows, null, null), undefined);
	assert.equal(movedTo("gone", rows, null, null), undefined);
});

it("shows the login a spawn takes: the one named, else the last of its provider's", () => {
	const codex = "pi.providers.openai-codex";
	const accounts = [
		{ login: "b", mark: codex },
		{ login: "a", mark: codex },
		{ login: "z", mark: "pi.providers.anthropic" },
		{ mark: codex },
	];
	assert.equal(loginOf({ provider: "openai-codex", login: "a" }, accounts), "a");
	assert.equal(loginOf({ provider: "openai-codex" }, accounts), "b");
	assert.equal(loginOf({ provider: "openai-codex", login: "gone" }, accounts), "b");
	assert.equal(
		loginOf({ provider: "openai-codex", login: "z" }, accounts),
		"b",
		"another provider's login is none of it",
	);
	assert.equal(loginOf({ provider: "xai" }, accounts), undefined);
});
