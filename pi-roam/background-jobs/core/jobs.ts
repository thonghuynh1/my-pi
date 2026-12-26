// One session's background jobs: each a command under a supervisor process of its own (supervisor.mjs), which outlives
// whoever started it. Shared by the pi CLI extension and the Pi Roam plugin: nothing here knows either of them.

import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, existsSync, fstatSync, openSync, readSync } from "node:fs";
import { join } from "node:path";
import type { JobShell } from "./shell.ts";
import { DurableJobStore, readJson, writeAtomicJson } from "./store.ts";

const DEFAULT_TAIL_LINES = 40;
const HEARTBEAT_LEASE_MS = 10_000;

export type JobStatus = "running" | "completed" | "failed" | "killed" | "timed_out" | "interrupted";

export interface BackgroundJob {
	id: string;
	requestId?: string;
	token: string;
	directory: string;
	command: string;
	cwd: string;
	shell?: JobShell;
	pid?: number;
	supervisorPid?: number;
	heartbeatAt?: number;
	status: JobStatus;
	startedAt: number;
	endedAt?: number;
	exitCode?: number | null;
	logFilePath: string;
	notifyOnFinish: boolean;
	delivered: boolean;
	error?: string;
}

export interface JobRequest {
	requestId: string;
	command: string;
	cwd: string;
	shell?: JobShell;
	timeoutSeconds?: number;
	notifyOnFinish: boolean;
}

/** A finished job as it was told: a later outcome of the same job is told again. */
export interface Told {
	id: string;
	outcome: string;
}

export interface SessionJobsOptions {
	directory: string;
	/** The path of supervisor.mjs. */
	supervisor: string;
	/** The jobs changed: committed already. */
	changed?: () => void;
	/** A supervisor did not start: its job failed, to be committed by the next `reconcile`, which this should run. */
	startFailed?: () => void;
}

function processAlive(pid: number | undefined): boolean {
	if (!pid) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code !== "ESRCH";
	}
}

function outcomeOf(job: BackgroundJob): string {
	return JSON.stringify([job.status, job.endedAt ?? null, job.exitCode ?? null, job.error ?? null]);
}

export class SessionJobs {
	readonly directory: string;
	readonly #store: DurableJobStore<BackgroundJob>;
	readonly #jobs = new Map<string, BackgroundJob>();
	readonly #options: SessionJobsOptions;
	#counter: number;
	#dirty = false;
	#closed = false;

	/** Opens the jobs kept in the folder; throws where its registry is unreadable. */
	constructor(options: SessionJobsOptions) {
		this.#options = options;
		this.directory = options.directory;
		this.#store = new DurableJobStore<BackgroundJob>(options.directory);
		const saved = this.#store.load();
		this.#counter = saved?.counter ?? 0;
		for (const job of saved?.jobs ?? []) this.#jobs.set(job.id, job);
	}

	/** Lets go of the jobs; their supervisors deliberately go on. */
	close(): void {
		this.#closed = true;
	}

