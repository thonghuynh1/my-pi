// The sheet that asks which agent to start, for a session or for a project (which gets a new session named after the
// agent, so it stands under the project in the sidebar); and says why one wasn't started.

import { Button } from "@earendil-works/elanor-react";
import { type SessionId, sessionOf } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import type { TerminalId } from "@earendil-works/pi-roam/v1/terminals";
import {
	ConfirmSheet,
	ErrorLine,
	SheetFrame,
	useAction,
	useHeld,
	useLinks,
	useMessages,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect, useState } from "react";
import { AGENTS, type Agent, isLaunched, SHELL } from "./agents.ts";
import { launchIn, type Sheet, showSheet, useSheetAsked } from "./asked.ts";
import { Installed } from "./contract.ts";
import styles from "./launcher.module.css";
import { messages } from "./messages.ts";
import { Terminals } from "./terminals.ts";

const close = () => showSheet(undefined);
const INFO = ["info"] as const;
const NO_READ = [] as const;

/** The page's one sheet, mounted for its life. */
export function SheetHold() {
	const { t } = useMessages(messages);
	const sheet = useSheetAsked();
	if (sheet === undefined) return null;
	return (
		<SheetFrame onClose={close} title={t(sheet.kind === "failed" ? "notStarted" : "title")}>
			<div className={styles.sheet} data-agent-sheet={sheet.kind}>
				{sheet.kind === "failed" ? (
					<ErrorLine text={sheet.why} />
				) : sheet.kind === "session" ? (
					<InSession session={sheet.session} />
				) : (
					<InProject name={sheet.name} project={sheet.project} />
				)}
			</div>
		</SheetFrame>
	);
}

function InSession({ session }: Omit<Extract<Sheet, { readonly kind: "session" }>, "kind">) {
	const { t } = useMessages(messages);
	const pick = (agent: Agent, command: string) => {
		close();
		launchIn(session, { kind: "start", agent, command });
	};
	return (
		<>
			<Running session={session} />
			<Agents note={t("inSession")} onPick={pick} />
		</>
	);
}

/** The agents still running in the session: closing a tab leaves its agent at work. */
function Running({ session }: { readonly session: SessionId }) {
	const { t } = useMessages(messages);
	const hold = useHeld(Terminals, { session }, ["terminals"]);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const [ending, setEnding] = useState<{ readonly terminal: TerminalId; readonly name: string }>();
	const rows = (held?.data.terminals.rows ?? []).filter((row) => row.run.kind === "running" && isLaunched(row.name));
	if (rows.length === 0) return null;
	return (
		<>
			<h3 className={styles.heading}>{t("running")}</h3>
			<ul className={styles.agents}>
				{rows.map(({ terminal, name }) => (
					<li className={styles.agent} key={terminal}>
						<button
							className={styles.start}
							data-agent-running={name}
							onClick={() => {
								close();
								launchIn(session, { kind: "show", terminal });
							}}
							type="button"
						>
							{name}
						</button>
						<Button
							aria-label={t("endOf", name)}
							density="compact"
							hierarchy="tertiary"
							onClick={() => setEnding({ terminal, name })}
						>
							{t("end")}
						</Button>
					</li>
				))}
			</ul>
			<h3 className={styles.heading}>{t("new")}</h3>
			{ending === undefined ? null : (
				<ConfirmSheet
					act={t("end")}
					onClose={() => setEnding(undefined)}
					onConfirm={async (ctx) => {
						await held?.plain.close({ terminal: ending.terminal, force: true }, ctx);
					}}
					text={t("endText")}
					title={t("endTitle", ending.name)}
				/>
			)}
		</>
	);
}

function InProject({ project, name }: Omit<Extract<Sheet, { readonly kind: "project" }>, "kind">) {
	const { t } = useMessages(messages);
	const links = useLinks();
	const hold = useWorkspace(project, INFO);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const make = held?.can.make;
	const action = useAction(held);
	if (held !== undefined && make === undefined) return <ErrorLine text={t("cantMake")} />;
	const pick = (agent: Agent, command: string) => {
		if (make === undefined || action.pending) return;
		void action.run(async (ctx) => {
			const made = await make.makeWorkspace({ kind: SessionWorkspace.name, name: agent.title, input: {} }, ctx);
			const session = sessionOf(made.workspace);
			launchIn(session, { kind: "start", agent, command });
			close();
			links.open({ kind: "workspace", workspace: made.workspace });
		});
	};
	return (
		<>
			<Agents busy={make === undefined || action.pending} note={t("inProject", name)} onPick={pick} />
			<ErrorLine text={action.error} />
		</>
	);
}

/** The agents installed, each with its last conversation where it can go on with one. */
function Agents({
	note,
	busy = false,
	onPick,
}: {
	readonly note: string;
	readonly busy?: boolean;
	readonly onPick: (agent: Agent, command: string) => void;
}) {
	const { t } = useMessages(messages);
	const hold = useHeld(Installed, {}, NO_READ);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const { overlap, error } = useAction(held);
	const [ids, setIds] = useState<readonly string[]>();
	useEffect(() => {
		if (held === undefined) return;
		let active = true;
		queueMicrotask(() => {
			if (!active) return;
			void overlap((ctx) => held.plain.find({}, ctx)).then((found) => {
				if (active && found.kind === "done") setIds(found.value.agents);
			});
		});
		return () => {
			active = false;
		};
	}, [held, overlap]);
	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
	if (error !== undefined) return <ErrorLine text={error} />;
	if (ids === undefined) return <p className={styles.note}>{t("loading")}</p>;
	const agents = [...AGENTS.filter((agent) => ids.includes(agent.id)), SHELL];
	return (
		<>
			<p className={styles.note}>{note}</p>
			{agents.length === 1 ? <p className={styles.note}>{t("none")}</p> : null}
			<ul className={styles.agents}>
				{agents.map((agent) => (
					<li className={styles.agent} key={agent.id}>
						<button
							className={styles.start}
							data-agent={agent.id}
							disabled={busy}
							onClick={() => onPick(agent, agent.program)}
							type="button"
						>
							<span>{agent.title}</span>
							{agent.program === "" ? null : <code>{agent.program}</code>}
						</button>
						{agent.resume === undefined ? null : (
							<Button
								aria-label={t("resumeOf", agent.title)}
								data-agent-resume={agent.id}
								density="compact"
								disabled={busy}
								hierarchy="tertiary"
								onClick={() => agent.resume !== undefined && onPick(agent, agent.resume)}
								title={agent.resume}
							>
								{t("resume")}
							</Button>
						)}
					</li>
				))}
			</ul>
		</>
	);
}
