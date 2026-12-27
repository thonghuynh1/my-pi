// An agent's tab: its Rex terminal, a tab per terminal, drawn by the launcher's own view of Rex (`rex-view.tsx`).

import { checkValue, type SessionId } from "@earendil-works/pi-roam/v1";
import { plugin, type RouteShape, useAction, useHeld } from "@earendil-works/pi-roam/v1/web";
import { useSessionTabs } from "@earendil-works/pi-roam/v1/web/coding";
import { FileLinks } from "@earendil-works/pi-roam/v1/web/files";
import { commandsAt } from "@earendil-works/pi-roam/v1/web/kit";
import { usePaneShown } from "@earendil-works/pi-roam/v1/web/layout";
import type { SidePartProps, SideTabNameProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useCallback, useEffect, useRef } from "react";
import { launchIn } from "./asked.ts";
import { RexTerminal, RexTerminals, RunningAgents } from "./contract.ts";
import styles from "./launcher.module.css";
import { NewRexTerminal } from "./new-rex.tsx";
import { RexTerminalView } from "./rex-view.tsx";

export const AgentTab = plugin("tp.agent-launcher").sidePart<RexTerminal | undefined>("agent");

/** A tab's piece of the address: its terminal. */
export const agentRoute: RouteShape<RexTerminal | undefined> = {
	parse: ([terminal, ...rest]) => {
		if (terminal === undefined) return { value: undefined, inner: [] };
		if (rest.length > 0 || checkValue(RexTerminal, terminal) !== undefined) return undefined;
		// Checked just above.
		return { value: terminal as RexTerminal, inner: [] };
	},
	format: (terminal) => (terminal === undefined ? [] : [terminal]),
};

/** What an agent's tabs' ids start with, as the coding app makes them. */
const TABS = `side:${AgentTab.part}`;

/** The terminal whose tab goes in with the chat's as it opens, where it is the only agent's tab. */
let joining: RexTerminal | undefined;

/** Has `terminal`'s tab, the first of its session's, join the chat's row; the next ones open where the others are. */
export function joinChat(terminal: RexTerminal): void {
	joining = terminal;
}

/** The layout's own command, "Move pane left": a new tab stands right of the chat, in a group of its own. */
const MOVE_LEFT = "pi.layout.move-left";
const JOIN_MS = 4000;
/** How long a terminal is missing from the list before its tab closes. */
const GONE_MS = 1000;

export function AgentTabView({ session, route }: SidePartProps<RexTerminal | undefined>) {
	const terminal = route.value;
	const root = useRef<HTMLDivElement>(null);
	const tabs = useSessionTabs();
	const shown = useRef<string>(undefined);
	const only = useRef(false);
	useEffect(() => {
		shown.current = tabs?.shown;
		only.current = tabs?.views.filter(({ pane }) => pane.startsWith(TABS)).length === 1;
	}, [tabs]);
	useSeen(terminal);
	useEffect(() => {
		if (terminal === undefined || joining !== terminal) return;
		const from = Date.now();
		const timer = setInterval(() => {
			if (Date.now() - from > JOIN_MS) return clearInterval(timer);
			// The command acts on the tab in use; a sheet still closing keeps the commands under it away.
			if (shown.current?.startsWith(TABS) !== true) return;
			if (!only.current) {
				joining = undefined;
				return clearInterval(timer);
			}
			const move = commandsAt(root.current).find(({ command }) => command === MOVE_LEFT);
			if (move === undefined) return;
			clearInterval(timer);
			joining = undefined;
			move.handler.run(undefined);
		}, 50);
		return () => clearInterval(timer);
	}, [terminal]);
	const close = tabs?.close;
	/** Closes this very tab, named as the coding app names its view. */
	const closeOwn = useCallback(() => {
		const pane = root.current?.closest<HTMLElement>("[data-coding-view]")?.dataset.codingView;
		if (pane !== undefined) close?.([pane as Parameters<typeof close>[0][number]]);
	}, [close]);
	// A terminal ended from the sheet, or closed in Rex, takes its tab with it.
	const hold = useHeld(RexTerminals, {}, ["terminals"]);
	const gone =
		terminal !== undefined &&
		hold.kind === "ready" &&
		!hold.held.data.terminals.some((row) => row.terminal === terminal);
	useEffect(() => {
		if (!gone) return;
		// A terminal just opened may be told a moment after its tab shows.
		const timer = setTimeout(closeOwn, GONE_MS);
		return () => clearTimeout(timer);
	}, [gone, closeOwn]);
	if (terminal === undefined)
		return (
			<div className={styles.tab} data-agent-tab="" ref={root}>
				<NewRexTerminal
					onOpened={(picked) => {
						// A tab of its own at the terminal, where this one is; this one, asking, goes.
						launchIn(session, { kind: "show", terminal: picked, here: true });
						setTimeout(closeOwn, 0);
					}}
					session={session}
				/>
			</div>
		);
	return (
		<div className={styles.tab} data-agent-tab={terminal} ref={root}>
			<FileLinks session={session}>
				<RexTerminalView terminal={terminal} />
			</FileLinks>
		</div>
	);
}

/** Tells the server the person sees the agent, once it is done and its tab is in front. */
function useSeen(terminal: RexTerminal | undefined): void {
	const front = usePaneShown();
	const hold = useHeld(RunningAgents, {}, ["agents"]);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const done = held?.data.agents.some((agent) => agent.terminal === terminal && agent.state === "done") === true;
	const { overlap } = useAction(held);
	useEffect(() => {
		if (!front || !done || held === undefined || terminal === undefined) return;
		const look = () => {
			if (document.visibilityState === "visible" && document.hasFocus())
				void overlap((ctx) => held.plain.seen({ terminal }, ctx));
		};
		look();
		addEventListener("focus", look);
		return () => removeEventListener("focus", look);
	}, [front, done, held, terminal, overlap]);
}

/** The tab's name: its terminal's. */
export function AgentTabName({ session, value, onName }: SideTabNameProps<RexTerminal | undefined>) {
	const name = useTerminalName(session, value);
	useEffect(() => onName(name), [name, onName]);
	return null;
}

function useTerminalName(_session: SessionId, terminal: RexTerminal | undefined): string | undefined {
	const agents = useHeld(RunningAgents, {}, ["agents"]);
	const hold = useHeld(RexTerminals, {}, ["terminals"]);
	const agent =
		agents.kind === "ready" ? agents.held.data.agents.find((each) => each.terminal === terminal) : undefined;
	if (agent !== undefined) return agent.name;
	if (hold.kind !== "ready") return undefined;
	return hold.held.data.terminals.find((row) => row.terminal === terminal)?.name || undefined;
}
