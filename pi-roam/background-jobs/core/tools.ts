// The agents' bg_* tools: what each says of itself, what it does and what it answers. The pi CLI extension and the Pi
// Roam plugin only declare the parameters in their own schemas and pass the calls on.

import { randomUUID } from "node:crypto";
import type { BackgroundJob, JobStatus, SessionJobs } from "./jobs.ts";
import type { JobShell } from "./shell.ts";

export const DELIVERY_HEADER = "[Background Job ";

/** What each tool is: `label` for people, `description` for the model. */
export const TOOLS = {
	run: {
		name: "bg_run",
		label: "Run Background Command",
		/** `shell`: what the command runs in, where that needs saying. */
		description: (shell = "") =>
			`Run a command in a durable detached supervisor. Returns immediately.${shell === "" ? "" : ` ${shell}`} Jobs survive Pi exiting; reopen the same session to recover status and completion. After this call returns: inform the user and END YOUR TURN; never poll or sleep.`,
	},
	status: {
		name: "bg_status",
		label: "Check Background Job Status",
		description:
			"Check a recovered or live job only when the user asks or after a completion notification. If running: inform the user and END YOUR TURN. Never poll.",
	},
	list: {
		name: "bg_list",
		label: "List Background Jobs",
		description:
			"List session-scoped background jobs, including recovered results. Filters: all, running, completed, failed, killed, timed_out, interrupted. Do NOT poll. If running: inform the user and END YOUR TURN.",
	},
	kill: {
		name: "bg_kill",
		label: "Kill Background Job",
		description:
			"Ask the durable supervisor to terminate a running job and its process tree. Final status is confirmed by the supervisor, not guessed from a persisted PID.",
	},
	input: {
		name: "bg_input",
		label: "Send Input to Background Job",
		description: "Queue stdin input for the durable supervisor, including after reopening the parent session.",
	},
} as const;

export const PROTOCOL = `=== Background Jobs Protocol ===
Long-running commands (tests, benchmarks, evaluations, watchers, servers) run via \`bg_run\`, never inline in \`bash\`.

HARD RULES — follow exactly, no exceptions:
1. NEVER call \`sleep\`/\`timeout\`/\`Start-Sleep\` in bash to wait for a background job.
2. NEVER call \`bg_status\` or \`bg_list\` in a loop, or just to check up on a running job.
3. The instant \`bg_run\` returns, or a status tool shows running: inform the user and END YOUR TURN immediately.
4. The harness delivers completion automatically. Do not wait, retry, or poll.
5. Check status only after completion notification or when the user explicitly asks.
Jobs survive Pi shutdown; reopen the same session to recover them. An interrupted outcome is unknown: inspect logs, never automatically replay shell actions.
`;

export const SLEEP_REFUSED =
	"BLOCKED: Do not use 'sleep' to wait for background jobs. End your turn; completion will be delivered automatically.";

/** Whether a bash command waits by sleeping (refused with `SLEEP_REFUSED` while a job runs). */
export function sleeps(command: string): boolean {
	return /\b(?:sleep|timeout)\s+\d+/i.test(command) || /Start-Sleep/i.test(command);
}

/** A tool's answer: the text the model reads and what it says as data. */
export interface Answer {
	text: string;
	details: {
		jobId?: string;
		status?: JobStatus | "kill_requested";
		logFilePath?: string;
		exitCode?: number | null;
		total?: number;
	};
}

export interface RunArgs {
	/** The call's own id: the same call made again starts nothing. */
	requestId?: string;
	command: string;
	cwd: string;
	shell?: JobShell;
	/** What the answer calls the shell. */
	shellLabel: string;
	timeoutSeconds?: number;
	notifyOnFinish?: boolean;
}

