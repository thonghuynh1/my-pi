// What a session's worker asks the server: its agents' bg_* calls. The jobs are the server's, since a worker may stop
// while a job runs.

import { arr, bool, int, method, num, obj, opt, Server, SessionId, type Static, str } from "@earendil-works/pi-roam/v1";
import { backgroundJobsPlugin } from "./plugin.ts";

const JobId = str({ min: 1, max: 40 });
/** What the model reads. */
const Said = obj({ text: str() });

export const Jobs = backgroundJobsPlugin.remote("jobs", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	// The session is the calling worker's, never one it names.
	admission: obj({ session: SessionId }),
	state: {},
	methods: {
		/** Starts `command` in `cwd` (from `folder`, on `machine`); the same `requestId` again starts nothing. */
		run: method(
			obj({
				requestId: str({ min: 1, max: 200 }),
				machine: str({ max: 200 }),
				folder: str({ max: 4096 }),
				command: str({ min: 1 }),
				cwd: opt(str({ max: 4096 })),
				timeoutSeconds: opt(num({ min: 0 })),
				notifyOnFinish: opt(bool()),
			}),
			Said,
		),
		status: method(obj({ jobId: JobId, lines: opt(num()) }), Said),
		list: method(obj({ status: opt(str({ max: 40 })) }), Said),
		kill: method(obj({ jobId: JobId }), Said),
		input: method(obj({ jobId: JobId, input: str() }), Said),
		/** How many of the session's jobs run. */
		running: method(obj({}), obj({ count: int() })),
	},
});

/** A job that runs now, in `session`; `startedAt` in epoch milliseconds. */
export const RunningJob = obj({ session: SessionId, id: JobId, command: str(), startedAt: num() });
export type RunningJob = Static<typeof RunningJob>;

/** Every session's running jobs, for the Pi's owners' pages: the composer's chip, and Stop. */
export const RunningJobs = backgroundJobsPlugin.remote("running", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: { jobs: arr(RunningJob) },
	methods: {
		kill: method(obj({ session: SessionId, jobId: JobId }), Said),
	},
});
