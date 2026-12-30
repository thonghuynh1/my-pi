import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	type ConversationId,
	defineExtension,
	GenerationTask,
	hook,
	type Message,
	type UserMessage,
} from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins, SessionHarness, SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { myReflexPlugin } from "./plugin.ts";

type Turn0Core = {
	runTurn0: (opts: {
		harness: string;
		conversationId: string;
		prompt: string;
		cwd: string;
	}) => { injected: boolean; systemMessage: string };
};

let corePromise: Promise<Turn0Core | null> | null = null;

function loadCore(): Promise<Turn0Core | null> {
	if (!corePromise) {
		const corePath = path.join(os.homedir(), ".agent-memory", "reflex", "turn0-core.mjs");
		corePromise = import(pathToFileURL(corePath).href)
			.then((mod) => (typeof mod?.runTurn0 === "function" ? (mod as Turn0Core) : null))
			.catch(() => null);
	}
	return corePromise;
}

function firstUserText(messages: readonly Message[]): string {
	for (const msg of messages) {
		if (msg.role !== "user") continue;
		const content = (msg as UserMessage).content;
		if (typeof content === "string") return content.trim();
		if (Array.isArray(content)) {
			const text = content
				.filter((part): part is { type: "text"; text: string } => part.type === "text")
				.map((part) => part.text)
				.join("\n")
				.trim();
			if (text) return text;
		}
	}
	return "";
}

function withRecallSection(messages: readonly Message[], injection: string, now: number): readonly Message[] {
	const block = `<my_reflex_recall>\n${injection}\n</my_reflex_recall>`;
	const first = messages[0];
	if (first && first.role === "system") {
		return [
			{
				...first,
				sections: { ...(first.sections ?? {}), my_reflex_recall: block },
			},
			...messages.slice(1),
		];
	}
	return [
		{
			role: "system",
			content: "",
			sections: { my_reflex_recall: block },
			timestamp: now,
		},
		...messages,
	];
}

export default defineFacet((host) => {
	contribute(host, myReflexPlugin.id("agent"), (part) => {
		const harness = part.registry(SessionHarness);
		const settings = part.registry(SessionSettings);
		const recalledByConv = new Map<string, string>();
		const isMain = (conversation: ConversationId) =>
			settings.value?.known === true && settings.value.main === conversationKey(conversation);

		part.contribute(HarnessPlugins, [
			defineExtension({
				name: myReflexPlugin.id("agent"),
				hooks: [
					hook(GenerationTask, {
						beforeRequest: async (request, api, context) => {
							if (!isMain(api.conversationId)) return undefined;
							const key = String(conversationKey(api.conversationId));
							let injection = recalledByConv.get(key);
							if (injection === undefined) {
								const prompt = firstUserText(request.messages);
								if (!prompt) return undefined;
								const core = await loadCore();
								if (!core) {
									recalledByConv.set(key, "");
									return undefined;
								}
								const location = await harness.value?.location(conversationKey(api.conversationId), context);
								const cwd = String(location?.folder ?? "");
								const res = core.runTurn0({
									harness: "pi-roam",
									conversationId: key,
									prompt,
									cwd,
								});
								injection = res?.injected && res.systemMessage ? res.systemMessage : "";
								recalledByConv.set(key, injection);
							}
							if (!injection) return undefined;
							return { messages: withRecallSection(request.messages, injection, api.now()) };
						},
					}),
				],
			}),
		]);
	});
});
