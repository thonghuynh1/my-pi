import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { AccountsModal, actionForKey, agyUsageText, buildAccountView, type AccountRow } from "../account.ts";
import {
  agyLogEmail, forgetAgyAccount, lastKnownUsage, loadAgyAccounts, parseAgyAccounts, saveAgyAccounts,
  withAgyAccountStates, withAgyRead, type AgyAccounts,
} from "../../pi-roam/usage/core/agy-accounts.ts";
import { compactFooterRows, usageTable, type ProviderState, type UsageMetric } from "../../pi-roam/usage/core/model.ts";
import { providerReaders, type ProcessRequest } from "../../pi-roam/usage/core/readers.ts";

const NOW = Date.parse("2026-12-04T12:00:00Z");
const metric = (five: number, week: number, fiveReset = NOW + 3_600_000): UsageMetric => ({ kind: "quota", groups: [
  { id: "gemini", name: "Gemini Models", shortName: "AG Gemini", windows: [
    { id: "5h", label: "5h", usedPercent: five, resetsAt: fiveReset },
    { id: "week", label: "week", usedPercent: week, resetsAt: NOW + 86_400_000 },
  ] },
] });
const live: ProviderState = { id: "antigravity", name: "Antigravity", status: "available", value: metric(10, 20) };

test("each attributed read enrolls new accounts at the end and marks the account signed in", () => {
  const config: AgyAccounts = { active: "a@x", accounts: [{ email: "a@x" }, { email: "b@x", usage: { at: 1, value: metric(1, 2) } }] };
  assert.deepEqual(withAgyRead(config, "b@x", metric(3, 4), 9), { active: "b@x", accounts: [{ email: "a@x" }, { email: "b@x", usage: { at: 9, value: metric(3, 4) } }] });
  assert.deepEqual(withAgyRead(config, "c@x", metric(5, 6), 9).accounts.map((a) => a.email), ["a@x", "b@x", "c@x"]);
  assert.deepEqual(forgetAgyAccount(config, "b@x"), { active: "a@x", accounts: [{ email: "a@x" }] });
  assert.deepEqual(forgetAgyAccount(config, "a@x"), { accounts: [config.accounts[1]] });
});

test("config file round-trips and tolerates corrupt or foreign content", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "agy-accounts-"));
  try {
    const file = path.join(dir, "agy-accounts.json");
    assert.deepEqual(loadAgyAccounts(file), { accounts: [] });
    const value = withAgyRead({ accounts: [{ email: "b@x" }] }, "a@x", metric(5, 6), 42);
    saveAgyAccounts(value, file);
    assert.deepEqual(loadAgyAccounts(file), value);
    assert.deepEqual(parseAgyAccounts({ accounts: [{ email: "a@x", usage: { at: "x", value: {} } }, { email: "a@x" }, 7, { email: "" }] }), { accounts: [{ email: "a@x" }] });
    assert.deepEqual(parseAgyAccounts({ accounts: [{ email: "a@x", usage: { at: 1, value: { kind: "quota", groups: [null] } } }] }), { accounts: [{ email: "a@x" }] });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the signed-in email comes from the last auth line agy logs for the run", () => {
  assert.equal(agyLogEmail("I1204 x.go:1] applyAuthResult: email=Old@X.com, authMethod=consumer\nI1204 applyAuthResult: email=new@x.com, authMethod=consumer"), "new@x.com");
  assert.equal(agyLogEmail("Print mode: not authenticated"), undefined);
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
  const table = usageTable(withAgyAccountStates(states, withAgyRead(config, "b@x", twoGroups, NOW), NOW), NOW);
  assert.ok(table.some((line) => line.startsWith("AG 2 Gemini")) && table.some((line) => line.startsWith("AG 2 Cl/GPT ")));
});

test("an active login missing from the saved list keeps its live chip first", () => {
  const composed = withAgyAccountStates([live], { active: "new@x", accounts: [{ email: "a@x" }, { email: "b@x" }] }, NOW);
  assert.deepEqual(composed.map((s) => s.name), ["Antigravity", "AG 1", "AG 2"]);
});

test("accounts modal: Enter opens agy sign-in for another account; the signed-in one cannot be forgotten", () => {
  const view = buildAccountView({ slots: [], identities: new Map(), claude: [],
    agy: { active: "a@x", accounts: [{ email: "a@x" }, { email: "b@x", usage: { at: NOW, value: metric(10, 20) } }] } });
  const agyRows = view.rows.filter((r) => r.kind === "agy" || r.kind === "agy-add");
  assert.deepEqual(agyRows.map((r) => r.kind === "agy" ? [r.account.email, r.active] : r.kind), [["a@x", true], ["b@x", false], "agy-add"]);
  const [active, other, add] = agyRows as AccountRow[];
  assert.deepEqual(actionForKey(other, "enter"), { kind: "agy-switch", email: "b@x" });
  assert.deepEqual(actionForKey(other, "x"), { kind: "agy-forget", email: "b@x" });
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

test("the agy reader attributes each read by the email in its private agy log, then deletes the log", async () => {
  const seen: [string, UsageMetric][] = [];
  const requests: ProcessRequest[] = [];
  const agy = { status: "SUCCESS", command: { name: "usage", data: { groups: [{ name: "Gemini Models", buckets: [{ window: "5h", remaining_fraction: 0.5 }] }] } } };
  const run = async (request: ProcessRequest) => {
    requests.push(request);
    const log = request.args[request.args.indexOf("--log-file") + 1];
    writeFileSync(log, "applyAuthResult: email=B@x.com, authMethod=consumer\n");
    return agy;
  };
  const reader = (report: (email: string, value: UsageMetric) => Promise<void>) =>
    providerReaders(run, async () => ({}), async () => ({}), [], { agyUsage: report }).find((r) => r.id === "antigravity")!;
  const value = await reader(async (email, v) => { seen.push([email, v]); }).read(new AbortController().signal);
  assert.deepEqual(seen, [["b@x.com", value]]);
  const log = requests[0].args.at(-1)!;
  assert.deepEqual(requests[0].args.slice(0, 5), ["-p", "/usage", "--output-format", "json", "--log-file"]);
  assert.equal(existsSync(log), false);
  assert.deepEqual(await reader(async () => { throw new Error("write failed"); }).read(new AbortController().signal), value);
});
