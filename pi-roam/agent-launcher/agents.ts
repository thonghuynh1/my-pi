// The agents the launcher knows. Another one is a line here: its program, and the command line that goes on with its
// last conversation.

export type Agent = {
	readonly id: string;
	readonly title: string;
	/** The program, as it is typed: what is looked for on the PATH. */
	readonly program: string;
	/** The command line that continues the last conversation. */
	readonly resume?: string;
};

export const AGENTS: readonly Agent[] = [
	{ id: "antigravity", title: "Antigravity", program: "agy", resume: "agy --continue" },
	{ id: "claude", title: "Claude Code", program: "claude", resume: "claude --continue" },
	{ id: "codex", title: "Codex", program: "codex", resume: "codex resume --last" },
	{ id: "opencode", title: "OpenCode", program: "opencode", resume: "opencode --continue" },
	{ id: "copilot", title: "Copilot", program: "copilot", resume: "copilot --continue" },
	{ id: "cursor", title: "Cursor", program: "cursor-agent" },
	{ id: "gemini", title: "Gemini", program: "gemini" },
	{ id: "muse", title: "Muse", program: "muse" },
	{ id: "pi", title: "Pi CLI", program: "pi", resume: "pi --continue" },
];

/** A shell alone, with nothing typed. */
export const SHELL: Agent = { id: "shell", title: "Terminal", program: "" };

/** Whether terminal `name` was opened by the launcher: `freeName` of something it opens. */
export function isLaunched(name: string): boolean {
	const title = name.replace(/ \d+$/, "");
	return [...AGENTS, SHELL].some((agent) => agent.title === title);
}

/** `title`, numbered past the terminals already named so: "Codex", "Codex 2". */
export function freeName(title: string, taken: readonly string[]): string {
	if (!taken.includes(title)) return title;
	let number = 2;
	while (taken.includes(`${title} ${number}`)) number += 1;
	return `${title} ${number}`;
}
