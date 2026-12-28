// The server's part: looks at the plans of the repos the pages show, and lets Pi's page frame code-viewer's cockpit.

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { defineFacet, untilAborted } from "@earendil-works/pi-roam/v1";
import { admitOwner, Http } from "@earendil-works/pi-roam/v1/server";
import { checkCockpit, NOT_CHECKED } from "./check.ts";
import { Cockpit, HasCockpit, type Plan } from "./contract.ts";
import { lastChange, plansOf } from "./repo.ts";
import { countTasks, flowOf, isFresh, liveOf, stageOf } from "./summary.ts";
import { ORIGINS, type Read, Viewer } from "./viewer.ts";

/** How often the files are looked at while a page watches. */
const LOOK_MS = 1000;
/** How often a repo is looked at for its first plan, or for whether its plans are still worked with. */
const FIND_MS = 5000;
/** Plans nobody touched for so long open no panel by themselves. */
const RECENT_MS = 7 * 24 * 60 * 60 * 1000;

const text = (path: string) => readFile(path, "utf8").catch(() => undefined);

function parseJson(raw: string | undefined): unknown {
	try {
		return raw === undefined ? undefined : JSON.parse(raw);
	} catch {
		return undefined;
	}
}

/** `read` with what code-viewer doesn't say: the tasks, the stage and the last change. */
export async function planOf({ folder, decisions, ...read }: Read): Promise<Plan> {
	const names = (await readdir(join(folder, "tasks")).catch(() => [])).filter((name) => name.endsWith(".md"));
	const [plan, verification, spec, live, changed, ...bodies] = await Promise.all([
		text(join(folder, "plan.md")),
		text(join(folder, "verification.md")),
		text(join(folder, "plan.spec.json")),
		text(join(folder, "live.json")),
		lastChange(folder),
		...names.map((name) => text(join(folder, "tasks", name))),
	]);
	const tasks = countTasks(bodies.map((body) => body ?? ""));
	const stage = stageOf({ decisions, plan, verification, tasks, openFeedback: read.feedback.open });
	const working = liveOf(parseJson(live), parseJson(spec));
	return {
		...read,
		waiting: decisions.waiting,
		tasks,
		stage,
		flow: flowOf(parseJson(spec)),
		// The cockpit matters while the grill runs: a built slice's old cockpit is not a problem now.
		cockpit: stage === "grill" || stage === "plan" ? await checkCockpit(folder) : NOT_CHECKED,
		changed: { file: changed.file, at: Math.round(changed.at) as Plan["changed"]["at"] },
		...(working === undefined ? {} : { live: working }),
	};
}

/** Runs `look` now and `ms` after each end of it, until `ctx` ends. */
async function every(ms: number, ctx: Parameters<typeof untilAborted>[0], look: () => Promise<void>): Promise<void> {
	let timer: NodeJS.Timeout | undefined;
	let over = false;
	const next = async () => {
		await look();
		if (!over) timer = setTimeout(() => void next(), ms);
	};
	void next();
	try {
		await untilAborted(ctx);
	} finally {
		over = true;
		clearTimeout(timer);
	}
}

export default defineFacet((host, self) => {
	const viewer = new Viewer();
	self.contribute(Http, { csp: { "frame-src": ORIGINS } });
	host.serve(
		HasCockpit,
		({ folder }, _principal, _admitted, own) => {
			const has = own.writable(false);
			own.onLive((ctx) =>
				every(FIND_MS, ctx, async () => {
					const plans = await plansOf(folder).catch(() => undefined);
					const now = plans !== undefined && Date.now() - plans.at < RECENT_MS;
					if (has.value !== now) has.set(now);
				}),
			);
			return { has: own.derive([has], ([now]) => now) };
		},
		{ admit: admitOwner },
	);
	host.serve(
		Cockpit,
		({ folder }, _principal, _admitted, own) => {
			type State = { status: "starting" | "none" | "ready" | "failed"; problem: string; plans: Plan[]; url: string };
			const state = own.writable<State>({ status: "starting", problem: "", plans: [], url: "" });
			own.onLive(async (ctx) => {
				const done = viewer.watch();
				let seen = "";
				let found = 0;
				let plans: Awaited<ReturnType<typeof plansOf>>;
				const say = (next: State) => {
					if (JSON.stringify(next) !== JSON.stringify(state.value)) state.set(next);
				};
				try {
					await every(LOOK_MS, ctx, async () => {
						try {
							if (Date.now() - found >= FIND_MS) {
								plans = await plansOf(folder);
								found = Date.now();
							}
							if (plans === undefined) return say({ status: "none", problem: "", plans: [], url: "" });
							// The files' last changes say whether there is anything to read again.
							const now = JSON.stringify([
								plans.roots,
								plans.folders,
								await Promise.all(plans.folders.map(lastChange)),
							]);
							if (now === seen && state.value.status === "ready") return;
							const read = await viewer.read(plans.roots);
							const all = await Promise.all(read.plans.map(planOf));
							const at = Date.now();
							all.sort(
								(a, b) =>
									Number(isFresh(b.live, at)) - Number(isFresh(a.live, at)) || b.changed.at - a.changed.at,
							);
							say({ status: "ready", problem: "", plans: all, url: read.url });
							seen = now;
						} catch (error) {
							say({ ...state.value, status: "failed", problem: String((error as Error)?.message ?? error) });
						}
					});
				} finally {
					done();
				}
			});
			return {
				status: own.derive([state], ([now]) => now.status),
				problem: own.derive([state], ([now]) => now.problem),
				plans: own.derive([state], ([now]) => now.plans),
				url: own.derive([state], ([now]) => now.url),
			};
		},
		{ admit: admitOwner },
	);
});
