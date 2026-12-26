import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { writeAtomicJson } from "./durable-file.mjs";
import type { ProviderState, UsageMetric } from "./provider-usage/model.ts";

// Accounts are switched only through agy's own /logout and /login; Pi never
// reads or copies agy's credentials. Each `agy /usage` read runs with a private
// --log-file, and the email agy logs for that run attributes the usage. The
// JSON file remembers every account seen, the last one signed in, and each
// account's last-seen usage.

export type AgyAccount = { email: string; usage?: { at: number; value: UsageMetric } };
export type AgyAccounts = { active?: string; accounts: AgyAccount[] };

export function agyAccountsFile(agentDir: string = getAgentDir()): string {
  return path.join(agentDir, "agy-accounts.json");
}

const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

function parseQuota(raw: unknown): UsageMetric | undefined {
  const data = record(raw);
  if (data.kind !== "quota" || !Array.isArray(data.groups)) return undefined;
  const groups = data.groups.map((rawGroup) => {
    const g = record(rawGroup);
    if (typeof g.id !== "string" || typeof g.name !== "string" || typeof g.shortName !== "string" || !Array.isArray(g.windows)) return undefined;
    const windows = g.windows.map((rawWindow) => {
      const w = record(rawWindow);
      if (typeof w.id !== "string" || typeof w.label !== "string" || typeof w.usedPercent !== "number" || !Number.isFinite(w.usedPercent)) return undefined;
      const resetsAt = typeof w.resetsAt === "number" && Number.isFinite(w.resetsAt) ? w.resetsAt : undefined;
      return { id: w.id, label: w.label, usedPercent: w.usedPercent, ...(resetsAt === undefined ? {} : { resetsAt }) };
    });
    if (windows.some((w) => !w)) return undefined;
    return { id: g.id, name: g.name, shortName: g.shortName, windows: windows as NonNullable<(typeof windows)[number]>[] };
  });
  if (!groups.length || groups.some((g) => !g)) return undefined;
  return { kind: "quota", groups: groups as NonNullable<(typeof groups)[number]>[] };
}

export function parseAgyAccounts(raw: unknown): AgyAccounts {
  const data = record(raw);
  const accounts: AgyAccount[] = [];
  for (const entry of Array.isArray(data.accounts) ? data.accounts : []) {
    const item = record(entry);
    if (typeof item.email !== "string" || !item.email || accounts.some((a) => a.email === item.email)) continue;
    const usage = record(item.usage);
    const value = parseQuota(usage.value);
    const valid = typeof usage.at === "number" && Number.isFinite(usage.at) && value;
    accounts.push({ email: item.email, ...(valid ? { usage: { at: usage.at as number, value } } : {}) });
  }
  return { ...(typeof data.active === "string" && data.active ? { active: data.active } : {}), accounts };
}

export function loadAgyAccounts(file = agyAccountsFile()): AgyAccounts {
  try {
    return parseAgyAccounts(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    return { accounts: [] };
  }
}

export function saveAgyAccounts(value: AgyAccounts, file = agyAccountsFile()): void {
  writeAtomicJson(file, value);
}

// agy logs `applyAuthResult: email=<email>` once it has signed in for a run.
export function agyLogEmail(log: string): string | undefined {
  const matches = [...log.matchAll(/applyAuthResult: email=([^\s,]+@[^\s,]+)/g)];
  return matches.at(-1)?.[1]?.toLowerCase();
}

// Enrolls a newly seen account at the end of the list and marks it signed in.
export function withAgyRead(config: AgyAccounts, email: string, value: UsageMetric, at: number): AgyAccounts {
  const usage = { at, value };
  const known = config.accounts.some((a) => a.email === email);
  return {
    active: email,
    accounts: known ? config.accounts.map((a) => (a.email === email ? { ...a, usage } : a)) : [...config.accounts, { email, usage }],
  };
}

export function forgetAgyAccount(config: AgyAccounts, email: string): AgyAccounts {
  const accounts = config.accounts.filter((a) => a.email !== email);
  return { ...(config.active && config.active !== email ? { active: config.active } : {}), accounts };
}

// The config is reloaded at write time so concurrent Pi sessions keep each other's reads.
export async function recordAgyRead(email: string, value: UsageMetric, file = agyAccountsFile()): Promise<void> {
  saveAgyAccounts(withAgyRead(loadAgyAccounts(file), email, value, Date.now()), file);
}

// Windows whose reset time has passed are back to zero; their next reset is unknown.
export function lastKnownUsage(value: UsageMetric, now: number): UsageMetric {
  if (value.kind !== "quota") return value;
  return { ...value, groups: value.groups.map((g) => ({
    ...g, windows: g.windows.map((w) => (w.resetsAt !== undefined && w.resetsAt <= now ? { id: w.id, label: w.label, usedPercent: 0 } : w)),
  })) };
}

// Usage recorded for the signed-in account within this window counts as live.
export const AGY_LIVE_MS = 600_000;

// With two or more known accounts, each one is shown from the usage recorded
// under its own email, never from the monitor's live value: that value may
// belong to the account signed in before a switch. The live state stays only
// when no account has been attributed yet.
export function withAgyAccountStates(states: readonly ProviderState[], config: AgyAccounts, now: number): readonly ProviderState[] {
  const index = states.findIndex((s) => s.id === "antigravity");
  if (index < 0 || config.accounts.length < 2) return states;
  const accounts = config.accounts.map((account, i): ProviderState => {
    const id = `antigravity-${i + 1}` as const;
    const name = `AG ${i + 1}`;
    if (!account.usage) return { id, name, status: "error", error: "Usage not seen yet; sign in to it once" };
    const live = account.email === config.active && now - account.usage.at < AGY_LIVE_MS;
    return { id, name, status: "available", ...(live ? {} : { error: "Last known usage" }),
      value: lastKnownUsage(account.usage.value, now), lastSuccess: account.usage.at, lastAttempt: account.usage.at };
  });
  if (!config.active || !config.accounts.some((a) => a.email === config.active)) accounts.unshift(states[index]);
  return [...states.slice(0, index), ...accounts, ...states.slice(index + 1)];
}

let snapshot: { file: string; mtimeMs: number; value: AgyAccounts } | undefined;
// Render-path read: reparses only when the file changes.
export function agyAccountsSnapshot(file = agyAccountsFile()): AgyAccounts {
  let mtimeMs: number;
  try {
    mtimeMs = statSync(file).mtimeMs;
  } catch {
    return { accounts: [] };
  }
  if (snapshot?.file !== file || snapshot.mtimeMs !== mtimeMs) snapshot = { file, mtimeMs, value: loadAgyAccounts(file) };
  return snapshot.value;
}
