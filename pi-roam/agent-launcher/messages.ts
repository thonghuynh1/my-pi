// The texts people read.

import { agentLauncherPlugin } from "./plugin.ts";

export const messages = agentLauncherPlugin.messages({
	en: {
		button: "Agents",
		action: "New agent…",
		title: "Start an agent",
		tab: "Agent",
		elsewhere: "Agents",
		working: "Working",
		needs: "Needs you",
		done: "Done",
		idle: "Idle",
		running: "Running in this session",
		new: "New",
		end: "End",
		endOf: (name: string) => `End ${name}`,
		endTitle: (name: string) => `End ${name}?`,
		endText: "What it is doing stops at once. Its conversation is the agent's own to keep.",
		inSession: "In a tab beside the chat, in the folder this session works in.",
		inProject: (name: string) => `In a new session of ${name}, in the project's folder.`,
		resume: "Continue last",
		resumeOf: (agent: string) => `Continue the last ${agent} conversation`,
		loading: "Looking for agents…",
		none: "None of the agents this launcher knows is installed on Pi's computer.",
		notStarted: "The agent wasn't started",
		noFolder: "This session works in no folder, so there is nowhere to start an agent.",
		cantMake: "You can't make a session in this project.",
		noTerminals: "This Pi's terminals can't be reached. After an update of Pi Roam the launcher may need one too.",
		notTyped: (command: string) => `The terminal is open, but the command wasn't typed. Type it yourself: ${command}`,
	},
});
