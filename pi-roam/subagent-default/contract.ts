// The default subagent model as the Pi's owners see and choose it.

import { method, nul, obj, opt, Server, type Static, str, union } from "@earendil-works/pi-roam/v1";
import { subagentDefaultPlugin } from "./plugin.ts";

/** A model as the setting names it (`core/model-ref.ts`); `null`: the main agent's own. */
export const Named = union([
	obj({
		provider: str({ min: 1, max: 200 }),
		model: str({ min: 1, max: 300 }),
		thinking: opt(str({ max: 20 })),
		login: opt(str({ max: 200 })),
	}),
	nul(),
]);
export type Named = Static<typeof Named>;

export const SubagentDefault = subagentDefaultPlugin.remote("default", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	/** The setting now, also as the pi CLI changed it. */
	state: { named: Named },
	methods: { set: method(obj({ named: Named }), nul()) },
});
