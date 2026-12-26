// What an agent does when its subagents' model reached its limit, or when the default subagent provider is Antigravity.

/** `goOn`: how to go on on the agent's own model. `next`: how to start the next ones there. */
export function limitRule({ goOn, next }: { goOn: string; next: string }): string {
	return (
		"Subagents run on a default model of their own unless you name one; name one only when the user asks. " +
		"If a subagent fails because that model's usage limit was reached, don't stop, ask or retry on the same model: " +
		`${goOn} Until the limit resets, ${next} Tell the user in a line that you moved it to your own model and why. ` +
		"If your own model is the one at its limit, tell the user instead."
	);
}

/** Routing guidance for Pi Roam's main agent when `subagents.default` is `antigravity/<model>:<thinking>`. */
export function antigravityRule({ model, thinking }: { readonly model: string; readonly thinking?: string }): string {
	const level = thinking ? ` (${thinking})` : "";
	return (
		`The default subagent provider is Antigravity (${model}${level}), which runs in a Rex terminal instead of Pi Roam's built-in subagent runtime. ` +
		`Start subagents with rex_agents__start({ task, model: "${model}"${thinking ? `, thinking: "${thinking}"` : ""} }) (passing folder only when overriding the session folder). ` +
		"Use rex_agents__list to check status, rex_agents__send for follow-ups once a tab is idle or done, and rex_agents__stop to end one. " +
		"Do not call pi__subagents__tools__spawn unless the user asks for another provider or your own model (model: null)."
	);
}
