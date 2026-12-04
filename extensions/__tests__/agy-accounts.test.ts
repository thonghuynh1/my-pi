import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { AccountsModal, actionForKey, agyUsageText, buildAccountView, type AccountRow } from "../account.ts";
import {
  lastKnownUsage, loadAgyAccounts, parseAgyAccounts, parseKeyringOutput, reconcileAgyAccounts, saveAgyAccounts,
  withAgyAccountStates, withAgyUsage, type AgyAccounts,
} from "../lib/agy-accounts.ts";
import { compactFooterRows, usageTable, type ProviderState, type UsageMetric } from "../lib/provider-usage/model.ts";
import { providerReaders } from "../lib/provider-usage/readers.ts";

const NOW = Date.parse("2026-12-04T12:00:00Z");
const metric = (five: number, week: number, fiveReset = NOW + 3_600_000): UsageMetric => ({ kind: "quota", groups: [
  { id: "gemini", name: "Gemini Models", shortName: "AG Gemini", windows: [
    { id: "5h", label: "5h", usedPercent: five, resetsAt: fiveReset },
    { id: "week", label: "week", usedPercent: week, resetsAt: NOW + 86_400_000 },
  ] },
] });
const live: ProviderState = { id: "antigravity", name: "Antigravity", status: "available", value: metric(10, 20) };

test("reconcile keeps saved order, drops deleted logins, appends new ones, and tracks the keyring's active login", () => {
  const config: AgyAccounts = { active: "a@x", accounts: [{ email: "b@x", usage: { at: 1, value: metric(1, 2) } }, { email: "a@x" }, { email: "gone@x" }] };
  assert.deepEqual(reconcileAgyAccounts(config, { active: "c@x", saved: ["a@x", "b@x", "c@x"] }), {
    active: "c@x", accounts: [{ email: "b@x", usage: { at: 1, value: metric(1, 2) } }, { email: "a@x" }, { email: "c@x" }],
  });
  assert.deepEqual(reconcileAgyAccounts(config, { saved: ["a@x"] }), { accounts: [{ email: "a@x" }] });
});

