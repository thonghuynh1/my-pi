// Every session's jobs on this server, and the telling of those that finished. A session's jobs are open while one
// runs or is still to be told; the rest stay in their folders.

import { createHash } from "node:crypto";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { SessionJobs, type Told } from "./core/jobs.ts";
import { finishedText } from "./core/tools.ts";

/** How long a refused telling waits, twice as long after each refusal up to the longest. */
const RETRY_MS = 5_000;
const LONGEST_RETRY_MS = 5 * 60_000;

/** A finished job's news for its session; the same `id` is the same news, sent again after an unsure end. */
export type News = { readonly session: string; readonly id: string; readonly text: string };

export type BookOptions = {
	/** The folder holding a folder of jobs per session. */
	readonly folder: string;
	/** The path of core/supervisor.mjs. */
	readonly supervisor: string;
	/** Puts the news in front of the session's agent; resolves once it is kept there. */
	readonly tell: (news: News) => Promise<void>;
	readonly failed: (what: string, error: unknown) => void;
	readonly now?: () => number;
};

export class JobBook {
	readonly #options: BookOptions;
	readonly #open = new Map<string, SessionJobs>();
	/** The sessions being told. */
	readonly #telling = new Set<string>();
	/** The sessions whose last telling failed. */
	readonly #waits = new Map<string, { readonly until: number; readonly ms: number }>();

	constructor(options: BookOptions) {
		this.#options = options;
	}

	/** `session`'s jobs, with what their supervisors wrote taken in. */
	of(session: string): SessionJobs {
		// A session's id names its folder.
		if (!/^[\w-]+$/.test(session)) throw new Error(`background jobs: ${session} is no session's id`);
		let jobs = this.#open.get(session);
		if (jobs === undefined) {
			const { folder, supervisor, failed } = this.#options;
			const opened = new SessionJobs({
				directory: join(folder, session),
				supervisor,
				startFailed: () => {
					try {
						opened.reconcile();
					} catch (error) {
						failed("a job that did not start was not written down", error);
					}
				},
			});
			jobs = opened;
			this.#open.set(session, jobs);
		}
		jobs.reconcile();
		return jobs;
	}

	/** Opens the sessions with jobs left from before, so those that ended meanwhile are told. */
	async recover(): Promise<void> {
		const sessions = await readdir(this.#options.folder).catch((error: NodeJS.ErrnoException) => {
			if (error.code === "ENOENT") return [];
			throw error;
		});
		for (const session of sessions) this.#tend(session);
		this.look();
	}

	/** Looks after every open session: takes in its jobs' news, tells what finished, lets go of what is over. */
	look(): void {
		for (const session of [...this.#open.keys()]) this.#tend(session);
	}

	#tend(session: string): void {
		try {
			const jobs = this.of(session);
			const finished = jobs.untold();
			if (finished.length > 0) {
				void this.#tell(session, jobs);
			} else if (jobs.running().length === 0) {
				this.#open.delete(session);
				this.#waits.delete(session);
			}
		} catch (error) {
			// Its files unreadable: let go, so one broken session is told once and stops no other.
			this.#open.delete(session);
			this.#options.failed(`the jobs of session ${session} could not be read`, error);
		}
	}

	async #tell(session: string, jobs: SessionJobs): Promise<void> {
		const now = this.#options.now ?? Date.now;
		const wait = this.#waits.get(session);
		if (this.#telling.has(session) || (wait !== undefined && now() < wait.until)) return;
		this.#telling.add(session);
		try {
			for (const job of jobs.untold()) {
				const told = jobs.told([job]);
				await this.#options.tell({ session, id: newsId(job.token, told), text: finishedText(jobs, [job]) });
				jobs.confirm(told);
			}
			this.#waits.delete(session);
		} catch (error) {
			const ms = Math.min(LONGEST_RETRY_MS, wait === undefined ? RETRY_MS : wait.ms * 2);
			this.#waits.set(session, { until: now() + ms, ms });
			// Said once: an archived session refuses until it is restored.
			if (wait === undefined) this.#options.failed(`session ${session} was not told of a finished job yet`, error);
		} finally {
			this.#telling.delete(session);
		}
	}

	/** The jobs running now in every open session (a session with one running stays open). */
	runningJobs(): { session: string; id: string; command: string; startedAt: number }[] {
		return [...this.#open].flatMap(([session, jobs]) =>
			jobs.running().map(({ id, command, startedAt }) => ({ session, id, command, startedAt })),
		);
	}

	/** Lets go of every session; the jobs go on. */
	close(): void {
		for (const jobs of this.#open.values()) jobs.close();
		this.#open.clear();
	}
}

/** One outcome of one job: another outcome of it is other news. */
function newsId(token: string, told: readonly Told[]): string {
	return createHash("sha256")
		.update(JSON.stringify([token, told]))
		.digest("hex")
		.slice(0, 32);
}
