// A plan at a glance: its stage, the numbers that matter, what waits for the person, and what changed just now.

import { useMessages } from "@earendil-works/pi-roam/v1/web";
import { type ReactNode, useEffect, useRef, useState } from "react";
import styles from "./cockpit.module.css";
import type { Live, Plan, Stage } from "./contract.ts";
import { messages } from "./messages.ts";
import { isFresh } from "./summary.ts";

const STAGES: readonly Stage[] = ["grill", "plan", "build", "verify", "done"];
/** How long a number that changed stays marked. */
const MARK_MS = 8000;
const TICK_MS = 15_000;

export function Glance({
	plan,
	plans,
	onPick,
}: {
	readonly plan: Plan;
	readonly plans: readonly Plan[];
	readonly onPick: (id: string) => void;
}) {
	const { t } = useMessages(messages);
	const { tests, feedback, tasks, wires, flow, cockpit } = plan;
	const at = STAGES.indexOf(plan.stage);
	const other = feedback.open - feedback.blockers;
	return (
		<section className={styles.glance} data-cockpit-stage={plan.stage}>
			{plans.length > 1 ? (
				<select
					aria-label={t("pick")}
					className={styles.pick}
					onChange={(event) => onPick(event.target.value)}
					value={plan.id}
				>
					{plans.map(({ id, title }) => (
						<option key={id} value={id}>
							{title}
						</option>
					))}
				</select>
			) : (
				<h2 className={styles.title}>{plan.title}</h2>
			)}
			{plan.live === undefined ? null : <LiveLine live={plan.live} />}
			<ol className={styles.stages}>
				{STAGES.map((stage, index) => (
					<li
						aria-current={index === at ? "step" : undefined}
						className={styles.stage}
						data-is={index < at || plan.stage === "done" ? "past" : index === at ? "now" : "next"}
						key={stage}
					>
						{t(stage)}
					</li>
				))}
			</ol>
			{plan.waiting > 0 ? (
				<Marked className={styles.waiting} of={plan.waiting}>
					{t("waiting", plan.waiting)}
				</Marked>
			) : null}
			<dl className={styles.numbers}>
				<Figure
					label={t("tests")}
					note={tests.failed > 0 ? t("testsFailed", tests.failed) : undefined}
					tone={tests.failed > 0 ? "bad" : tests.total > 0 && tests.passed === tests.total ? "good" : "none"}
					value={tests.total === 0 ? "–" : `${tests.passed}/${tests.total}`}
				/>
				<Figure
					label={t("blockers")}
					note={
						[other > 0 ? t("otherOpen", other) : "", feedback.fixed > 0 ? t("fixed", feedback.fixed) : ""]
							.filter(Boolean)
							.join(" · ") || undefined
					}
					tone={feedback.blockers > 0 ? "bad" : "none"}
					value={String(feedback.blockers)}
				/>
				<Figure
					label={t("tasks")}
					tone={tasks.total > 0 && tasks.closed === tasks.total ? "good" : "none"}
					value={tasks.total === 0 ? "–" : `${tasks.closed}/${tasks.total}`}
				/>
				<Figure
					label={t("wires")}
					tone={wires.known && wires.total > 0 ? (wires.wired === wires.total ? "good" : "bad") : "none"}
					value={wires.known ? `${wires.wired}/${wires.total}` : "–"}
				/>
			</dl>
			{flow.steps > 0 || plan.stage === "grill" || plan.stage === "plan" ? (
				<Marked className={styles.flow} of={`${flow.steps}:${flow.changed}:${flow.openOnSteps}`}>
					{flow.steps === 0
						? t("flowNone")
						: [
								t("flowSteps", flow.steps),
								flow.changed > 0 ? t("flowChanged", flow.changed) : "",
								flow.openOnSteps > 0 ? t("flowOpen", flow.openOnSteps) : "",
							]
								.filter(Boolean)
								.join(" · ")}
				</Marked>
			) : null}
			{cockpit.checked && !cockpit.ok ? (
				<Marked className={styles.behind} of={cockpit.problems.join("|")}>
					{t("cockpitBehind", cockpit.problems.length)}
					<ul className={styles.problems}>
						{cockpit.problems.slice(0, 3).map((problem) => (
							<li key={problem}>{problem}</li>
						))}
					</ul>
				</Marked>
			) : cockpit.checked ? (
				<div className={styles.changed}>{t("cockpitOk")}</div>
			) : null}
			<Changed plan={plan} />
		</section>
	);
}

