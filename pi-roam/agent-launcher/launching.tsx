// What opens the agents asked for in a session, while its area is up: a Rex terminal named after the agent, in the
// session's folder, shown in a tab beside the chat's, the agent's command typed into it by the server; or the tab of one
// running.

import { reportError, type SessionId } from "@earendil-works/pi-roam/v1";
import { useAction, useHeld, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useConversationLocation } from "@earendil-works/pi-roam/v1/web/sessions";
import type { SideCommandsProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useEffectEvent } from "react";
import { joinChat } from "./agent-tab.tsx";
import { freeName } from "./agents.ts";
import { areaUp, type Launch, showSheet, takeLaunch, useLaunch } from "./asked.ts";
import { type RexTerminal, RexTerminals, RunningAgents } from "./contract.ts";
import { messages } from "./messages.ts";

const NO_READ = [] as const;

/** Mounted with each session's area, whichever of its tabs shows (`sidePart`'s `commands`). */
export function AreaLaunches({ session, open }: SideCommandsProps<RexTerminal | undefined>) {
	const launch = useLaunch(session);
	useEffect(() => areaUp(session), [session]);
	return launch === undefined ? null : <Launching asked={launch} open={open} session={session} />;
}

/** Holds Rex's terminals while an agent is on its way, and opens it. */
function Launching({
	session,
	asked,
	open,
}: {
	readonly session: SessionId;
	readonly asked: Launch;
	readonly open: (terminal: RexTerminal) => void;
}) {
	const { t } = useMessages(messages);
	const show = (terminal: RexTerminal) => {
		if (asked.kind !== "show" || asked.here !== true) joinChat(terminal);
		open(terminal);
	};
	const hold = useHeld(RexTerminals, {}, ["terminals"]);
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
			held.data.terminals.map((row) => row.name),
		);
		const opened = await overlap(async (ctx) => {
			const { terminal } = await held.plain.open({ session, name, folder: at.folder ?? "", command }, ctx);
			return terminal;
		});
		if (opened.kind !== "done") return showSheet({ kind: "failed", why: opened.error });
		show(opened.value);
	});
	const ready = `${hold.kind} ${where.kind}`;
	// biome-ignore lint/correctness/useExhaustiveDependencies: tried again as what it waits for comes in.
	useEffect(() => {
		void start();
	}, [ready]);
	return null;
}
