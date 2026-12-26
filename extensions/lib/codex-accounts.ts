import { mkdirSync, readFileSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { BUILTIN_CODEX, type CodexPaths, type CodexSlot } from "../../pi-roam/usage/core/codex-slots.ts";
import { formatModelRef, type ModelRef, parseModelRef, readSubagentDefault, writeSubagentDefault } from "../../pi-roam/subagent-default/core/model-ref.ts";

// Which logins there are and whose they are is shared with the Pi Roam plugin, in pi-roam/usage/core/.
export {
  BUILTIN_CODEX, type CodexIdentity, type CodexPaths, type CodexSlot, defaultCodexPaths, identityFromAccessToken, loadCodexSlots, slotIdentity,
} from "../../pi-roam/usage/core/codex-slots.ts";

// Pi has one built-in Codex provider (`openai-codex`) with one auth.json slot.
// Extra ChatGPT accounts become clone providers (`codex-2`, `codex-3`, ...),
// each with its own auth.json slot, so the main session and subagents can run
// on different accounts at the same time. Pi owns login and token refresh for
// every slot; this module only tracks slot ids, labels, and role settings.

export interface CodexSlotConfig {
  slots: CodexSlot[];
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

function writeJson(file: string, value: unknown, mode?: number): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, mode === undefined ? "utf8" : { encoding: "utf8", mode });
}

export function saveCodexSlots(configFile: string, slots: CodexSlot[]): void {
  writeJson(configFile, { slots: slots.map((s) => ({ provider: s.provider, ...(s.label ? { label: s.label } : {}) })) });
}

export function nextSlotId(slots: CodexSlot[]): string {
  const used = new Set(slots.map((s) => s.provider));
  for (let n = 2; ; n++) if (!used.has(`codex-${n}`)) return `codex-${n}`;
}

export function isCodexProvider(provider: string | undefined, slots: CodexSlot[]): boolean {
  return provider !== undefined && slots.some((slot) => slot.provider === provider);
}

// Two slots holding the same ChatGPT login would each refresh it, and OpenAI
// rejects reused refresh tokens, logging both out.
export function duplicateSlots(identities: Map<string, { key: string } | undefined>): string[][] {
  const byKey = new Map<string, string[]>();
  for (const [provider, identity] of identities) {
    if (!identity) continue;
    byKey.set(identity.key, [...(byKey.get(identity.key) ?? []), provider]);
  }
  return [...byKey.values()].filter((group) => group.length > 1);
}

// ---- auth.json writes -------------------------------------------------------

// Same lock Pi's auth storage uses (proper-lockfile: an `auth.json.lock` dir).
const LOCK_STALE_MS = 10_000;
const LOCK_TIMEOUT_MS = 5_000;

export async function withAuthLock<T>(authFile: string, fn: () => T): Promise<T> {
  const lockDir = `${authFile}.lock`;
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  for (;;) {
    try {
      mkdirSync(lockDir);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      try {
        if (Date.now() - statSync(lockDir).mtimeMs > LOCK_STALE_MS) rmdirSync(lockDir);
      } catch {
        // Lock vanished between checks; retry.
      }
      if (Date.now() > deadline) throw new Error(`auth.json is locked by another Pi process (${lockDir})`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  try {
    return fn();
  } finally {
    try {
      rmdirSync(lockDir);
    } catch {
      // Already released.
    }
  }
}

export async function removeSlotLogin(authFile: string, provider: string): Promise<void> {
  if (provider === BUILTIN_CODEX) throw new Error("Use /logout for the built-in openai-codex login");
  await withAuthLock(authFile, () => {
    const auth = readJson(authFile);
    if (!(provider in auth)) return;
    delete auth[provider];
    writeJson(authFile, auth, 0o600);
  });
}

// ---- roles ----------------------------------------------------------------

// The model setting is shared with the Pi Roam plugin: the code lives in pi-roam/subagent-default/core/.
export { formatModelRef, type ModelRef, parseModelRef, readSubagentDefault, writeSubagentDefault };

// Moving a role to another account keeps its model and thinking level when
// they are already Codex; otherwise it borrows the other role's Codex model.
export function retargetRole(current: ModelRef | undefined, fallback: ModelRef | undefined, provider: string, slots: CodexSlot[], firstModel: string | undefined): ModelRef | undefined {
  const source = current && isCodexProvider(current.provider, slots) ? current : fallback && isCodexProvider(fallback.provider, slots) ? { ...fallback, thinking: current?.thinking ?? fallback.thinking } : undefined;
  const model = source?.model ?? firstModel;
  if (!model) return undefined;
  const thinking = source?.thinking ?? current?.thinking;
  return { provider, model, ...(thinking ? { thinking } : {}) };
}

export function readMainDefault(settingsFile: string): ModelRef | undefined {
  const settings = readJson(settingsFile);
  return typeof settings.defaultProvider === "string" && typeof settings.defaultModel === "string"
    ? { provider: settings.defaultProvider, model: settings.defaultModel }
    : undefined;
}

// Pi's settings manager persists only the fields it changed, so editing these
// two keys does not race other settings.
export function writeMainDefault(settingsFile: string, ref: ModelRef): void {
  const settings = readJson(settingsFile);
  writeJson(settingsFile, { ...settings, defaultProvider: ref.provider, defaultModel: ref.model });
}

// Models-store snapshot of the built-in Codex catalog (Pi refreshes it from the
// network). Clones copy it so they offer exactly the same models.
export function storedCodexModels(agentDir: string): Record<string, unknown>[] {
  const entry = readJson(path.join(agentDir, "models-store.json"))[BUILTIN_CODEX];
  const models = isRecord(entry) && Array.isArray(entry.models) ? entry.models : [];
  return models.filter((m): m is Record<string, unknown> => isRecord(m) && typeof m.id === "string");
}
