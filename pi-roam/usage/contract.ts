// The accounts' usage as the Pi's owners see it. No login or token is ever in it.

import { arr, bool, method, nul, num, obj, oneOf, opt, Server, type Static, str } from "@earendil-works/pi-roam/v1";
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
});
export type Account = Static<typeof Account>;

export const Usage = usagePlugin.remote("usage", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	/** The accounts read or being read; `silent`, those that were never read, each with why. */
	state: { accounts: arr(Account), silent: arr(Account), reading: bool() },
	/** Reads every account again, but one read less than a minute ago or whose provider asked to wait. */
	methods: { refresh: method(obj({}), nul()) },
});
