// The jobs' chip in a session's composer footer, as the subagents' bar is above it: while any of the session's background
// jobs runs, the agents' working mark and how many run ("Background jobs · 2 running"). Its press opens the list over the
// conversation: each job's id, command and how long it runs, with Stop. Nothing while none runs. It reads the server's
// list of running jobs (`RunningJobs`, the Pi's owners only), so it never wakes the session's worker.

import { Button, Chip } from "@earendil-works/elanor-react";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import { createPortal, Popover, useAction, useHeld, useMessages, usePopup } from "@earendil-works/pi-roam/v1/web";
import { type ComposerButtonProps, WorkingMark } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { type RunningJob, RunningJobs } from "./contract.ts";
import styles from "./jobs.module.css";
import { messages } from "./messages.ts";

const READ = ["jobs"] as const;

/** The chip of the composer's session; nothing outside a session or while none of its jobs runs. */
export function JobsChip({ where }: ComposerButtonProps) {
	const hold = useHeld(RunningJobs, {}, READ);
	const { session } = where;
	if (session === undefined || hold.kind !== "ready") return null;
	const jobs = hold.held.data.jobs.filter((job) => job.session === session);
	if (jobs.length === 0) return null;
	return <Placed jobs={jobs} session={session} />;
}

/**
 * The bar, drawn in the line above the composer beside the subagents' bar: the coding app takes nothing there from a
 * plugin, so the footer part finds that line from its own place (the composer's `[data-composer]`, the line right
 * before it) and draws into a host of its own there. The host carries `data-subagents-bar`, which is what shows the
 * line. Where there is no such line (a subagent's tab), the bar stays in the footer.
 */
function Placed({ jobs, session }: { readonly jobs: readonly RunningJob[]; readonly session: SessionId }) {
	const mark = useRef<HTMLSpanElement>(null);
	const [host, setHost] = useState<HTMLElement | null>(null);
	useLayoutEffect(() => {
		let made: HTMLElement | null = null;
		let start: HTMLElement | null = null;
		let display = "";
		let gap = "";
		const place = () => {
			if (made !== null) return true;
			const line = mark.current?.closest("[data-composer]")?.previousElementSibling;
			const first = line?.firstElementChild;
			if (!(first instanceof HTMLElement)) return false;
			start = first;
			display = start.style.display;
			gap = start.style.gap;
			start.style.display = "flex";
			start.style.gap = "var(--semantic-dimension-space-gap-small)";
			made = document.createElement("div");
			made.dataset.subagentsBar = "";
			made.dataset.backgroundJobsHost = "";
			made.style.display = "contents";
			start.append(made);
			setHost(made);
			return true;
		};
		// The line comes once the session has loaded.
		const timer = place() ? undefined : setInterval(() => place() && clearInterval(timer), 500);
		return () => {
			clearInterval(timer);
			made?.remove();
			if (start !== null) {
				start.style.display = display;
				start.style.gap = gap;
			}
			setHost(null);
		};
	}, []);
	const bar = <Bar jobs={jobs} session={session} />;
	return (
		<>
			<span hidden ref={mark} />
			{host === null ? bar : createPortal(bar, host)}
		</>
	);
}

function Bar({ jobs, session }: { readonly jobs: readonly RunningJob[]; readonly session: SessionId }) {
	const popup = usePopup();
	const { t } = useMessages(messages);
	const anchor = useRef<HTMLDivElement>(null);
	const focus = useRef<HTMLDivElement>(null);
	return (
		<div className={styles.bar} data-background-jobs-bar="" ref={anchor}>
			<Popover.Root popup={popup}>
				<Popover.Trigger
					render={
						<Chip.Root
							className={styles.summary}
							render={<button aria-label={t("summaryLabel", jobs.length)} type="button" />}
							variant="soft"
						/>
					}
				>
					<Chip.Icon>
						<WorkingMark working />
					</Chip.Icon>
					<Chip.Label>
						<span className={styles.summaryTitle}>{t("title")}</span>
						<span className={styles.count}>{t("running", jobs.length)}</span>
					</Chip.Label>
				</Popover.Trigger>
				<Popover.Portal>
					<Popover.Positioner
						align="start"
						anchor={anchor}
						className={styles.trayPlace}
						collisionAvoidance={{ side: "none" }}
						side="top"
					>
						<Popover.Popup className={styles.tray} data-background-jobs-list="" initialFocus={focus} ref={focus}>
							<Popover.Title className={styles.trayTitle}>{t("listTitle")}</Popover.Title>
							<ul className={styles.list}>
								{jobs.map((job) => (
									<JobRow job={job} key={job.id} session={session} />
								))}
							</ul>
						</Popover.Popup>
					</Popover.Positioner>
				</Popover.Portal>
			</Popover.Root>
		</div>
	);
}

function JobRow({ job, session }: { readonly job: RunningJob; readonly session: SessionId }) {
	const { t } = useMessages(messages);
	const hold = useHeld(RunningJobs, {}, READ);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const { run, pending, error } = useAction(held);
	const elapsed = useElapsed(job.startedAt);
	return (
		<li className={styles.row} data-background-job={job.id}>
			<div className={styles.rowText}>
				<div className={styles.rowHead}>
					<span className={styles.jobId}>{job.id}</span>
					<span className={styles.elapsed}>{elapsed}</span>
				</div>
				<code className={styles.command} title={job.command}>
					{job.command}
				</code>
				{error === undefined ? null : <span className={styles.error}>{t("stopFailed", error)}</span>}
			</div>
			<Button
				aria-label={t("stopLabel", job.id)}
				density="compact"
				disabled={held === undefined || pending}
				hierarchy="tertiary"
				onClick={() => {
					if (held !== undefined) void run((ctx) => held.plain.kill({ session, jobId: job.id }, ctx));
				}}
			>
				{t("stop")}
			</Button>
		</li>
	);
}

/** How long since `since`, in the reader's words, every second. */
function useElapsed(since: number): string {
	const { t } = useMessages(messages);
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(timer);
	}, []);
	const total = Math.max(0, Math.floor((now - since) / 1000));
	if (total < 60) return t("seconds", total);
	const minutes = Math.floor(total / 60);
	if (minutes < 60) return t("minutes", minutes, total % 60);
	return t("hours", Math.floor(minutes / 60), minutes % 60);
}
