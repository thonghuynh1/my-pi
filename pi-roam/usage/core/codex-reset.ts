import { stripVTControlCharacters } from "node:util";
import { accountId, codexRequest, responseJson } from "./codex-http.ts";

export type CodexProviderId = "codex" | `codex-${number}`;
export type CodexResetTarget = { readonly id: CodexProviderId; readonly name: string };
export type ResetCredit = { id: string; title: string; resetType: string; status: string; grantedAt?: string; expiresAt?: string; description?: string };
export type AccountBinding = { target: CodexResetTarget; accountId: string };
export type ResetAttempt = { account: AccountBinding; credit: ResetCredit; requestId: string };
export type ResetOutcome = { kind: "accepted"; outcome?: string } | { kind: "uncertain"; message: string; retryFailure?: string } | { kind: "not-sent"; message: string };
const BASE = "https://chatgpt.com/backend-api/wham/rate-limit-reset-credits";
const object = (v: unknown): Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {};
export const clean = (v: string) => stripVTControlCharacters(v).replace(/[\x00-\x1f\x7f-\x9f]/g, "");
function text(v: unknown, required = false): string | undefined {
  if (v === undefined || v === null) { if (required) throw new Error("Codex reset inventory unavailable"); return undefined; }
  if (typeof v !== "string" || v.length > 1024) throw new Error("Codex reset inventory unavailable");
  const result = clean(v).trim();
  if (required && !result) throw new Error("Codex reset inventory unavailable");
  return result;
}
function credits(raw: unknown): ResetCredit[] {
  const list = object(raw).credits;
  if (!Array.isArray(list) || list.length > 100) throw new Error("Codex reset inventory unavailable");
  const ids = new Set<string>();
  return list.map((item) => {
    const v = object(item);
    if (typeof v.id !== "string" || !v.id.trim() || v.id.length > 1024 || clean(v.id) !== v.id || ids.has(v.id)) throw new Error("Codex reset inventory unavailable");
    ids.add(v.id);
    return { id: v.id, title: text(v.title, true)!, resetType: text(v.reset_type, true)!, status: text(v.status, true)!,
      grantedAt: text(v.granted_at), expiresAt: text(v.expires_at), description: text(v.description) };
  });
}
export function createCodexResetAccess(apiKey: () => Promise<string | undefined>, fetcher: typeof globalThis.fetch = globalThis.fetch) {
  return {
    async inventory(signal: AbortSignal): Promise<{ accountId: string; credits: readonly ResetCredit[] }> {
      try {
        const token = await apiKey();
        if (!token) throw new Error();
        const id = accountId(token);
        const request = codexRequest(token, id, signal);
        const response = await fetcher(BASE, request);
        return { accountId: id, credits: credits(await responseJson(response, request.signal!)) };
      } catch { throw new Error("Codex reset inventory unavailable; check Pi OAuth login"); }
    },
    async consume(attempt: ResetAttempt, signal: AbortSignal): Promise<ResetOutcome> {
      let token: string, id: string;
      try {
        const resolved = await apiKey();
        if (!resolved) throw new Error();
        token = resolved;
        id = accountId(token);
        if (id !== attempt.account.accountId) throw new Error();
      } catch { return { kind: "not-sent", message: "Reset not sent: Pi OAuth account unavailable or changed." }; }
      try {
        const request = codexRequest(token, id, signal);
        const response = await fetcher(`${BASE}/consume`, { ...request, method: "POST",
          headers: { ...request.headers, "Content-Type": "application/json" },
          body: JSON.stringify({ credit_id: attempt.credit.id, redeem_request_id: attempt.requestId }) });
        if (response.status !== 200 || response.redirected) throw new Error();
        try {
          const outcome = object(await responseJson(response, request.signal!)).outcome;
          return typeof outcome === "string" && outcome.length <= 1024 ? { kind: "accepted", outcome: clean(outcome) } : { kind: "accepted" };
        } catch { return { kind: "accepted" }; }
      } catch { return { kind: "uncertain", message: "The credit may or may not have been spent. Check codex /usage; press t to retry with the same request id." }; }
    },
  };
}
