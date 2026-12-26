// The texts people read.

import { subagentDefaultPlugin } from "./plugin.ts";

export const messages = subagentDefaultPlugin.messages({
	en: {
		label: "Subagents' default model",
		note: "Used by subagents started without a model, in Pi Roam and the pi CLI. If it reaches its usage limit, they continue on the main agent's model.",
		noteNone: "Subagents use the main agent's model, in Pi Roam and the pi CLI.",
		gone: (model: string) =>
			`${model} isn't available here. Choose another model, or No model to use the main agent's.`,
	},
});
