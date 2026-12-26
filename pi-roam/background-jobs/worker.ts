// The plugin on a session's worker: the main agent's bg_* tools, called on the server, and the refusal of waiting for a
// job by sleeping. What the tools say and do is in core/, shared with the pi CLI's extension.

import {
	bool,
	type Ctx,
	contribute,
	defineFacet,
	invalid,
	num,
	obj,
	opt,
	type PiRoamPrincipal,
	type Reference,
	str,
} from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { chord, defineExtension, hook, ToolTask } from "@earendil-works/pi-roam/v1/worker";
import { defineTool, HarnessPlugins, SessionHarness, SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { Jobs } from "./contract.ts";
import { PROTOCOL, SLEEP_REFUSED, sleeps, TOOLS } from "./core/tools.ts";
import { backgroundJobsPlugin } from "./plugin.ts";

type Server = Reference<typeof Jobs>;
type Call = (server: Server, ctx: Ctx<PiRoamPrincipal>) => Promise<{ readonly text: string }>;

/** Asks the server, and gives the model its text. */
async function ask(context: Parameters<typeof chord>[1], call: Call) {
	const { text } = await chord(async (ctx) => call(await ctx.get(Jobs, {}), ctx), context);
	return { output: [{ type: "text" as const, text }] };
}

/** Each is the model's own to call, and the main agent's alone: a subagent's end of turn is its report. */
const OFFERED = { direct: true, scope: "main" } as const;

export default defineFacet((host) => {
	contribute(host, backgroundJobsPlugin.id("agent"), (part) => {
		const harness = part.registry(SessionHarness);
		const settings = part.registry(SessionSettings);
		const run = defineTool({
			...OFFERED,
			name: TOOLS.run.name,
			// The rules come with the tool, so only the agent that has it reads them.
			description: `${TOOLS.run.description("The command runs in bash, on this device.")}\n\n${PROTOCOL}`,
			parameters: obj({
				command: str({ min: 1 }),
				cwd: opt(str({ max: 4096 })),
				timeoutSeconds: opt(num({ min: 0 })),
				notifyOnFinish: opt(bool()),
			}),
			// The server starts one job per call: a rerun after a restart answers with the first.
			replay: "safe",
			execute: async (args, api, context) => {
				const location = await harness.value?.location(conversationKey(api.conversationId), context);
				if (location === undefined) throw invalid("args", "background jobs: this conversation works in no folder");
				return ask(context, (server, ctx) =>
					server.run({ ...args, ...location, requestId: String(api.taskId) }, ctx),
				);
			},
		});
		const status = defineTool({
			...OFFERED,
			name: TOOLS.status.name,
			description: TOOLS.status.description,
			parameters: obj({ jobId: str(), lines: opt(num()) }),
			replay: "safe",
			execute: async (args, _api, context) => ask(context, (server, ctx) => server.status(args, ctx)),
		});
		const list = defineTool({
			...OFFERED,
			name: TOOLS.list.name,
			description: TOOLS.list.description,
			parameters: obj({ status: opt(str()) }),
			replay: "safe",
			execute: async (args, _api, context) => ask(context, (server, ctx) => server.list(args, ctx)),
		});
		const kill = defineTool({
			...OFFERED,
			name: TOOLS.kill.name,
			description: TOOLS.kill.description,
			parameters: obj({ jobId: str() }),
			execute: async (args, _api, context) => ask(context, (server, ctx) => server.kill(args, ctx)),
		});
		const input = defineTool({
			...OFFERED,
			name: TOOLS.input.name,
			description: TOOLS.input.description,
			parameters: obj({ jobId: str(), input: str() }),
			execute: async (args, _api, context) => ask(context, (server, ctx) => server.input(args, ctx)),
		});
		const noSleeping = hook(ToolTask, {
			beforeTool: async (call, api, context) => {
				if (call.name !== "bash" || !sleeps(String(call.arguments.command ?? ""))) return undefined;
				// The main agent's rule: a subagent has no jobs and may wait for its own work.
				const known = settings.value;
				if (!known?.known || known.main !== conversationKey(api.conversationId)) return undefined;
				// Not known is no reason to refuse a command.
				const { count } = await chord(async (ctx) => (await ctx.get(Jobs, {})).running({}, ctx), context).catch(
					() => ({
						count: 0,
					}),
				);
				return count > 0 ? { block: SLEEP_REFUSED } : undefined;
			},
		});
		part.contribute(HarnessPlugins, [
			defineExtension({
				name: backgroundJobsPlugin.id("agent"),
				tools: [run, status, list, kill, input],
				hooks: [noSleeping],
			}),
		]);
	});
});