function Figure({
	label,
	value,
	note,
	tone,
}: {
	readonly label: string;
	readonly value: string;
	readonly note?: string | undefined;
	readonly tone: "good" | "bad" | "none";
}) {
	return (
		<Marked className={styles.number} of={value}>
			<dt className={styles.label}>{label}</dt>
			<dd className={styles.value} data-tone={tone}>
				{value}
				{note === undefined ? null : <span className={styles.more}>{note}</span>}
			</dd>
		</Marked>
	);
}

/** A box marked for a while once `of` is another than it was. */
function Marked({
	of,
	className,
	children,
}: {
	readonly of: string | number;
	readonly className: string | undefined;
	readonly children: ReactNode;
}) {
	const last = useRef(of);
	const [marked, mark] = useState(false);
	useEffect(() => {
		if (last.current === of) return;
		last.current = of;
		mark(true);
		const timer = setTimeout(() => mark(false), MARK_MS);
		return () => clearTimeout(timer);
	}, [of]);
	return (
		<div className={className} data-marked={marked || undefined}>
			{children}
		</div>
	);
}

/** Renders again every so often, for the times told as "so long ago". */
function useTick(): void {
	const [, tick] = useState(0);
	useEffect(() => {
		const timer = setInterval(() => tick((count) => count + 1), TICK_MS);
		return () => clearInterval(timer);
	}, []);
}

/** How long ago `at` was, in words. */
function useAgo(): (at: number) => string {
	const { t } = useMessages(messages);
	return (at) => {
		const minutes = Math.floor((Date.now() - at) / 60_000);
		return minutes < 1
			? t("now")
			: minutes < 60
				? t("minutes", minutes)
				: minutes < 48 * 60
					? t("hours", Math.floor(minutes / 60))
					: t("days", Math.floor(minutes / 1440));
	};
}

/** What the agent building the plan does now, in its stage's colour, grey once old; its last steps under it. */
function LiveLine({ live }: { readonly live: Live }) {
	const { t } = useMessages(messages);
	useTick();
	const ago = useAgo();
	const line = [live.agent, live.stepTitle, live.stage, ago(live.at)].join(" · ");
	return (
		<Marked className={styles.live} of={`${live.at}`}>
			<details data-cockpit-live={live.stage} data-stale={isFresh(live, Date.now()) ? undefined : true}>
				<summary title={live.model}>
					<span className={styles.liveTag}>{t("live")}</span> {line}
					{live.note === "" ? null : <span className={styles.liveNote}> — {live.note}</span>}
				</summary>
				<ol className={styles.liveHistory}>
					{live.history.map((entry) => (
						<li data-cockpit-live={entry.stage} key={`${entry.at}:${entry.stage}:${entry.step}`}>
							{[ago(entry.at), entry.stage, entry.stepTitle].join(" · ")}
							{entry.note === "" ? null : ` — ${entry.note}`}
							{entry.commit === undefined ? null : <code> {entry.commit.slice(0, 7)}</code>}
						</li>
					))}
				</ol>
			</details>
		</Marked>
	);
}

/** The file changed last and how long ago, told anew as time passes. */
function Changed({ plan }: { readonly plan: Plan }) {
	const { t } = useMessages(messages);
	useTick();
	const ago = useAgo()(plan.changed.at);
	const { file, at } = plan.changed;
	if (file === "") return null;
	return (
		<Marked className={styles.changed} of={at}>
			{t("changed", file, ago)}
		</Marked>
	);
}
