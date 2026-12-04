import { execFile } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { writeAtomicJson } from "./durable-file.mjs";
import type { ProviderState, UsageMetric } from "./provider-usage/model.ts";

// The agy CLI keeps one Google login in the Windows Credential Manager entry
// `gemini:antigravity`. Each saved account is a verbatim copy of that entry
// under `my-pi/agy:<email>`; switching copies one back. Token bytes stay inside
// the PowerShell helper. The JSON file holds only order, the last observed
// active email, and last-seen usage; the keyring is the source of truth.

export const AGY_SWITCHED = "agy-account:switched";

export type AgyAccount = { email: string; usage?: { at: number; value: UsageMetric } };
export type AgyAccounts = { active?: string; accounts: AgyAccount[] };
export type AgyKeyring = { active?: string; saved: string[] };
export type AgyKeyringOp = { op: "list" } | { op: "switch" | "remove" | "signout"; email: string };

export function agyAccountsFile(agentDir: string = getAgentDir()): string {
  return path.join(agentDir, "agy-accounts.json");
}

const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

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

// Keeps the existing order for logins still saved and appends new ones.
export function reconcileAgyAccounts(config: AgyAccounts, keyring: AgyKeyring): AgyAccounts {
  const saved = new Set(keyring.saved);
  const kept = config.accounts.filter((a) => saved.has(a.email));
  const added = keyring.saved.filter((email) => !kept.some((a) => a.email === email)).map((email) => ({ email }));
  return { ...(keyring.active ? { active: keyring.active } : {}), accounts: [...kept, ...added] };
}

