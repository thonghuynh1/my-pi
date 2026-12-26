// What the page asks the server: whether a folder's repo has a cockpit, and what its plans say now.

import { arr, bool, EpochMs, int, obj, oneOf, Server, type Static, str } from "@earendil-works/pi-roam/v1";
import { cockpitPlugin } from "./plugin.ts";

export const Stage = oneOf("grill", "plan", "build", "verify", "done");
export type Stage = Static<typeof Stage>;

/** One plan (a slice, or a feature of one plan) as its files say it. */
export const Plan = obj({
	id: str(),
	title: str(),
	feature: str(),
	stage: Stage,
	/** Decisions nobody made yet. */
	waiting: int(),
	tests: obj({ passed: int(), failed: int(), total: int() }),
	/** `fixed`: said to be, not verified yet. */
	feedback: obj({ open: int(), blockers: int(), fixed: int() }),
	tasks: obj({ closed: int(), total: int() }),
	/** `known`: the code was compared with the plan (`projections cover`). */
	wires: obj({ known: bool(), wired: int(), total: int() }),
	/** The working flow (`plan.flow`): steps, steps a decision adds or removes, open decisions on a step. */
	flow: obj({ steps: int(), changed: int(), openOnSteps: int() }),
	/** `check-cockpit` while grilling or planning: whether the live cockpit keeps up with the ledger. */
	cockpit: obj({ checked: bool(), ok: bool(), problems: arr(str()) }),
	/** The file of the plan changed last, and when. */
	changed: obj({ file: str(), at: EpochMs }),
});
export type Plan = Static<typeof Plan>;

const Folder = { folder: str({ min: 1, max: 4096 }) };

/** Whether the repo `folder` is in has a cockpit someone works with: cheap, held by every session shown. */
export const HasCockpit = cockpitPlugin.remote("has", {
	version: 1,
	params: Folder,
	hostAddress: () => Server(),
	admission: obj({}),
	state: { has: bool() },
	methods: {},
});

/** The plans of the repo `folder` is in, the one changed last first. */
export const Cockpit = cockpitPlugin.remote("cockpit", {
	version: 1,
	params: Folder,
	hostAddress: () => Server(),
	admission: obj({}),
	state: {
		status: oneOf("starting", "none", "ready", "failed"),
		/** Why, where it failed. */
		problem: str(),
		plans: arr(Plan),
		/** Where code-viewer's cockpit of this repo shows, on Pi's own computer; `&plan=<id>` picks one. */
		url: str(),
	},
	methods: {},
});