	list(): BackgroundJob[] {
		return [...this.#jobs.values()];
	}
	running(): BackgroundJob[] {
		return this.list().filter((job) => job.status === "running");
	}
	get(id: string): BackgroundJob | undefined {
		return this.#jobs.get(id);
	}
	byRequest(requestId: string): BackgroundJob | undefined {
		return this.list().find((job) => job.requestId === requestId);
	}
	persist(): void {
		this.#store.save(this.#counter, this.list());
	}

	/** The finished jobs whose outcome is still to be told. */
	untold(): BackgroundJob[] {
		return this.list().filter((job) => job.status !== "running" && job.notifyOnFinish && !job.delivered);
	}
	told(jobs: readonly BackgroundJob[]): Told[] {
		return jobs.map((job) => ({ id: job.id, outcome: outcomeOf(job) }));
	}
	/** Commits that `told` arrived; an outcome replaced meanwhile stays to be told. */
	confirm(told: readonly Told[]): void {
		const previous = new Map<BackgroundJob, boolean>();
		for (const { id, outcome } of told) {
			const job = this.#jobs.get(id);
			if (job && outcomeOf(job) === outcome) {
				previous.set(job, job.delivered);
				job.delivered = true;
			}
		}
		try {
			this.persist();
		} catch (error) {
			for (const [job, delivered] of previous) job.delivered = delivered;
			throw error;
		}
	}

	tail(job: BackgroundJob, count = DEFAULT_TAIL_LINES): string {
		if (!existsSync(job.logFilePath)) return "(no output)";
		const lines = Number.isFinite(count) ? Math.max(1, Math.min(2000, Math.floor(count))) : DEFAULT_TAIL_LINES;
		const fd = openSync(job.logFilePath, "r");
		try {
			const size = fstatSync(fd).size;
			const bytes = Buffer.alloc(Math.min(size, 256 * 1024));
			const read = readSync(fd, bytes, 0, bytes.length, Math.max(0, size - bytes.length));
			return bytes.subarray(0, read).toString("utf8").split(/\r?\n/).slice(-lines).join("\n");
		} finally {
			closeSync(fd);
		}
	}

	/** Takes in what the supervisors wrote, and finds those that disappeared. */
	reconcile(): void {
		let changed = false;
		for (const job of this.#jobs.values()) if (this.#follow(job)) changed = true;
		if (changed) this.#dirty = true;
		if (!this.#dirty) return;
		this.persist();
		this.#dirty = false;
		this.#options.changed?.();
	}

	#follow(job: BackgroundJob): boolean {
		if (job.status !== "running" && job.status !== "interrupted") return false;
		let changed = false;
		const state = readJson<Partial<BackgroundJob>>(join(job.directory, "state.json"));
		if (state?.token === job.token) {
			const resumeInterrupted =
				job.status === "interrupted" &&
				state.status === "running" &&
				typeof state.heartbeatAt === "number" &&
				Date.now() - state.heartbeatAt <= HEARTBEAT_LEASE_MS &&
				processAlive(state.supervisorPid);
			if (job.status !== "interrupted" || state.status !== "running" || resumeInterrupted) {
				const before = JSON.stringify([job.status, job.pid, job.endedAt, job.exitCode]);
				const recoveredOutcome =
					job.status === "interrupted" && state.status !== "running" && state.endedAt !== job.endedAt;
				Object.assign(job, state);
				if (resumeInterrupted) {
					delete job.endedAt;
					delete job.exitCode;
					if (!state.error) delete job.error;
					job.delivered = false;
				}
				if (recoveredOutcome) {
					job.delivered = false;
					if (!state.error) delete job.error;
				}
				changed = before !== JSON.stringify([job.status, job.pid, job.endedAt, job.exitCode]);
			}
		}
		if (job.status !== "running") return changed;
		// Never kill a persisted PID: it may have been reused. Commands are sent only to the token-bound supervisor, which
		// owns the live child handle.
		const alive = job.supervisorPid ? processAlive(job.supervisorPid) : true;
		const leaseExpired = Date.now() - (job.heartbeatAt ?? job.startedAt) > HEARTBEAT_LEASE_MS;
		if (!leaseExpired && alive) return changed;
		// The supervisor may commit completion and exit between our initial read and the liveness probe. Re-read before
		// declaring an unknown outcome.
		const read = readJson<Partial<BackgroundJob>>(join(job.directory, "state.json"));
		const latest = read?.token === job.token ? read : undefined;
		if (latest?.status && latest.status !== "running") {
			Object.assign(job, latest);
		} else if (!alive || Date.now() - (latest?.heartbeatAt ?? job.startedAt) > HEARTBEAT_LEASE_MS) {
			job.status = "interrupted";
			job.endedAt = Date.now();
			job.error = `Supervisor disappeared or its heartbeat expired; command outcome is unknown. Inspect the command log and ${join(job.directory, "supervisor.log")} before explicitly retrying.`;
		}
		return true;
	}

	start(request: JobRequest): BackgroundJob {
		const id = `bg-${++this.#counter}`;
		const directory = join(this.directory, id);
		const job: BackgroundJob = {
			id,
			requestId: request.requestId,
			directory,
			token: randomUUID(),
			command: request.command,
			cwd: request.cwd,
			...(request.shell === undefined ? {} : { shell: request.shell }),
			status: "running",
			startedAt: Date.now(),
			logFilePath: join(directory, "output.log"),
			notifyOnFinish: request.notifyOnFinish,
			delivered: false,
		};
		// Intent precedes execution. The admission gap is never auto-replayed.
		writeAtomicJson(join(directory, "request.json"), { ...job, timeoutSeconds: request.timeoutSeconds });
		this.#jobs.set(id, job);
		try {
			this.persist();
		} catch (error) {
			this.#jobs.delete(id);
			throw error;
		}
		try {
			job.supervisorPid = this.#supervise(job);
			this.persist();
		} catch (error) {
			job.status = "interrupted";
			job.error = String(error);
			job.endedAt = Date.now();
			this.persist();
		}
		this.#options.changed?.();
		return job;
	}

	#supervise(job: BackgroundJob): number | undefined {
		const log = openSync(join(job.directory, "supervisor.log"), "a", 0o600);
		try {
			const supervisor = spawn(process.execPath, [this.#options.supervisor, job.directory], {
				detached: true,
				stdio: ["ignore", log, log],
				windowsHide: true,
			});
			supervisor.on("error", (error) => {
				if (this.#closed || this.#jobs.get(job.id) !== job) return;
				job.status = "failed";
				job.error = error.message;
				job.endedAt = Date.now();
				this.#dirty = true;
				this.#options.startFailed?.();
			});
			supervisor.unref();
			return supervisor.pid;
		} finally {
			closeSync(log);
		}
	}

	kill(job: BackgroundJob): void {
		this.#control(job, { action: "kill" });
	}
	input(job: BackgroundJob, input: string): void {
		this.#control(job, { action: "input", input });
	}
	#control(job: BackgroundJob, control: { action: "kill" | "input"; input?: string }): void {
		writeAtomicJson(join(job.directory, "controls", `${Date.now()}-${randomUUID()}.json`), {
			token: job.token,
			...control,
		});
	}

	/** Forgets the finished jobs (their logs stay); answers how many. */
	clearFinished(): number {
		const finished = this.list().filter((job) => job.status !== "running");
		for (const job of finished) this.#jobs.delete(job.id);
		this.persist();
		return finished.length;
	}
}
