// The server's part: keeps the jobs, asks at each call whether the session's agents may run commands on this device, and
// puts a finished job's news in front of its session's agent.

import { createHash } from "node:crypto";
import { join } from "node:path";
import { pluginFile } from "@earendil-works/chord/plugins";
import {
	allow,
	type Ctx,
	constant,
	contribute,
	defineFacet,
	deny,
	forbidden,
	invalid,
	type PiRoamPrincipal,
	reportError,
	type SessionId,
	untilAborted,
} from "@earendil-works/pi-roam/v1";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { admitOwner, OneThing, ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { agentsHoldWork } from "@earendil-works/pi-roam/v1/server/control";
import { SessionControl } from "@earendil-works/pi-roam/v1/sessions";
import { JobBook } from "./book.ts";
import { Jobs, type RunningJob, RunningJobs } from "./contract.ts";
import { bashShell } from "./core/shell.ts";
import { jobsRoot } from "./core/store.ts";
import { type Answer, inputJob, jobStatus, killJob, listJobs, runJob } from "./core/tools.ts";
import { startFolder } from "./folder.ts";
import { backgroundJobsPlugin } from "./plugin.ts";

const LOOK_MS = 500;
const NOT_WORKER = deny("background jobs: a session's agents only");

const said = ({ text }: Answer) => ({ text });

export default defineFacet((host) => {
	let book: JobBook | undefined;
	contribute(host, backgroundJobsPlugin.id("watching"), (self) => {
		const runtime = self.registry(ServerRuntime);
		self.onLive(async (ctx) => {
			const own = new JobBook({
				// Each Pi of this computer tells its own sessions only.
				folder: join(
					jobsRoot("roam"),
					createHash("sha256").update(runtime.value.dataDir).digest("hex").slice(0, 12),
				),
				supervisor: pluginFile("core/supervisor.mjs"),
				tell: ({ session, id, text }) =>
					runtime.value.host.root(async (root) => {
						// Behind the run under way, never into it.
						await (await root.get(SessionControl, { session: session as SessionId })).send(
							{
								text,
								author: { kind: "plugin", plugin: backgroundJobsPlugin.name, name: "Background jobs" },
								requestId: id,
								whenBusy: "followUp",
							},
							root,
						);
					}, ctx),
				failed: (what, error) => reportError(`background jobs: ${what}`, error),
			});
			await own.recover();
			book = own;
			const timer = setInterval(() => own.look(), LOOK_MS);
			try {
				await untilAborted(ctx);
			} finally {
				clearInterval(timer);
				if (book === own) book = undefined;
				own.close();
			}
		});
	});
	host.serve(
		Jobs,
		(_params, _principal, { session }) => {
			/** The session's jobs, for agents who may run commands on this device now. */
			const jobs = async (ctx: Ctx<PiRoamPrincipal>) => {
				if (!(await agentsHoldWork(session, ctx)))
					throw forbidden("background jobs: this session's agents may not work on this device (ask a person)");
				if (book === undefined) throw new Error("background jobs: still starting, try again in a moment");
				return book.of(session);
			};
			return {
				run: async ({ requestId, machine, folder, command, cwd, ...rest }, ctx) => {
					await jobs(ctx);
					if (machine !== (await ctx.get(OneThing, { kind: ThisDevice.name })).thing.value)
						throw invalid(
							"args",
							"background jobs: they run on this device only, and this session works on another machine",
						);
					const shell = await bashShell();
					if (shell === undefined) throw new Error("background jobs: no bash found; install Git for Windows");
					const at = await startFolder(folder, cwd);
					return said(
						runJob(await jobs(ctx), { ...rest, requestId, command, cwd: at, shell, shellLabel: shell.label }),
					);
				},
				status: async (args, ctx) => said(jobStatus(await jobs(ctx), args)),
				list: async (args, ctx) => said(listJobs(await jobs(ctx), args)),
				kill: async (args, ctx) => said(killJob(await jobs(ctx), args)),
				input: async (args, ctx) => said(inputJob(await jobs(ctx), args)),
				running: async () => ({ count: book?.of(session).running().length ?? 0 }),
			};
		},
		{
			admit: (_params, principal) =>
				constant(principal.kind === "worker" ? allow({ session: principal.session }) : NOT_WORKER),
		},
	);
	// The owners' pages: every session's running jobs, read from the book as it looks, and Stop.
	host.serve(
		RunningJobs,
		(_params, _principal, _admitted, self) => {
			const jobs = self.writable<RunningJob[]>([]);
			const read = () => {
				const now = (book?.runningJobs() ?? []) as RunningJob[];
				if (JSON.stringify(now) !== JSON.stringify(jobs.value)) jobs.set(now);
			};
			self.onLive(async (ctx) => {
				read();
				const timer = setInterval(read, LOOK_MS);
				try {
					await untilAborted(ctx);
				} finally {
					clearInterval(timer);
				}
			});
			return {
				jobs: self.derive([jobs], ([now]) => now),
				kill: async ({ session, jobId }) => {
					if (book === undefined) throw new Error("background jobs: still starting, try again in a moment");
					const answer = said(killJob(book.of(session), { jobId }));
					read();
					return answer;
				},
			};
		},
		{ admit: admitOwner },
	);
});
