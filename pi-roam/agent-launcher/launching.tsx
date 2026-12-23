// What opens the agents asked for in a session, while its area is up: a terminal named after the agent, in the session's
// folder, shown in a tab beside the chat's, the agent's command typed into it; or the tab of one running.

import { reportError, type SessionId } from "@earendil-works/pi-roam/v1";
import type { TerminalId } from "@earendil-works/pi-roam/v1/terminals";
import { useAction, useHeld, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useConversationLocation } from "@earendil-works/pi-roam/v1/web/sessions";
import type { SideCommandsProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useEffectEvent } from "react";
import { joinChat } from "./agent-tab.tsx";
import { freeName } from "./agents.ts";
import { areaUp, type Launch, showSheet, takeLaunch, useLaunch } from "./asked.ts";
import { RunningAgents } from "./contract.ts";
import { messages } from "./messages.ts";
import { Terminals } from "./terminals.ts";
import { typeInto } from "./typing.ts";

/** The size until the terminal's view gives its own. */
const SIZE = { cols: 100, rows: 28 };
const NO_READ = [] as const;

/** Mounted with each session's area, whichever of its tabs shows (`sidePart`'s `commands`). */
export function AreaLaunches({ session, open }: SideCommandsProps<TerminalId | undefined>) {
	const launch = useLaunch(session);
	useEffect(() => areaUp(session), [session]);
	return launch === undefined ? null : <Launching asked={launch} open={open} session={session} />;
}

/** Holds the session's terminals while an agent is on its way, and opens it. */
function Launching({
	session,
	asked,
	open,
}: {
	readonly session: SessionId;
	readonly asked: Launch;
	readonly open: (terminal: TerminalId) => void;
}) {
	const { t } = useMessages(messages);
	const show = (terminal: TerminalId) => {
		joinChat(terminal);
		open(terminal);
	};
	const hold = useHeld(Terminals, { session }, ["terminals"]);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const watch = useHeld(RunningAgents, {}, NO_READ);
	const where = useConversationLocation(session, undefined);
	const { overlap } = useAction(held);
	const fail = (why: string) => {
		takeLaunch(session);
		showSheet({ kind: "failed", why });
	};
	const start = useEffectEvent(async () => {
		if (asked.kind === "show") {
			if (takeLaunch(session) !== undefined) show(asked.terminal);
			return;
		}
		if (hold.kind === "failed" || hold.kind === "unavailable") return fail(t("noTerminals"));
		if (where.kind === "failed") return fail(where.error);
		if (held === undefined || where.kind !== "ready") return;
		const at = where.chosen;
		if (at === null) return fail(t("noFolder"));
		// Taken before the call: this part goes with it, the work below goes on.
		const launch: Launch | undefined = takeLaunch(session);
		if (launch?.kind !== "start") return;
		const { agent, command } = launch;
		const name = freeName(
			agent.title,
			held.data.terminals.rows.map((row) => row.name),
		);
		const scheme = matchesDark() ? "dark" : "light";
		const opened = await overlap(async (ctx) => {
			const { terminal } = await held.plain.open(
				{ at: { machine: at.machine, folder: at.folder }, name, size: SIZE, scheme },
				ctx,
			);
			// Followed for the sidebar, but for a shell alone; it runs as well without.
			if (watch.kind === "ready" && command !== "")
				await watch.held.plain
					.launched({ session, terminal }, ctx)
					.catch((error: unknown) => reportError("agent launcher: an agent is not followed", error));
			return { terminal, url: (await held.plain.attach({ terminal }, ctx)).url };
		});
		if (opened.kind !== "done") return showSheet({ kind: "failed", why: opened.error });
		show(opened.value.terminal);
		if (command === "") return;
		await typeInto(opened.value.url, command).catch(() => showSheet({ kind: "failed", why: t("notTyped", command) }));
	});
	const ready = `${hold.kind} ${where.kind}`;
	// biome-ignore lint/correctness/useExhaustiveDependencies: tried again as what it waits for comes in.
	useEffect(() => {
		void start();
	}, [ready]);
	return null;
}

/** Whether the page is dark, as the chrome says it, else the device. */
function matchesDark(): boolean {
	const said = document.documentElement.dataset.colorScheme;
	return said === undefined ? matchMedia("(prefers-color-scheme: dark)").matches : said === "dark";
}
