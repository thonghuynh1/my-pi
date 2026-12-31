// The agents in the sidebar: each under its session's row, with what it is doing. The coding app's rows take nothing
// below them from a plugin, so each session's agents are drawn into the row's own item, found by its session. Those
// whose row isn't there (its project folded, on another page) that have something to say stand in a section at the top.

import type { SessionId } from "@earendil-works/pi-roam/v1";
import {
	ConfirmSheet,
	ContextMenu,
	createPortal,
	DeleteIcon,
	TerminalIcon,
	useAction,
	useHeld,
	useLinks,
	useMessages,
	useTargetNames,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { launchIn, showsSession, useSessionInView } from "./asked.ts";
import { RexTerminals, type RunningAgent, RunningAgents } from "./contract.ts";
import { hiddenAgents } from "./core/placement.ts";
import styles from "./launcher.module.css";
import { messages } from "./messages.ts";

const NONE: readonly RunningAgent[] = [];
const NO_READ = [] as const;

/** The agents running, for an owner; none for anyone else. */
export function useRunningAgents(): readonly RunningAgent[] {
	const hold = useHeld(RunningAgents, {}, ["agents"]);
	return hold.kind === "ready" ? hold.held.data.agents : NONE;
}

type Place = { readonly item: Element; readonly host: HTMLElement; readonly session: SessionId };

const hosts = new WeakMap<Element, HTMLElement>();

/** The sidebar's items of `sessions`, each with the element its agents go into. */
function placesOf(sessions: readonly SessionId[]): readonly Place[] {
	return sessions.flatMap((session) => {
		const id = CSS.escape(session);
		const items = document.querySelectorAll(
			`[data-coding-rail] :is([data-coding-item="${id}"], [data-coding-pinned-item="${id}"])`,
		);
		return [...items].map((item) => {
			let host = hosts.get(item);
			if (host === undefined) {
				host = document.createElement("div");
				hosts.set(item, host);
			}
			if (host.parentElement !== item) item.append(host);
			return { item, host, session };
		});
	});
}

/** The sessions whose agents stand under their row now: the section leaves them out. */
let placed: ReadonlySet<SessionId> = new Set();
const readers = new Set<() => void>();
const follow = (read: () => void) => {
	readers.add(read);
	return () => readers.delete(read);
};

/** Draws the agents under their sessions' rows; mounted for the page's life. */
export function RailAgentsHold() {
	const agents = useRunningAgents();
	const key = [...new Set(agents.map((agent) => agent.session))].join(" ");
	const [places, setPlaces] = useState<readonly Place[]>([]);
	useEffect(() => {
		const sessions = key === "" ? [] : (key.split(" ") as SessionId[]);
		let asked = 0;
		const look = () => {
			asked = 0;
			const now = placesOf(sessions);
			setPlaces((before) => {
				const same = now.length === before.length && now.every((each, at) => each.host === before[at]?.host);
				return same ? before : now;
			});
			const next = new Set(now.map((each) => each.session));
			if (next.size === placed.size && [...next].every((each) => placed.has(each))) return;
			placed = next;
			for (const read of readers) read();
		};
		look();
		if (sessions.length === 0) return;
		// The rows come and go with folds and pages of the list: looked for once a frame at most.
		const observer = new MutationObserver(() => {
			if (asked === 0) asked = requestAnimationFrame(look);
		});
		observer.observe(document.body, { subtree: true, childList: true });
		return () => {
			observer.disconnect();
			cancelAnimationFrame(asked);
		};
	}, [key]);
	return places.map(({ host, session }, at) =>
		createPortal(
			<ul className={styles.rows} data-agent-rows={session}>
				{agents
					.filter((agent) => agent.session === session)
					.map((agent) => (
						<AgentRow agent={agent} key={agent.terminal} />
					))}
			</ul>,
			host,
			`${session}:${at}`,
		),
	);
}

/**
 * The sidebar's section: agents at work, asking or done whose session's row isn't in sight, and every agent whose session
 * is gone (unlinked: no row will come for it), which offers to move it to the session in view.
 */
export function HiddenAgents() {
	const { t } = useMessages(messages);
	const shown = useSyncExternalStore(follow, () => placed);
	const agents = hiddenAgents(useRunningAgents(), shown);
	const key = [...new Set(agents.map((agent) => agent.session))].join(" ");
	const sessions = useMemo(() => (key === "" ? [] : (key.split(" ") as SessionId[])), [key]);
	const names = useTargetNames({ workspaces: sessions }).workspaces;
	if (agents.length === 0) return null;
	return (
		<section aria-label={t("elsewhere")} data-agents-hidden="">
			<h2 className={styles.sectionTitle}>{t("elsewhere")}</h2>
			<ul className={styles.rows}>
				{agents.map((agent) => (
					<AgentRow
						agent={agent}
						key={agent.terminal}
						place={agent.linked ? names.get(agent.session)?.name : t("unlinked")}
					/>
				))}
			</ul>
		</section>
	);
}

/** An agent (or a shell): a press shows its tab; a right click (Shift+F10, the menu key) offers Show and End. */
function AgentRow({ agent, place }: { readonly agent: RunningAgent; readonly place?: string | undefined }) {
	const { t } = useMessages(messages);
	const links = useLinks();
	const rex = useHeld(RexTerminals, {}, NO_READ);
	const running = useHeld(RunningAgents, {}, NO_READ);
	const runningHeld = running.kind === "ready" ? running.held : undefined;
	const { overlap } = useAction(runningHeld);
	const inView = useSessionInView();
	const [ending, setEnding] = useState(false);
	const { session, terminal, name, state, linked } = agent;
	const said = t(STATES[state]);
	/** An unlinked agent's new home: the session in view, where it then shows. */
	const target = linked ? undefined : inView;
	const moveHere = () => {
		if (target === undefined || runningHeld === undefined) return;
		void overlap((ctx) => runningHeld.plain.move({ terminal, session: target }, ctx)).then((reply) => {
			if (reply.kind === "done") launchIn(target, { kind: "show", terminal, here: true });
		});
	};
	const show = () => {
		if (!linked) return moveHere();
		launchIn(session, { kind: "show", terminal });
		if (!showsSession(session)) links.open({ kind: "workspace", workspace: session });
	};
	return (
		<li>
			<ContextMenu.Root>
				<ContextMenu.Trigger
					render={
						<button
							className={styles.row}
							data-agent-linked={linked ? undefined : "false"}
							data-agent-row={name}
							data-agent-state={state}
							disabled={!linked && target === undefined}
							onClick={show}
							title={linked ? undefined : t(target === undefined ? "unlinkedOpen" : "unlinkedMove")}
							type="button"
						/>
					}
				>
					<span className={styles.rowName}>
						{name}
						{place === undefined || place === name ? null : (
							<span className={styles.rowPlace}>{` · ${place}`}</span>
						)}
					</span>
					{agent.shell ? null : state === "needs" || state === "done" ? (
						<span className={styles.said} data-agent-said={state}>
							{said}
						</span>
					) : (
						<span aria-label={said} className={styles.mark} data-agent-mark={state} role="img" title={said} />
					)}
				</ContextMenu.Trigger>
				<ContextMenu.Portal>
					<ContextMenu.Positioner>
						<ContextMenu.Popup data-agent-menu={terminal}>
							{linked ? (
								<ContextMenu.Item data-agent-action="show" icon={<TerminalIcon />} onClick={show}>
									{t("show")}
								</ContextMenu.Item>
							) : (
								<ContextMenu.Item
									data-agent-action="move"
									disabled={target === undefined || runningHeld === undefined}
									icon={<TerminalIcon />}
									onClick={moveHere}
								>
									{t("moveHere")}
								</ContextMenu.Item>
							)}
							<ContextMenu.Item
								closeOnClick
								data-agent-action="end"
								disabled={rex.kind !== "ready"}
								icon={<DeleteIcon />}
								onClick={() => setEnding(true)}
							>
								{t("end")}
							</ContextMenu.Item>
						</ContextMenu.Popup>
					</ContextMenu.Positioner>
				</ContextMenu.Portal>
			</ContextMenu.Root>
			{!ending || rex.kind !== "ready" ? null : (
				<ConfirmSheet
					act={t("end")}
					onClose={() => setEnding(false)}
					onConfirm={async (ctx) => {
						await rex.held.plain.close({ terminal }, ctx);
					}}
					text={t(agent.shell ? "endShellText" : "endText")}
					title={t("endTitle", name)}
				/>
			)}
		</li>
	);
}

const STATES = { working: "working", needs: "needs", done: "done", idle: "idle" } as const;
