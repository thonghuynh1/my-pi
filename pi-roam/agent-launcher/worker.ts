// The launcher on a session's worker: the main agent's tools over the session's agents in Rex terminals, `list` to see
// them and `send` to type a message into one; they answer through the bridge's `pi_tell_main`.

import { arr, bool, contribute, defineFacet, described, obj, str } from "@earendil-works/pi-roam/v1";
import { chord, defineExtension } from "@earendil-works/pi-roam/v1/worker";
import { answered, defineTool, HarnessPlugins } from "@earendil-works/pi-roam/v1/worker/harness";
import { SessionAgent, SessionAgents } from "./contract.ts";
import { agentLauncherPlugin } from "./plugin.ts";

/** The tools' namespace, listed in every request of code mode, so the main agent finds them. */
const REX_AGENTS = {
	name: "rex_agents",
	description:
		"The agents (Antigravity, Codex, Claude Code…) running in Rex terminals of this session: list them, send one a message; they answer in this conversation.",
};

const list = defineTool({
	name: "rex_agents__list",
	description:
		"Lists the agents running in Rex terminals of this session (Antigravity, Codex, Claude Code and others the person started): each one's name, what it is doing (working, needs, done, idle) and whether it is a plain shell.",
	parameters: obj({}),
	structuredOutputSchema: obj({ agents: arr(SessionAgent) }),
	replay: "safe",
	scope: "main",
	namespace: REX_AGENTS,
	execute: async (_args, _api, context) =>
		answered(await chord(async (ctx) => (await ctx.get(SessionAgents, {})).list({}, ctx), context)),
});

const send = defineTool({
	name: "rex_agents__send",
	description:
		"Sends a message to an agent running in a Rex terminal of this session, typed into it as one prompt. It answers later with a message of its own in this conversation (it has the pi_tell_main tool); don't wait for it in the same turn. Don't answer its answers just to acknowledge them: two agents that always reply never stop.",
	parameters: obj({
		to: described(str({ min: 1, max: 60 }), "The agent's name, as rex_agents__list gives it."),
		text: described(str({ min: 1, max: 8000 }), "The message."),
	}),
	structuredOutputSchema: obj({ sent: bool(), why: str() }),
	scope: "main",
	namespace: REX_AGENTS,
	execute: async (args, _api, context) =>
		answered(await chord(async (ctx) => (await ctx.get(SessionAgents, {})).send(args, ctx), context)),
});

export default defineFacet((host) => {
	contribute(host, agentLauncherPlugin.id("talk"), (part) => {
		part.contribute(HarnessPlugins, [defineExtension({ name: agentLauncherPlugin.id("talk"), tools: [list, send] })]);
	});
});
