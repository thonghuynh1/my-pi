// What an agent in a Rex terminal reads of its session's chat (the bridge's `pi_read_chat`): the main conversation's
// newest messages as plain text, oldest first: the people's, the main agent's final answers, and inputs from plugins
// (the other agents' messages). Tool calls, their results, thinking and system entries are left out.

import { AssistantEntry, type SessionId, withTicks } from "@earendil-works/pi-roam/v1";
import { inputAuthor, saidParts } from "@earendil-works/pi-roam/v1/harness";
import { Things, type ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, ChatEntry, ROOT_MAIN, type SessionSummary } from "@earendil-works/pi-roam/v1/sessions";
import { withoutHint } from "./talk.ts";

/** One message of a session's chat. */
export type ChatLine = { readonly author: string; readonly text: string };

/** How much of one message, and of all, an agent gets: a long answer is cut, not the newest ones dropped. */
const MESSAGE_MAX = 2000;
const ALL_MAX = 24_000;

type Part = { readonly type: string; readonly text?: string };
type Entry = {
	readonly kind: string;
	readonly id: number;
	readonly model?: readonly { role: string; content: string | readonly Part[]; stopReason?: string }[];
};

const textOf = (parts: readonly Part[]) => parts.map((part) => (part.type === "text" ? (part.text ?? "") : "")).join("");

/** The newest `limit` messages of `session`'s main conversation, oldest first; none for a session gone or archived. */
export async function readChat(
	runtime: { readonly value: ServerRuntime },
	session: SessionId,
	limit: number,
	ctx: Parameters<ServerRuntime["host"]["root"]>[1],
): Promise<readonly ChatLine[]> {
	return runtime.value.host.root(async (root) => {
		const [facts] = await (await root.get(Things, {})).factsOf({ rows: [session] }, root);
		if (facts === undefined) return [];
		const conversation = (facts.summary as SessionSummary | null)?.main ?? ROOT_MAIN;
		const feed = withTicks(await root.get(AgentConversation, { session, conversation }), "read");
		if (feed === undefined) throw new Error("agent launcher: the session's conversation can't be read");
		const lines: ChatLine[] = [];
		let maxEntry: number | undefined;
		while (lines.length < limit) {
			// Descending picks the newest; each page comes oldest first.
			const page = await feed.entries({ order: "descending", limit: 100, ...(maxEntry === undefined ? {} : { maxEntry: maxEntry as never }) }, root);
			const entries = page.items as Entry[];
			for (const entry of entries.toReversed()) {
				const line = lineOf(entry);
				if (line !== undefined) lines.push(line);
				if (lines.length === limit) break;
			}
			const oldest = entries[0]?.id;
			if (!page.more || oldest === undefined || oldest <= 1) break;
			maxEntry = oldest - 1;
		}
		return fit(lines.reverse());
	}, ctx);
}

/** `entry` as a chat message, if it is one. */
function lineOf(entry: Entry): ChatLine | undefined {
	if (ChatEntry.is(entry as never)) {
		const { author, said } = (entry as unknown as { data: { author: { name: string }; said: string } }).data;
		return said.trim() === "" ? undefined : { author: author.name, text: said };
	}
	const message = entry.model?.[0];
	const author = inputAuthor(entry as never);
	const input = author?.kind === "person" || author?.kind === "plugin";
	const text =
		input && message?.role === "user" && typeof message.content !== "string"
			? textOf(saidParts(message.content as Parameters<typeof saidParts>[0], entry as never) as readonly Part[])
			: AssistantEntry.is(entry as never) && message?.role === "assistant" && message.stopReason === "stop"
				? textOf(message.content as readonly Part[])
				: "";
	if (text.trim() === "") return undefined;
	const said = author?.kind === "plugin" ? withoutHint(text) : text;
	return { author: input ? (author?.name ?? "someone") : "Pi's main agent", text: said.trim() };
}

/** `lines` cut to fit what one tool answer should carry, the newest kept whole first. */
export function fit(lines: readonly ChatLine[]): readonly ChatLine[] {
	const cut = lines.map((line) => (line.text.length > MESSAGE_MAX ? { ...line, text: `${line.text.slice(0, MESSAGE_MAX)}…` } : line));
	let total = 0;
	let from = cut.length;
	while (from > 0 && total + (cut[from - 1]?.text.length ?? 0) <= ALL_MAX) total += cut[--from]?.text.length ?? 0;
	return cut.slice(from);
}