export function runJob(jobs: SessionJobs, args: RunArgs): Answer {
	const requestId = args.requestId ?? randomUUID();
	const existing = jobs.byRequest(requestId);
	if (existing) {
		if (existing.command !== args.command || existing.cwd !== args.cwd)
			throw new Error("Job request ID reused with different command/cwd.");
		return {
			text: `Existing background job: ${existing.id} [${existing.status}]. Log: ${existing.logFilePath}`,
			details: { jobId: existing.id, status: existing.status, logFilePath: existing.logFilePath },
		};
	}
	const job = jobs.start({ ...args, requestId, notifyOnFinish: args.notifyOnFinish ?? true });
	return {
		text: [
			`Background job started: ${job.id}`,
			`Shell: ${args.shellLabel}`,
			`Command: \`${job.command}\``,
			`Working directory: \`${job.cwd}\``,
			`Log file: \`${job.logFilePath}\``,
			`Status: ${job.status}. You will be notified on completion; jobs survive Pi shutdown.`,
		].join("\n"),
		details: { jobId: job.id, status: job.status, logFilePath: job.logFilePath },
	};
}

export function jobStatus(jobs: SessionJobs, { jobId, lines }: { jobId: string; lines?: number }): Answer {
	const job = jobs.get(jobId);
	if (!job) return { text: `Job '${jobId}' not found.`, details: {} };
	return {
		text: [
			`Job: ${job.id} [${job.status.toUpperCase()}]`,
			`Command: \`${job.command}\``,
			`PID: ${job.pid ?? "unknown"}`,
			`Duration: ${(((job.endedAt ?? Date.now()) - job.startedAt) / 1000).toFixed(1)}s`,
			`Exit Code: ${job.exitCode ?? (job.status === "running" ? "running" : "unknown")}`,
			`Log File: \`${job.logFilePath}\``,
			job.error ?? "",
			"",
			"Output tail:",
			"```",
			jobs.tail(job, lines),
			"```",
		].join("\n"),
		details: { jobId: job.id, status: job.status, exitCode: job.exitCode },
	};
}

export function listJobs(jobs: SessionJobs, { status }: { status?: string }): Answer {
	const filter = status?.toLowerCase() ?? "all";
	const selected = jobs.list().filter((job) => filter === "all" || job.status === filter);
	return {
		text: selected.length
			? `Background jobs (${selected.length}):\n${selected.map((job) => `- **${job.id}** [${job.status}] PID:${job.pid ?? "?"}: \`${job.command}\``).join("\n")}`
			: `No background jobs found matching status '${filter}'.`,
		details: { total: selected.length },
	};
}

export function killJob(jobs: SessionJobs, { jobId }: { jobId: string }): Answer {
	const job = jobs.get(jobId);
	if (!job) return { text: `Job '${jobId}' not found.`, details: {} };
	if (job.status !== "running")
		return { text: `Job '${job.id}' is not running (status: ${job.status}).`, details: {} };
	jobs.kill(job);
	return {
		text: `Termination requested for background job '${job.id}'. Completion will be confirmed by the supervisor.`,
		details: { jobId: job.id, status: "kill_requested" },
	};
}

export function inputJob(jobs: SessionJobs, { jobId, input }: { jobId: string; input: string }): Answer {
	const job = jobs.get(jobId);
	if (job?.status !== "running") return { text: `Job '${jobId}' is not currently running.`, details: {} };
	jobs.input(job, input);
	return { text: `Queued input for job '${job.id}'.`, details: {} };
}

/** What the agent is told of jobs that finished. */
export function finishedText(jobs: SessionJobs, finished: readonly BackgroundJob[]): string {
	return finished
		.map((job) =>
			[
				`${DELIVERY_HEADER}${job.id} ${job.status.toUpperCase()}]`,
				`Command: \`${job.command}\``,
				`Exit code: ${job.exitCode ?? "unknown"}`,
				`Log: ${job.logFilePath}`,
				job.error ?? "",
				"",
				"Output tail:",
				"```",
				jobs.tail(job),
				"```",
			].join("\n"),
		)
		.join("\n\n");
}
