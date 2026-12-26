// What a plan's files say, in a few numbers. Pure: the files' text in, the numbers out.

import type { Live, LiveEntry, LiveStage, Stage } from "./contract.ts";

const DONE_TASK = /^(closed|done|resolved|verified|completed?)$/i;

/** The value of a `Key: value` line near the top of a file (a frontmatter's, or a plan's own). */
export function field(text: string, key: string): string | undefined {
	return new RegExp(`^${key}:[ \\t]*(.+?)[ \\t]*$`, "im").exec(text)?.[1];
}

/** How many of a slice's tasks are closed. */
export function countTasks(tasks: readonly string[]): { closed: number; total: number } {
	const closed = tasks.filter((text) => DONE_TASK.test((field(text, "status") ?? "").replace(/["'`*]/g, "")));
	return { closed: closed.length, total: tasks.length };
}

/** A verification's own word for where it stands (`ACCEPTED`), however its line is marked up. */
export function verdict(verification: string): string | undefined {
	return /^[*_]*(?:State|Status)[*_]*:[*_\s]*([A-Z][A-Z_]{3,})\b/m.exec(verification)?.[1];
}

/** Whether a plan is past its gate: ready to be built, or already cut into tasks. */
export function planReady(plan: string): boolean {
	return /^(ready|consumed)/i.test(field(plan, "Status") ?? "");
}

export type Facts = {
	readonly decisions: { readonly waiting: number; readonly total: number };
	/** The files' text; undefined where there is none. */
	readonly plan: string | undefined;
	readonly verification: string | undefined;
	readonly tasks: { readonly closed: number; readonly total: number };
	readonly openFeedback: number;
};

/** The stage a plan is in: the furthest its files show, none of the earlier ones left open. */
export function stageOf({ decisions, plan, verification, tasks, openFeedback }: Facts): Stage {
	const built = tasks.closed === tasks.total;
	if (verification !== undefined && built)
		return verdict(verification) === "ACCEPTED" && openFeedback === 0 ? "done" : "verify";
	if (tasks.total > 0 || verification !== undefined || (plan !== undefined && planReady(plan))) return "build";
	return decisions.waiting > 0 || decisions.total === 0 ? "grill" : "plan";
}

export type FlowFacts = {
	/** Steps in the plan's working flow; 0 where it has none. */
	readonly steps: number;
	/** Steps a decision adds or removes. */
	readonly changed: number;
	/** Open decisions sitting on a step of the flow. */
	readonly openOnSteps: number;
};

const list = (value: unknown): Record<string, unknown>[] =>
	Array.isArray(value)
		? value.filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null)
		: [];

/** What a plan.spec.json says of its working flow (`plan.flow`). */
export function flowOf(spec: unknown): FlowFacts {
	const root = typeof spec === "object" && spec !== null ? (spec as Record<string, unknown>) : {};
	const plan = typeof root.plan === "object" && root.plan !== null ? (root.plan as Record<string, unknown>) : {};
	const flow = typeof plan.flow === "object" && plan.flow !== null ? (plan.flow as Record<string, unknown>) : {};
	const steps = list(flow.steps);
	const open = new Set(
		list(root.decisions)
			.filter((d) => d.status === "open")
			.map((d) => d.id),
	);
	const onSteps = new Set(steps.flatMap((step) => (Array.isArray(step.decisionIds) ? step.decisionIds : [])));
	return {
		steps: steps.length,
		changed: steps.filter((step) => step.change === "new" || step.change === "removed").length,
		openOnSteps: [...open].filter((id) => onSteps.has(id)).length,
	};
}

const LIVE_STAGES: readonly LiveStage[] = ["explore", "edit", "test", "commit", "review", "blocked", "done"];
/** Live work older than this greys and no longer puts its plan first. */
export const LIVE_FRESH_MS = 10 * 60 * 1000;
/** The history entries kept for the page. */
const LIVE_HISTORY = 5;

const record = (value: unknown): Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const text = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);

/** The titles of a spec's plan steps by id. */
function stepTitles(spec: unknown): Map<string, string> {
	const steps = list(record(record(spec).plan).steps);
	return new Map(
		steps.flatMap((step) => (typeof step.id === "string" ? [[step.id, text(step.title) ?? step.id]] : [])),
	);
}

function entryOf(raw: unknown, titles: Map<string, string>, atKey: string): LiveEntry | undefined {
	const item = record(raw);
	const step = text(item.step);
	const stage = LIVE_STAGES.find((known) => known === item.stage);
	const at = Date.parse(String(item[atKey]));
	if (step === undefined || stage === undefined || Number.isNaN(at) || typeof item.note !== "string") return undefined;
	const commit = text(item.commit);
	return {
		at: at as LiveEntry["at"],
		step,
		stepTitle: titles.get(step) ?? step,
		stage,
		note: item.note,
		...(commit === undefined ? {} : { commit }),
	};
}

/** What a plan's live.json says, with its steps' titles from the spec; undefined where it is missing or not valid. */
export function liveOf(raw: unknown, spec: unknown): Live | undefined {
	const root = record(raw);
	const agent = text(root.agent);
	const titles = stepTitles(spec);
	const head = entryOf(root, titles, "updatedAt");
	if (root.schemaVersion !== 1 || agent === undefined || head === undefined) return undefined;
	const model = text(root.model);
	const history = Array.isArray(root.history) ? root.history : [];
	return {
		...head,
		agent,
		...(model === undefined ? {} : { model }),
		history: history
			.map((item) => entryOf(item, titles, "at"))
			.filter((item): item is LiveEntry => item !== undefined)
			.slice(0, LIVE_HISTORY),
	};
}

/** Whether `live` was said in the last ten minutes. */
export function isFresh(live: Live | undefined, now: number): boolean {
	return live !== undefined && now - live.at < LIVE_FRESH_MS;
}
