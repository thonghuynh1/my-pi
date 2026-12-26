// How a limit's use compares with its time: at the average rate since its window began, does it last until the reset?

const SECONDS: Readonly<Record<string, number>> = { "5h": 5 * 3600, week: 7 * 86_400, month: 30 * 86_400 };

/** How long window `id` lasts, in seconds; undefined where its id doesn't say. */
export function windowSeconds(id: string): number | undefined {
  if (id.startsWith("week-")) return SECONDS.week;
  const minutes = /^(\d+)m$/.exec(id);
  return minutes ? Number(minutes[1]) * 60 : SECONDS[id];
}

export interface Pace {
  /** How much of the window has passed, in percent. */
  elapsed: number;
  /** How far use is ahead of time, in seconds of the window; behind it, negative. */
  aheadSeconds: number;
  /** When the limit is reached at this rate; undefined: not before the reset. */
  runsOutAt?: number;
}

/** The pace of a window used to `used` percent; undefined where its time is unknown or it is about to begin anew. */
export function paceOf(used: number, resetsAt: number | undefined, seconds: number | undefined, now: number): Pace | undefined {
  if (resetsAt === undefined || seconds === undefined || seconds <= 0) return undefined;
  const length = seconds * 1000;
  const passed = now - (resetsAt - length);
  if (passed < 0 || now >= resetsAt) return undefined;
  const elapsed = (passed / length) * 100;
  const out = used <= 0 ? undefined : used >= 100 ? now : now + (passed * (100 - used)) / used;
  return {
    elapsed,
    aheadSeconds: ((used - elapsed) / 100) * seconds,
    ...(out !== undefined && out < resetsAt ? { runsOutAt: out } : {}),
  };
}

export type Level = "ok" | "warn" | "high";

/** How much a limit asks for attention: nearly used up, or on its way to be before its reset. */
export function levelOf(used: number, pace?: Pace): Level {
  if (used >= 90) return "high";
  // Early in a window a little use looks fast: it says nothing yet.
  return used >= 70 || (pace?.runsOutAt !== undefined && used >= 25 && pace.aheadSeconds > 0) ? "warn" : "ok";
}
