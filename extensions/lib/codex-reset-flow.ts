// Spending a Codex reset credit, step by step in the terminal. The requests are in pi-roam/usage/core/codex-reset.ts.
import { randomUUID } from "node:crypto";
import { Text, matchesKey, truncateToWidth } from "@earendil-works/pi-tui";
import { type AccountBinding, clean, type CodexResetTarget, type ResetAttempt, type ResetCredit, type ResetOutcome } from "../../pi-roam/usage/core/codex-reset.ts";

export type ResetFlowState =
  | { kind: "hidden" }
  | { kind: "accounts"; targets: readonly [CodexResetTarget, ...CodexResetTarget[]]; index: number }
  | { kind: "loading"; target: CodexResetTarget }
  | { kind: "message"; text: string }
  | { kind: "credits"; account: AccountBinding; credits: readonly [ResetCredit, ...ResetCredit[]]; index: number }
  | { kind: "confirm"; account: AccountBinding; credit: ResetCredit }
  | { kind: "submitting"; attempt: ResetAttempt; phase: { kind: "initial" } | { kind: "retry"; prior: Extract<ResetOutcome, { kind: "uncertain" }> } }
  | { kind: "done"; attempt: ResetAttempt; result: ResetOutcome };
export interface CodexResetFlow {
  state(): ResetFlowState;
  visible(): boolean;
  subscribe(cb: () => void): () => void;
  open(): void;
  handleInput(data: string): "handled" | "pass";
  renderLines(width: number): string[];
  hint(): string;
}
export function createCodexResetFlow(targets: readonly CodexResetTarget[], deps: {
  inventory: (target: CodexResetTarget, signal: AbortSignal) => Promise<{ account: AccountBinding; credits: readonly ResetCredit[] }>;
  consume: (attempt: ResetAttempt, signal: AbortSignal) => Promise<ResetOutcome>;
  afterReset: (target: CodexResetTarget) => Promise<void>;
  uuid?: () => string;
}): CodexResetFlow {
  let current: ResetFlowState = { kind: "hidden" }, loading: AbortController | undefined, refreshError = false;
  let previousCredits: Extract<ResetFlowState, { kind: "credits" }> | undefined;
  const listeners = new Set<() => void>();
  const set = (next: ResetFlowState) => { current = next; for (const listener of listeners) listener(); };
  const hide = () => { loading?.abort(); loading = undefined; set({ kind: "hidden" }); };
  const submit = (submission: Extract<ResetFlowState, { kind: "submitting" }>) => {
    const { attempt, phase } = submission;
    refreshError = false;
    set(submission);
    void (async () => {
      let result: ResetOutcome;
      try { result = await deps.consume(attempt, new AbortController().signal); }
      catch { result = { kind: "uncertain", message: "The credit may or may not have been spent. Check codex /usage; press t to retry with the same request id." }; }
      if (result.kind !== "not-sent") try { await deps.afterReset(attempt.account.target); } catch { refreshError = true; }
      if (phase.kind === "retry" && result.kind === "not-sent") result = { ...phase.prior, retryFailure: result.message };
      set({ kind: "done", attempt, result });
    })();
  };
  return {
    state: () => current,
    visible: () => current.kind !== "hidden",
    subscribe(cb) { listeners.add(cb); return () => { listeners.delete(cb); }; },
    open() {
      if (current.kind !== "hidden") return;
      if (!targets.length) set({ kind: "message", text: "No Codex OAuth slots available." });
      else set({ kind: "accounts", targets: targets as [CodexResetTarget, ...CodexResetTarget[]], index: 0 });
    },
    handleInput(data) {
      const state = current;
      if (state.kind === "hidden") return "pass";
      if (state.kind === "submitting") return "handled";
      if (state.kind === "confirm") {
        if (matchesKey(data, "y")) submit({ kind: "submitting", attempt: { account: state.account, credit: state.credit, requestId: (deps.uuid ?? randomUUID)() }, phase: { kind: "initial" } });
        else if (previousCredits) set(previousCredits);
        else hide();
        return "handled";
      }
      if (state.kind === "done") {
        if (matchesKey(data, "t") && state.result.kind === "uncertain") submit({ kind: "submitting", attempt: state.attempt, phase: { kind: "retry", prior: state.result } });
        else if (matchesKey(data, "return") || matchesKey(data, "escape")) hide();
        return "handled";
      }
      if (matchesKey(data, "escape")) { hide(); return "handled"; }
      if (state.kind === "accounts" || state.kind === "credits") {
        const items = state.kind === "accounts" ? state.targets : state.credits;
        if (matchesKey(data, "up")) set({ ...state, index: Math.max(0, state.index - 1) });
        else if (matchesKey(data, "down")) set({ ...state, index: Math.min(items.length - 1, state.index + 1) });
        else if (matchesKey(data, "return")) {
          if (state.kind === "credits") { previousCredits = state; set({ kind: "confirm", account: state.account, credit: state.credits[state.index] }); }
          else {
            const target = state.targets[state.index], controller = new AbortController();
            loading = controller;
            set({ kind: "loading", target });
            void deps.inventory(target, controller.signal).then(({ account, credits }) => {
              if (loading !== controller || controller.signal.aborted) return;
              loading = undefined;
              if (!credits.length) set({ kind: "message", text: "No reset credits available." });
              else set({ kind: "credits", account, credits: credits as [ResetCredit, ...ResetCredit[]], index: 0 });
            }, () => {
              if (loading !== controller || controller.signal.aborted) return;
              loading = undefined;
              set({ kind: "message", text: "Codex reset inventory unavailable; check Pi OAuth login." });
            });
          }
        }
      } else if (state.kind === "message" && matchesKey(data, "return")) hide();
      return "handled";
    },
    renderLines(width) {
      const state = current;
      let lines: string[] = [];
      if (state.kind === "accounts") lines = ["Choose a Codex account", ...state.targets.map((target, i) => `${i === state.index ? ">" : " "} ${target.name}`)];
      else if (state.kind === "loading") lines = [`Loading ${state.target.name} reset credits…`];
      else if (state.kind === "message") lines = [state.text];
      else if (state.kind === "credits") lines = [`Choose a reset for ${state.account.target.name}`, ...state.credits.map((credit, i) => `${i === state.index ? ">" : " "} ${credit.title} · ${credit.status}`)];
      else if (state.kind === "confirm") lines = [`${state.account.target.name} · account ****${clean(state.account.accountId).slice(-4)}`,
        `Credit: ${state.credit.title}`, `Type: ${state.credit.resetType}`, "This irreversibly spends exactly one credit."];
      else if (state.kind === "submitting") lines = ["Submitting reset…"];
      else if (state.kind === "done") lines = [...(state.result.kind === "uncertain"
        ? ["The credit may or may not have been spent.", "Check codex /usage.", "Press t to retry with the same request id.",
          ...(state.result.retryFailure ? [`Retry: ${state.result.retryFailure}`] : [])]
        : [state.result.kind === "accepted" ? `Reset accepted${state.result.outcome ? `: ${state.result.outcome}` : ""}` : state.result.message]),
        ...(refreshError ? ["Usage refresh failed; refresh manually."] : [])];
      return state.kind === "accounts" || state.kind === "credits" ? lines.map((line) => truncateToWidth(line, width))
        : new Text(lines.join("\n"), 0, 0).render(Math.max(1, width));
    },
    hint() {
      return current.kind === "accounts" || current.kind === "credits" ? "↑/↓ select · Enter choose · Esc cancel"
        : current.kind === "confirm" ? "y confirm · Esc/other keys cancel"
        : current.kind === "done" ? `${current.result.kind === "uncertain" ? "t retry same request id · " : ""}Enter/Esc close` : "Esc close";
    },
  };
}
