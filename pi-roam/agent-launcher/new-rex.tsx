// A Rex terminal tab opened from the chat's "+" menu, before it has a terminal: the agents installed and a plain shell
// to start in the session's folder, and the session's agents still running, to show again. What is picked becomes the
// tab's terminal.

import { reportError, type SessionId } from "@earendil-works/pi-roam/v1";
import { ErrorLine, useAction, useHeld, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useConversationLocation } from "@earendil-works/pi-roam/v1/web/sessions";
import { type Agent, freeName } from "./agents.ts";
import { type RexTerminal, RexTerminals, RunningAgents } from "./contract.ts";
import styles from "./launcher.module.css";
import { messages } from "./messages.ts";
import { Agents } from "./sheet.tsx";

export function NewRexTerminal({
	session,
	onOpened,
}: {
	readonly session: SessionId;
	readonly onOpened: (terminal: RexTerminal) => void;
}) {
	const { t } = useMessages(messages);
	const hold = useHeld(RexTerminals, {}, ["terminals"]);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const watch = useHeld(RunningAgents, {}, ["agents"]);
	const where = useConversationLocation(session, undefined);
	const action = useAction(held);
	const running = watch.kind === "ready" ? watch.held.data.agents.filter((agent) => agent.session === session) : [];
	const folder = where.kind === "ready" ? (where.chosen?.folder ?? null) : undefined;
	const pick = (agent: Agent, command: string) => {
		if (held === undefined || folder === undefined || action.pending) return;
		void action.run(async (ctx) => {
			if (folder === null) throw new Error(t("noFolder"));
			const name = freeName(
				agent.title,
				held.data.terminals.map((row) => row.name),
			);
			const { terminal } = await held.plain.open({ session, name, folder, command }, ctx);
			onOpened(terminal);
		});
	};
	return (
		<div className={styles.pick} data-rex-new="">
			<h2 className={styles.pickTitle}>{t("newRex")}</h2>
			{where.kind === "failed" ? <ErrorLine text={where.error} /> : null}
			{folder === null ? <ErrorLine text={t("noFolder")} /> : null}
			<Agents busy={held === undefined || folder == null || action.pending} note={t("inRex")} onPick={pick} />
			<ErrorLine text={action.error} />
			{running.length === 0 ? null : (
				<>
					<h3 className={styles.heading}>{t("running")}</h3>
					<ul className={styles.agents}>
						{running.map(({ terminal, name }) => (
							<li className={styles.agent} key={terminal}>
								<button
									className={styles.start}
									data-agent-running={name}
									onClick={() => onOpened(terminal)}
									type="button"
								>
									{name}
								</button>
							</li>
						))}
					</ul>
				</>
			)}
		</div>
	);
}
