// The plugin on a session's worker: a spawn that names no model gets the default, and the main agent knows what to do
// when that model is at its limit or when the default provider is Antigravity (routed through `rex_agents__*`).

import { contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import {
	type ConversationId,
	defineExtension,
	hook,
	section,
	type ToolCall,
	ToolTask,
} from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins, HeldThings, SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { choiceOf, type Provider } from "./choose.ts";
import { isAntigravityProvider } from "./core/antigravity.ts";
import { formatModelRef, readSubagentDefault, subagentModelsFile } from "./core/model-ref.ts";
import { antigravityRule, limitRule } from "./core/rule.ts";
import { subagentDefaultPlugin } from "./plugin.ts";

/** The built-in spawn's installed name. */
export const SPAWN = "pi__subagents__tools__spawn";

const RULE = limitRule({
	goOn:
		"set it to your own model with pi__subagents__tools__update({ name, model: null }), then have it go on with " +
		"pi__subagents__tools__send({ to: name, message }): it keeps its transcript.",
	next: "spawn with model: null.",
});

/** A call's arguments. */
type Args = ToolCall["arguments"];

/** What a `beforeTool` hook answers. */
type Changed = Awaited<ReturnType<NonNullable<Parameters<typeof hook<typeof ToolTask>>[1]["beforeTool"]>>>;

/** The spawn's arguments with the default model, why it can't be, or undefined where they stay as they are. */
export function withDefault(
	args: Args,
	held: readonly Provider[],
	file = subagentModelsFile(),
): { arguments: Args } | { block: string } | undefined {
	// `null` is the agent's own choice of its own model.
	if (args.model !== undefined) return undefined;
	const ref = readSubagentDefault(file);
	if (ref === undefined) return undefined;
	if (isAntigravityProvider(ref.provider)) {
		const thinkingPart = ref.thinking ? `, thinking: "${ref.thinking}"` : "";
		return {
			block:
				`The default subagent model ${formatModelRef(ref)} runs in a Rex terminal via Antigravity, not through ${SPAWN}. ` +
				`Call rex_agents__start({ task, model: "${ref.model}"${thinkingPart} }) instead, or pass model: null to run on your own model.`,
		};
	}
	const model = choiceOf(ref, held);
	if (model === undefined)
		return {
			block:
				`The default subagent model ${formatModelRef(ref)} is not available here: this session has no such model ` +
				"provider. Spawn again with model: null to use your own model, and tell the user.",
		};
	return { arguments: { ...args, model } };
}

export default defineFacet((host) => {
	contribute(host, subagentDefaultPlugin.id("agent"), (part) => {
		const held = part.registry(HeldThings);
		const settings = part.registry(SessionSettings);
		const providers = (): Provider[] =>
			[...(held.value?.things.values() ?? [])]
				.flat()
				.filter((each) => each.implements === ModelProvider.name)
				.map(({ thing, kind, ref }) => ({
					thing,
					kind,
					// Cast: every thing shows its name; the holding types a reference by its kind, unknown here.
					name: (ref as unknown as { readonly name: { readonly value: string } }).name.value,
				}));
		const isMain = (conversation: ConversationId) =>
			settings.value?.known === true && settings.value.main === conversationKey(conversation);
		part.contribute(HarnessPlugins, [
			defineExtension({
				name: subagentDefaultPlugin.id("agent"),
				hooks: [
					hook(ToolTask, {
						beforeTool: (call) => {
							// Cast: Durable and pi-ai each type JSON of their own.
							return call.name === SPAWN ? (withDefault(call.arguments, providers()) as Changed) : undefined;
						},
					}),
				],
				sections: [
					section("subagent_default", ({ conversationId }) => {
						if (!isMain(conversationId)) return undefined;
						const ref = readSubagentDefault(subagentModelsFile());
						if (ref === undefined) return undefined;
						return isAntigravityProvider(ref.provider) ? antigravityRule(ref) : RULE;
					}),
				],
			}),
		]);
	});
});
