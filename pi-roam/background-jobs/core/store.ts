// Where jobs are kept: a folder per session, its registry written whole and atomically.

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { writeAtomicJson } from "./durable-file.mjs";

export { writeAtomicJson } from "./durable-file.mjs";

export function readJson<T>(file: string): T | undefined {
	if (!existsSync(file)) return undefined;
	// Corruption must surface, not silently erase the job history.
	return JSON.parse(readFileSync(file, "utf8")) as T;
}

/** The folder all jobs of `kind` are kept in. */
export function jobsRoot(kind: string): string {
	return join(process.env.PI_DURABLE_JOBS_DIR ?? join(homedir(), ".pi", "agent", "jobs"), kind);
}

/** The folder of one session's jobs of `kind`. */
export function jobsFolder(kind: string, sessionId: string): string {
	return join(jobsRoot(kind), createHash("sha256").update(sessionId).digest("hex"));
}

export interface DurableSnapshot<T> {
	version: 1;
	counter: number;
	jobs: T[];
}

export class DurableJobStore<T> {
	readonly directory: string;
	readonly file: string;
	constructor(directory: string) {
		this.directory = directory;
		this.file = join(directory, "registry.json");
	}
	load(): DurableSnapshot<T> | undefined {
		const state = readJson<DurableSnapshot<T>>(this.file);
		if (
			state &&
			(state.version !== 1 ||
				!Number.isSafeInteger(state.counter) ||
				state.counter < 0 ||
				!Array.isArray(state.jobs))
		) {
			throw new Error(`Invalid durable job registry: ${this.file}`);
		}
		return state;
	}
	save(counter: number, jobs: T[]): void {
		writeAtomicJson(this.file, { version: 1, counter, jobs });
	}
}
