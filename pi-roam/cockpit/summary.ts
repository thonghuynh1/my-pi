// What a plan's files say, in a few numbers. Pure: the files' text in, the numbers out.

import type { Stage } from "./contract.ts";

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
