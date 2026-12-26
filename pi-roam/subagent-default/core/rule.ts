// What an agent does when its subagents' model reached its limit; each side says how with its own tools.

/** `goOn`: how to go on on the agent's own model. `next`: how to start the next ones there. */
export function limitRule({ goOn, next }: { goOn: string; next: string }): string {
	return (
		"Subagents run on a default model of their own unless you name one; name one only when the user asks. " +
		"If a subagent fails because that model's usage limit was reached, don't stop, ask or retry on the same model: " +
		`${goOn} Until the limit resets, ${next} Tell the user in a line that you moved it to your own model and why. ` +
		"If your own model is the one at its limit, tell the user instead."
	);
}