test("config file round-trips and tolerates corrupt or foreign content", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "agy-accounts-"));
  try {
    const file = path.join(dir, "agy-accounts.json");
    assert.deepEqual(loadAgyAccounts(file), { accounts: [] });
    const value = withAgyUsage({ active: "a@x", accounts: [{ email: "a@x" }, { email: "b@x" }] }, "a@x", metric(5, 6), 42);
    saveAgyAccounts(value, file);
    assert.deepEqual(loadAgyAccounts(file), value);
    assert.deepEqual(parseAgyAccounts({ accounts: [{ email: "a@x", usage: { at: "x", value: {} } }, { email: "a@x" }, 7, { email: "" }] }), { accounts: [{ email: "a@x" }] });
    assert.deepEqual(parseAgyAccounts({ accounts: [{ email: "a@x", usage: { at: 1, value: { kind: "quota", groups: [null] } } }] }), { accounts: [{ email: "a@x" }] });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("keyring output accepts PowerShell's single-value and empty shapes", () => {
  assert.deepEqual(parseKeyringOutput('{"active":"a@x","saved":"a@x"}'), { active: "a@x", saved: ["a@x"] });
  assert.deepEqual(parseKeyringOutput('{"active":null,"saved":["b@x","a@x"]}'), { saved: ["a@x", "b@x"] });
  assert.throws(() => parseKeyringOutput("not json"));
});

test("last-known usage treats windows past their reset as empty", () => {
  const value = lastKnownUsage(metric(80, 50, NOW - 1), NOW);
  assert.deepEqual(value.kind === "quota" && value.groups[0].windows.map((w) => [w.id, w.usedPercent, w.resetsAt]), [["5h", 0, undefined], ["week", 50, NOW + 86_400_000]]);
});

test("footer shows every saved agy account from usage recorded under its own email", () => {
  const states = [live];
  assert.equal(withAgyAccountStates(states, { active: "a@x", accounts: [{ email: "a@x" }] }, NOW), states);
  const config: AgyAccounts = { active: "b@x", accounts: [
    { email: "a@x", usage: { at: NOW - 60_000, value: metric(95, 40, NOW - 1) } },
    { email: "b@x", usage: { at: NOW - 1_000, value: metric(30, 50) } },
    { email: "c@x" },
  ] };
  const composed = withAgyAccountStates(states, config, NOW);
  assert.deepEqual(composed.map((s) => [s.id, s.name, s.status]), [["antigravity-1", "AG 1", "available"], ["antigravity-2", "AG 2", "available"], ["antigravity-3", "AG 3", "error"]]);
  // The monitor's live value (10%/20%) may predate a switch, so it is never shown under an account name.
  assert.equal(compactFooterRows(composed)[0], "AG 1 ▱▱▱▱▱▱▱ 0%/40%*  2 ▰▰▱▱▱▱▱ 30%/50%");
  const old = withAgyAccountStates(states, { ...config, accounts: config.accounts.map((a) => a.email === "b@x" ? { ...a, usage: { ...a.usage!, at: NOW - 11 * 60_000 } } : a) }, NOW);
  assert.match(compactFooterRows(old)[0], /2 \S+ 30%\/50%\*$/);
  assert.equal(compactFooterRows([live])[0], "AG ▰▱▱▱▱▱▱ 10%/20%");
  const twoGroups: UsageMetric = { kind: "quota", groups: [...(metric(1, 2) as Extract<UsageMetric, { kind: "quota" }>).groups,
    { id: "third-party", name: "Claude and GPT models", shortName: "AG Claude/GPT", windows: [{ id: "5h", label: "5h", usedPercent: 0 }] }] };
  const table = usageTable(withAgyAccountStates(states, withAgyUsage(config, "b@x", twoGroups, NOW), NOW), NOW);
  assert.ok(table.some((line) => line.startsWith("AG 2 Gemini")) && table.some((line) => line.startsWith("AG 2 Cl/GPT ")));
});

test("an active login missing from the saved list keeps its live chip first", () => {
  const composed = withAgyAccountStates([live], { active: "new@x", accounts: [{ email: "a@x" }, { email: "b@x" }] }, NOW);
  assert.deepEqual(composed.map((s) => s.name), ["Antigravity", "AG 1", "AG 2"]);
});

test("accounts modal: Enter switches agy to a saved account; the active login cannot be switched to or removed", () => {
  const view = buildAccountView({ slots: [], identities: new Map(), claude: [],
    agy: { active: "a@x", accounts: [{ email: "a@x" }, { email: "b@x", usage: { at: NOW, value: metric(10, 20) } }] } });
  const agyRows = view.rows.filter((r) => r.kind === "agy" || r.kind === "agy-add");
  assert.deepEqual(agyRows.map((r) => r.kind === "agy" ? [r.account.email, r.active] : r.kind), [["a@x", true], ["b@x", false], "agy-add"]);
  const [active, other, add] = agyRows as AccountRow[];
  assert.deepEqual(actionForKey(other, "enter"), { kind: "agy-switch", email: "b@x" });
  assert.deepEqual(actionForKey(other, "x"), { kind: "agy-remove", email: "b@x" });
  assert.equal(actionForKey(active, "enter"), undefined);
  assert.equal(actionForKey(active, "x"), undefined);
  assert.deepEqual(actionForKey(active, "a"), { kind: "agy-add" });
  assert.deepEqual(actionForKey(add, "enter"), { kind: "agy-add" });
  assert.equal(agyUsageText((other as Extract<AccountRow, { kind: "agy" }>).account, NOW), "Gemini 10%/20% used (5h/wk)");
  const theme = { fg: (_c: string, s: string) => s, bold: (s: string) => s } as never;
  const lines = new AccountsModal(theme, view, () => {}, () => {}, () => {}, 0).render(120).join("\n");
  assert.match(lines, /ANTIGRAVITY ACCOUNTS/);
  assert.match(lines, /b@x/);
});

test("the agy reader reports each live read without letting a failed report fail the read", async () => {
  const seen: UsageMetric[] = [];
  const agy = { status: "SUCCESS", command: { name: "usage", data: { groups: [{ name: "Gemini Models", buckets: [{ window: "5h", remaining_fraction: 0.5 }] }] } } };
  const run = async () => agy;
  const reader = (begin: () => Promise<(value: UsageMetric) => Promise<void>>) => providerReaders(run, async () => ({}), async () => ({}), [], { agyUsage: begin }).find((r) => r.id === "antigravity")!;
  const value = await reader(async () => async (v) => { seen.push(v); }).read(new AbortController().signal);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(seen, [value]);
  assert.deepEqual(await reader(async () => { throw new Error("keyring down"); }).read(new AbortController().signal), value);
  assert.deepEqual(await reader(async () => async () => { throw new Error("write failed"); }).read(new AbortController().signal), value);
});
