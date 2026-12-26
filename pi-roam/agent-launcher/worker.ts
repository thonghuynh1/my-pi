// The launcher on a session's worker: the main agent's tools over the session's agents in Rex terminals:
// `start` to spawn an Antigravity subagent, `list` to see running agents, `send` to follow up, and `stop` to end one.

import {
	type Admission,
	type Admit,
	allow,
	arr,
	bool,
	constant,
	contribute,
	defineFacet,
	deny,
	described,
	obj,
	opt,
	type PiRoamPrincipal,
	str,
} from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { chord, defineExtension } from "@earendil-works/pi-roam/v1/worker";
import { answered, defineTool, HarnessPlugins, SessionHarness, Shows } from "@earendil-works/pi-roam/v1/worker/harness";
import { SessionAgent, SessionAgents, ShowWidget } from "./contract.ts";
import { agentLauncherPlugin } from "./plugin.ts";

const SERVER: Admission<Record<string, never>> = allow({});
const NOT_SERVER: Admission<never> = deny("agent launcher: server only");

const serverOnly: Admit<typeof ShowWidget, PiRoamPrincipal> = (_params, principal) =>
	constant(principal.kind === "server" ? SERVER : NOT_SERVER);

/** The tools' namespace, listed in every request of code mode, so the main agent finds them. */
const REX_AGENTS = {
	name: "rex_agents",
	description:
		"The agents (Antigravity, Codex, Claude Code…) running in Rex terminals of this session: start an Antigravity subagent, list them, send one a follow-up, or stop one; their final replies arrive automatically in this conversation.",
};

export default defineFacet((host) => {
	host.serve(
		ShowWidget,
		(_params, _principal, _admitted, self) => {
			const shows = self.get(Shows, {});
			return {
				show: async ({ thing }, ctx) => {
					await shows.show({ thing }, ctx);
					return null;
				},
			};
		},
		{ admit: serverOnly },
	);
	contribute(host, agentLauncherPlugin.id("talk"), (part) => {
		const harness = part.registry(SessionHarness);

		const list = defineTool({
			name: "rex_agents__list",
			description:
				"Lists the agents running in Rex terminals of this session (Antigravity, Codex, Claude Code and others): each one's name, what it is doing (working, needs, done, idle) and whether it is a plain shell.",
			parameters: obj({}),
			structuredOutputSchema: obj({ agents: arr(SessionAgent) }),
			replay: "safe",
			scope: "main",
			namespace: REX_AGENTS,
			execute: async (_args, _api, context) =>
				answered(await chord(async (ctx) => (await ctx.get(SessionAgents, {})).list({}, ctx), context)),
		});

		const start = defineTool({
			name: "rex_agents__start",
			description:
				"Starts an Antigravity (`agy`) subagent in a visible Rex terminal of this session with a task. End your turn and keep chatting while it works; its final reply arrives automatically when the turn finishes.",
			parameters: obj({
				task: described(str({ min: 1, max: 8000 }), "The task for the Antigravity subagent."),
				name: opt(described(str({ min: 1, max: 60 }), "Optional tab name (defaults to Antigravity).")),
				folder: opt(described(str({ max: 4096 }), "Optional folder override (defaults to the session's working folder).")),
				model: opt(described(str({ min: 1, max: 300 }), "Optional Antigravity model id or name (e.g. gemini-4-neon, gemini-helium).")),
				thinking: opt(described(str({ max: 20 }), "Optional thinking level (low, medium, high, xhigh).")),
			}),
			structuredOutputSchema: obj({ started: bool(), name: str(), terminal: str(), why: str() }),
			scope: "main",
			namespace: REX_AGENTS,
			execute: async (args, api, context) => {
				let folder = args.folder?.trim() || undefined;
				if (folder === undefined) {
					const location = await harness.value?.location(conversationKey(api.conversationId), context);
					folder = location?.folder;
				}
				if (folder === undefined || folder === "") {
					return answered({
						started: false,
						name: "",
						terminal: "",
						why: "This session works in no folder; pass folder explicitly to start an Antigravity subagent.",
					});
				}
				return answered(
					await chord(async (ctx) => (await ctx.get(SessionAgents, {})).start({ ...args, folder }, ctx), context),
				);
			},
		});

		const send = defineTool({
			name: "rex_agents__send",
			description:
				"Sends a follow-up message to an agent running in a Rex terminal of this session. Refuses cleanly while a subagent is still working, waiting for approval, or delivering its previous reply. Don't answer its answers just to acknowledge them.",
			parameters: obj({
				to: described(str({ min: 1, max: 60 }), "The agent's name, as rex_agents__list or rex_agents__start gives it."),
				text: described(str({ min: 1, max: 8000 }), "The follow-up message."),
			}),
			structuredOutputSchema: obj({ sent: bool(), why: str() }),
			scope: "main",
			namespace: REX_AGENTS,
			execute: async (args, _api, context) =>
				answered(await chord(async (ctx) => (await ctx.get(SessionAgents, {})).send(args, ctx), context)),
		});

		const stop = defineTool({
			name: "rex_agents__stop",
			description:
				"Stops a running Rex agent in this session, closing its Rex terminal and suppressing any pending reply.",
			parameters: obj({
				name: described(str({ min: 1, max: 60 }), "The agent's name, as rex_agents__list or rex_agents__start gives it."),
			}),
			structuredOutputSchema: obj({ stopped: bool(), why: str() }),
			scope: "main",
			namespace: REX_AGENTS,
			execute: async (args, _api, context) =>
				answered(await chord(async (ctx) => (await ctx.get(SessionAgents, {})).stop(args, ctx), context)),
		});

		part.contribute(HarnessPlugins, [
			defineExtension({ name: agentLauncherPlugin.id("talk"), tools: [list, start, send, stop] }),
		]);
	});
});
