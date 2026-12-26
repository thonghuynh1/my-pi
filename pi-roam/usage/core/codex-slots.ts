// The Codex logins pi has: the built-in one and clones of it, and whose account each is.

import { readFileSync } from "node:fs";
import path from "node:path";
import { getAgentDir } from "./agent-dir.ts";

export const BUILTIN_CODEX = "openai-codex";

export interface CodexSlot {
  provider: string;
  label?: string;
}

export interface CodexIdentity {
  key: string;
  email?: string;
  plan?: string;
}

export interface CodexPaths {
  agentDir: string;
  authFile: string;
  configFile: string;
  settingsFile: string;
  subagentModelsFile: string;
}

export function defaultCodexPaths(agentDir: string = getAgentDir()): CodexPaths {
  return {
    agentDir,
    authFile: path.join(agentDir, "auth.json"),
    configFile: path.join(agentDir, "codex-slots.json"),
    settingsFile: path.join(agentDir, "settings.json"),
    subagentModelsFile: path.join(agentDir, "agents", "models.json"),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readJson(file: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

const SLOT_ID = /^codex-\d+$/;

// The built-in slot always comes first; config only adds clones and labels.
export function loadCodexSlots(configFile: string): CodexSlot[] {
  const raw = readJson(configFile).slots;
  const seen = new Set<string>([BUILTIN_CODEX]);
  const builtin: CodexSlot = { provider: BUILTIN_CODEX };
  const clones: CodexSlot[] = [];
  for (const entry of Array.isArray(raw) ? raw : []) {
    if (!isRecord(entry) || typeof entry.provider !== "string") continue;
    const label = typeof entry.label === "string" && entry.label.trim() ? entry.label.trim() : undefined;
    if (entry.provider === BUILTIN_CODEX) {
      if (label) builtin.label = label;
      continue;
    }
    if (!SLOT_ID.test(entry.provider) || seen.has(entry.provider)) continue;
    seen.add(entry.provider);
    clones.push({ provider: entry.provider, ...(label ? { label } : {}) });
  }
  return [builtin, ...clones];
}

// ---- identity -------------------------------------------------------------

function decodeJwtPayload(token: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8"));
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

// Unverified JWT claims; used only to label slots and spot duplicates.
export function identityFromAccessToken(access: string, accountId?: string): CodexIdentity {
  const payload = decodeJwtPayload(access);
  const profile = isRecord(payload["https://api.openai.com/profile"]) ? payload["https://api.openai.com/profile"] : {};
  const auth = isRecord(payload["https://api.openai.com/auth"]) ? payload["https://api.openai.com/auth"] : {};
  const str = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined);
  const email = str(profile.email);
  const plan = str(auth.chatgpt_plan_type);
  const account = str(accountId) ?? str(auth.chatgpt_account_id);
  const user = str(auth.chatgpt_user_id) ?? str(payload.sub);
  return { key: `${account ?? "?"}|${email ?? user ?? "?"}`, ...(email ? { email } : {}), ...(plan ? { plan } : {}) };
}

export function slotIdentity(authFile: string, provider: string): CodexIdentity | undefined {
  const credential = readJson(authFile)[provider];
  if (!isRecord(credential) || credential.type !== "oauth" || typeof credential.access !== "string") return undefined;
  return identityFromAccessToken(credential.access, typeof credential.accountId === "string" ? credential.accountId : undefined);
}
