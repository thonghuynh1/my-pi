// An account's usage as a page shows it: its limits as meters, its money, and how fresh the reading is.

import type { ProviderState } from "./model.ts";
import { windowSeconds } from "./pace.ts";

export interface Meter {
  id: string;
  /** Which of an account's allowances, where it has several (Antigravity's Gemini and Claude). */
  group: string;
  /** What it limits, where that is not the whole allowance (a model, a pool). */
  label: string;
  used: number;
  resetsAt?: number;
  seconds?: number;
}

export interface AccountView {
  id: string;
  name: string;
  plan?: string;
  /** `ok`; `stale`, an older reading while the last try failed; `failed`, none; `loading`, the first is under way. */
  freshness: "ok" | "stale" | "failed" | "loading";
  problem?: string;
  readAt?: number;
  meters: Meter[];
  spend?: { used: number; limit?: number; currency: string };
  balance?: { available: number; spent?: number; currency: string };
  /** Credits used so far, of a plan that counts them. */
  credits?: number;
  /** When the money or credits begin anew. */
  resetsAt?: number;
  /** Codex's reset credits left. */
  resets?: number;
}

export function accountView(state: ProviderState, name = state.name): AccountView {
  const { value } = state;
  const view: AccountView = {
    id: state.id,
    name,
    freshness: value === undefined ? (state.status === "loading" ? "loading" : "failed") : state.error ? "stale" : "ok",
    ...(state.error ? { problem: state.error } : {}),
    ...(state.lastSuccess === undefined ? {} : { readAt: state.lastSuccess }),
    meters: [],
  };
  const meter = (group: string, w: { id: string; label: string; usedPercent: number; resetsAt?: number }): Meter => {
    const seconds = windowSeconds(w.id);
    return {
      id: `${group}:${w.id}`, group, label: w.id === w.label ? "" : w.label, used: w.usedPercent,
      ...(w.resetsAt === undefined ? {} : { resetsAt: w.resetsAt }), ...(seconds === undefined ? {} : { seconds }),
    };
  };
  switch (value?.kind) {
    case undefined:
      return view;
    case "quota": {
      const several = value.groups.length > 1;
      const resets = value.resetCredits?.available;
      return {
        ...view,
        ...(value.plan === undefined ? {} : { plan: value.plan }),
        ...(resets?.kind === "known" ? { resets: resets.value } : {}),
        meters: value.groups.flatMap((group) => group.windows.map((w) => meter(several ? group.name : "", w))),
      };
    }
    case "spend":
      return {
        ...view,
        meters: value.windows.map((w) => meter("", w)),
        ...(value.spend === undefined ? {} : { spend: { used: value.spend.used, currency: value.spend.currency, ...(value.spend.limit === undefined ? {} : { limit: value.spend.limit }) } }),
      };
    case "credits":
      return { ...view, credits: value.consumed, ...(value.resetsAt === undefined ? {} : { resetsAt: value.resetsAt }) };
    case "balance":
      return {
        ...view,
        balance: { available: value.available, currency: value.currency, ...(value.spent === undefined ? {} : { spent: value.spent }) },
        ...(value.resetsAt === undefined ? {} : { resetsAt: value.resetsAt }),
      };
  }
}
