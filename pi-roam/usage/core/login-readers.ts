// Usage read with a login pi or Pi Roam holds, straight from its provider: no command line of the provider's needed.

import { createHash } from "node:crypto";
import { createCodexUsageReader } from "./codex.ts";
import { parseClaudeApi, parseCodex, parseRadius, type UsageMetric } from "./model.ts";
import { type ProviderReader, UsageReadError } from "./readers.ts";
import { type UsageScope, usageScope } from "./scope.ts";

export type LoginProvider = "openai-codex" | "anthropic" | "radius";

export interface Login {
  /** Its own id, the same while it is signed in anew. */
  id: string;
  provider: LoginProvider;
  name: string;
  /** Its access token, fresh. */
  token(): Promise<string | undefined>;
}

const MAX_BYTES = 262_144;
const digest = (value: string) => createHash("sha256").update(value).digest("hex");

class LimitedError extends UsageReadError {
  readonly retryAfterMs: number;
  constructor(message: string, retryAfterMs: number) {
    super(message);
    this.retryAfterMs = retryAfterMs;
  }
}

async function json(name: string, url: string, headers: Record<string, string>, signal: AbortSignal, fetcher: typeof globalThis.fetch): Promise<unknown> {
  let response: Response;
  try {
    response = await fetcher(url, { headers: { Accept: "application/json", ...headers }, redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]) });
  } catch {
    throw new UsageReadError(`${name} could not be reached`);
  }
  if (response.status !== 200) await response.body?.cancel();
  if (response.status === 401 || response.status === 403) throw new UsageReadError(`${name} refused the login; sign in to it again`);
  if (response.status === 429) {
    const seconds = Number(response.headers.get("retry-after"));
    throw new LimitedError(`${name} limits how often usage is read; trying again later`, Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 0);
  }
  if (response.status !== 200) throw new UsageReadError(`${name} answered ${response.status}`);
  const text = await response.text();
  if (text.length > MAX_BYTES) throw new UsageReadError(`${name} answered too much`);
  try {
    return JSON.parse(text);
  } catch {
    throw new UsageReadError(`${name} answered something else than its usage`);
  }
}

/** The reader of `login`'s usage; its readings are kept under the login, or for Codex under the account. */
export function loginReader(login: Login, fetcher: typeof globalThis.fetch = globalThis.fetch): ProviderReader {
  const { id, provider, name } = login;
  const token = async () => {
    const value = await login.token();
    if (value === undefined) throw new UsageReadError(`${name} is signed out; sign in to it again`);
    return value;
  };
  const read = async (signal: AbortSignal): Promise<UsageMetric> => {
    if (provider === "openai-codex") {
      const reader = createCodexUsageReader({ apiKey: token, fetch: fetcher, fallback: async () => { throw new UsageReadError(`${name} is signed out`); } });
      return parseCodex(await reader(signal), name);
    }
    const headers = { Authorization: `Bearer ${await token()}` };
    return provider === "anthropic"
      ? parseClaudeApi(await json(name, "https://api.anthropic.com/api/oauth/usage", { ...headers, "anthropic-beta": "oauth-2025-04-20" }, signal, fetcher))
      : parseRadius(await json(name, "https://radius.pi.dev/v1/billing", headers, signal, fetcher));
  };
  const scope = async (): Promise<UsageScope> => {
    const value = await token();
    if (provider === "openai-codex") return usageScope("codex", undefined, { codexApiKey: async () => value })();
    const key = digest(JSON.stringify(["provider-usage-login-v1", provider, id]));
    return { key, generation: digest(key + digest(value)), identity: "known" };
  };
  return {
    id: `pi-${id}`,
    name,
    scope,
    read: async (signal) => {
      try {
        return await read(signal);
      } catch (error) {
        throw error instanceof UsageReadError ? error : new UsageReadError(`${name}'s usage could not be read`);
      }
    },
  };
}
