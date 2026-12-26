// The words between a session's main agent and the agents in its Rex terminals: what each side reads of the other.
// Each says how to answer, and that an answer is only for what needs one: two agents that always answer never stop.

/** The text a manually launched agent in a Rex terminal gets from the session's main agent: typed in as one message. */
export function fromMain(text: string): string {
	return `[Message from Pi's main agent] ${text.replace(/\r/g, "").trim()}\n(To answer, use the pi_tell_main tool, only if the message needs a reply.)`;
}

/** The text a Rex subagent (`rex_agents__start`) gets: no `pi_tell_main` hint because its `Stop` hook owns reply delivery. */
export function subagentTask(text: string): string {
	return `[Subagent task from Pi's main agent] ${text.replace(/\r/g, "").trim()}`;
}

/** `text` without the how-to-answer line `toMain` adds: what a reader of the chat wants is the message. */
export function withoutHint(text: string): string {
	return text.replace(/\n\n\(From [^\n]*, in a Rex terminal of this session\. To answer, use rex_agents__send[^\n]*\)\s*$/, "");
}

/** The text the session's main agent gets from agent `name`: after its sender block, with how to answer. */
export function toMain(name: string, text: string): string {
	return `${text.trim()}\n\n(From ${name}, in a Rex terminal of this session. To answer, use rex_agents__send to "${name}", only if it needs a reply; never just to acknowledge.)`;
}