export function withAgyUsage(config: AgyAccounts, email: string, value: UsageMetric, at: number): AgyAccounts {
  return { ...config, accounts: config.accounts.map((a) => (a.email === email ? { ...a, usage: { at, value } } : a)) };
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

// With two or more saved accounts, each one is shown from the usage recorded
// under its own email, never from the monitor's live value: that value may
// belong to the account signed in before a switch. The live state stays only
// when the signed-in login is not saved yet.
export function withAgyAccountStates(states: readonly ProviderState[], config: AgyAccounts, now: number): readonly ProviderState[] {
  const index = states.findIndex((s) => s.id === "antigravity");
  if (index < 0 || config.accounts.length < 2) return states;
  const accounts = config.accounts.map((account, i): ProviderState => {
    const id = `antigravity-${i + 1}` as const;
    const name = `AG ${i + 1}`;
    if (!account.usage) return { id, name, status: "error", error: "Usage not seen yet; switch to it once" };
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

const KEYRING_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
trap { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }
Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices;
public static class AgyCred {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  struct CRED { public int Flags; public int Type; public string TargetName; public string Comment; public long LastWritten; public int CredentialBlobSize; public IntPtr CredentialBlob; public int Persist; public int AttributeCount; public IntPtr Attributes; public string TargetAlias; public string UserName; }
  [DllImport("advapi32", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool CredRead(string target, int type, int flags, out IntPtr cred);
  [DllImport("advapi32", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool CredWrite(ref CRED cred, int flags);
  [DllImport("advapi32", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool CredDelete(string target, int type, int flags);
  [DllImport("advapi32", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool CredEnumerate(string filter, int flags, out int count, out IntPtr creds);
  [DllImport("advapi32")] static extern void CredFree(IntPtr p);
  static Exception Fail() { return new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error()); }
  public static byte[] Read(string target) {
    IntPtr p;
    if (!CredRead(target, 1, 0, out p)) { if (Marshal.GetLastWin32Error() == 1168) return null; throw Fail(); }
    try { var c = (CRED)Marshal.PtrToStructure(p, typeof(CRED)); var b = new byte[c.CredentialBlobSize]; Marshal.Copy(c.CredentialBlob, b, 0, b.Length); return b; }
    finally { CredFree(p); }
  }
  public static void Write(string target, string user, byte[] blob) {
    var c = new CRED(); c.Type = 1; c.TargetName = target; c.UserName = user; c.Persist = 2; c.CredentialBlobSize = blob.Length;
    c.CredentialBlob = Marshal.AllocHGlobal(blob.Length);
    try { Marshal.Copy(blob, 0, c.CredentialBlob, blob.Length); if (!CredWrite(ref c, 0)) throw Fail(); }
    finally { Marshal.FreeHGlobal(c.CredentialBlob); }
  }
  public static void Delete(string target) { if (!CredDelete(target, 1, 0) && Marshal.GetLastWin32Error() != 1168) throw Fail(); }
  public static string[] List(string filter) {
    int n; IntPtr p;
    if (!CredEnumerate(filter, 0, out n, out p)) { if (Marshal.GetLastWin32Error() == 1168) return new string[0]; throw Fail(); }
    try { var r = new string[n]; for (int i = 0; i < n; i++) { var c = (CRED)Marshal.PtrToStructure(Marshal.ReadIntPtr(p, i * IntPtr.Size), typeof(CRED)); r[i] = c.TargetName; } return r; }
    finally { CredFree(p); }
  }
}
"@
$Active = 'gemini:antigravity'
$Prefix = 'my-pi/agy:'
function EmailOf([byte[]]$b) {
  if ($b -eq $null) { return $null }
  $s = [Text.Encoding]::UTF8.GetString($b)
  if ($s.StartsWith('go-keyring-base64:')) { $s = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($s.Substring(18))) }
  $e = ($s | ConvertFrom-Json).id_token_email
  if ([string]::IsNullOrWhiteSpace($e)) { throw 'The agy login has no account email' }
  return $e.ToLowerInvariant()
}
function SaveActive {
  $b = [AgyCred]::Read($Active)
  if ($b -eq $null) { return $null }
  $e = EmailOf $b
  [AgyCred]::Write($Prefix + $e, $e, $b)
  $r = [AgyCred]::Read($Prefix + $e)
  if ($r -eq $null -or [Convert]::ToBase64String($r) -ne [Convert]::ToBase64String($b)) { throw "Saving the login for $e did not read back" }
  return $e
}
$email = $env:AGY_KEYRING_EMAIL
switch ($env:AGY_KEYRING_OP) {
  'list' { $current = SaveActive }
  'switch' {
    $null = SaveActive
    $b = [AgyCred]::Read($Prefix + $email)
    if ($b -eq $null) { throw "No saved agy login for $email" }
    [AgyCred]::Write($Active, 'antigravity', $b)
    $current = EmailOf ([AgyCred]::Read($Active))
    if ($current -ne $email) { throw "agy still reports $current after switching" }
  }
  'signout' {
    $saved = SaveActive
    if ($saved -ne $email) { throw "agy is signed in as $saved, not $email; reopen /account" }
    [AgyCred]::Delete($Active)
    $current = $null
  }
  'remove' {
    $current = SaveActive
    if ($current -eq $email) { throw "$email is signed in to agy; switch to another account first" }
    [AgyCred]::Delete($Prefix + $email)
  }
  default { throw "Unknown operation $($env:AGY_KEYRING_OP)" }
}
$names = @([AgyCred]::List($Prefix + '*') | ForEach-Object { $_.Substring($Prefix.Length) })
[Console]::Out.Write((ConvertTo-Json -Compress -InputObject @{ active = $current; saved = $names }))
`;

export function parseKeyringOutput(stdout: string): AgyKeyring {
  const data = record(JSON.parse(stdout));
  const saved = Array.isArray(data.saved) ? data.saved : typeof data.saved === "string" ? [data.saved] : [];
  return {
    ...(typeof data.active === "string" && data.active ? { active: data.active } : {}),
    saved: saved.filter((email): email is string => typeof email === "string" && email.length > 0).sort(),
  };
}

export function runAgyKeyring(request: AgyKeyringOp): Promise<AgyKeyring> {
  if (process.platform !== "win32") return Promise.reject(new Error("agy account switching uses the Windows Credential Manager"));
  const env = { ...process.env, AGY_KEYRING_OP: request.op, AGY_KEYRING_EMAIL: "email" in request ? request.email : "" };
  const encoded = Buffer.from(KEYRING_SCRIPT, "utf16le").toString("base64");
  return new Promise((resolve, reject) => {
    execFile("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded],
      { env, windowsHide: true, timeout: 30_000, maxBuffer: 1_048_576 }, (error, stdout, stderr) => {
        if (error) {
          reject(new Error(String(stderr).split(/\r?\n/).find((line) => line.trim())?.trim() || error.message));
          return;
        }
        try { resolve(parseKeyringOutput(String(stdout))); } catch { reject(new Error("Credential Manager helper returned invalid output")); }
      });
  });
}

// Every keyring operation first saves the signed-in login, so the copy under
// my-pi/agy stays current with agy's own token refreshes.
// The config is reloaded after the keyring call so a slow call does not
// overwrite usage another Pi session recorded meanwhile.
export async function syncAgyAccounts(request: AgyKeyringOp = { op: "list" }, file = agyAccountsFile(),
  update: (next: AgyAccounts) => AgyAccounts = (next) => next): Promise<AgyAccounts> {
  const keyring = await runAgyKeyring(request);
  const next = update(reconcileAgyAccounts(loadAgyAccounts(file), keyring));
  saveAgyAccounts(next, file);
  return next;
}

// Called before a live `agy /usage` read; the returned commit records the
// result only if the same login was signed in before and after the read.
// Does nothing until the user has saved an account through /account.
export async function beginAgyUsage(file = agyAccountsFile()): Promise<(value: UsageMetric) => Promise<void>> {
  if (process.platform !== "win32" || loadAgyAccounts(file).accounts.length === 0) return async () => {};
  const before = (await runAgyKeyring({ op: "list" })).active;
  return async (value) => {
    await syncAgyAccounts({ op: "list" }, file, (next) =>
      before && next.active === before ? withAgyUsage(next, before, value, Date.now()) : next);
  };
}
