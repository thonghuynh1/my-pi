// The accounts' usage as the Pi's owners see it. No login or token is ever in it.

import {
	arr,
	bool,
	method,
	nul,
	num,
	obj,
	oneOf,
	opt,
	plugin,
	Server,
	type Static,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { usagePlugin } from "./plugin.ts";

/** One limit of an account (`core/view.ts`): how much of it is used, in percent, when it begins anew, how long it lasts. */
export const MeterRow = obj({
	id: str(),
	group: str(),
	label: str(),
	used: num(),
	resetsAt: opt(num()),
	seconds: opt(num()),
});
export type MeterRow = Static<typeof MeterRow>;

export const Account = obj({
	id: str(),
	name: str(),
	/** The model provider kind whose mark it shows; none: its name's first letter. */
	mark: str(),
	/** Whether Pi's own login reads it, so its agents spend it; else a command line's login of this computer. */
	pi: bool(),
	plan: opt(str()),
	freshness: oneOf("ok", "stale", "failed", "loading"),
	problem: opt(str()),
	readAt: opt(num()),
	meters: arr(MeterRow),
	spend: opt(obj({ used: num(), limit: opt(num()), currency: str() })),
	balance: opt(obj({ available: num(), spent: opt(num()), currency: str() })),
	credits: opt(num()),
	resetsAt: opt(num()),
	resets: opt(num()),
	/** Pi's login it is read with, by its thing's id. */
	login: opt(str()),
	/** An Antigravity account's address, and whether its command line is signed in to it. */
	agy: opt(obj({ email: str(), active: bool() })),
});
export type Account = Static<typeof Account>;

/** A Codex reset credit, as its provider describes it. */
export const Credit = obj({ id: str(), title: str(), resetType: str(), status: str(), expiresAt: opt(str()) });
export type Credit = Static<typeof Credit>;

/**
 * What came of spending a credit: `accepted`; `unsent`, nothing was spent; `unsure`, no answer came, so it may be spent:
 * only the same `request` again is safe.
 */
export const ResetEnd = oneOf("accepted", "unsent", "unsure");
export type ResetEnd = Static<typeof ResetEnd>;

export const Usage = usagePlugin.remote("usage", {
	version: 2,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	/** The accounts read or being read; `silent`, those that were never read, each with why. */
	state: { accounts: arr(Account), silent: arr(Account), reading: bool() },
	/** Reads every account again, but one read less than a minute ago or whose provider asked to wait. */
	methods: {
		refresh: method(obj({}), nul()),
		/** The reset credits of the Codex account read with Pi's login `login`, and whose account that is. */
		credits: method(obj({ login: str() }), obj({ owner: str(), credits: arr(Credit) })),
		/** Spends `credit` of `owner`'s, for good; `request` names this one spending, so asked again it is not another. */
		reset: method(
			obj({ login: str(), owner: str(), credit: str({ min: 1 }), request: str({ min: 8, max: 100 }) }),
			obj({ end: ResetEnd }),
		),
		/** Opens Antigravity's own sign-in in a window of the computer Pi runs on. */
		signInAgy: method(obj({}), nul()),
	},
});

const Named = union([
	obj({
		provider: str({ min: 1, max: 200 }),
		model: str({ min: 1, max: 300 }),
		thinking: opt(str({ max: 20 })),
		login: opt(str({ max: 200 })),
	}),
	nul(),
]);

/**
 * The default subagent model, `tp.subagent-default`'s own (its `contract.ts`): bound by its name, so declared here as it
 * is there; without that plugin nothing serves it.
 */
export const SubagentDefault = plugin("tp.subagent-default").remote("default", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: { named: Named },
	methods: { set: method(obj({ named: Named }), nul()) },
});
