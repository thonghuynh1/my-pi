// An agent's tab: Pi's own terminal view at one terminal, a tab per terminal, where the Terminals pane under the chat
// holds them all in one. The view is the Terminals pane's registered part, drawn here at the tab's terminal, its list of
// the others hidden (launcher.module.css): the tabs are the list.

import { checkValue, type SessionId } from "@earendil-works/pi-roam/v1";
import { TerminalId } from "@earendil-works/pi-roam/v1/terminals";
import { plugin, type RouteShape, useAction, useHeld, useMessages, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { useSessionTabs } from "@earendil-works/pi-roam/v1/web/coding";
import { commandsAt } from "@earendil-works/pi-roam/v1/web/kit";
import { usePaneShown } from "@earendil-works/pi-roam/v1/web/layout";
import { TerminalsPane } from "@earendil-works/pi-roam/v1/web/terminals";
import {
	SessionParts,
	type SidePartProps,
	type SideTabNameProps,
	useSessionSide,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { RunningAgents } from "./contract.ts";
import styles from "./launcher.module.css";
import { messages } from "./messages.ts";
import { Terminals } from "./terminals.ts";

export const AgentTab = plugin("tp.agent-launcher").sidePart<TerminalId | undefined>("agent");

/** A tab's piece of the address: its terminal. */
export const agentRoute: RouteShape<TerminalId | undefined> = {
	parse: ([terminal, ...rest]) => {
		if (terminal === undefined) return { value: undefined, inner: [] };
		if (rest.length > 0 || checkValue(TerminalId, terminal) !== undefined) return undefined;
		// Checked just above.
		return { value: terminal as TerminalId, inner: [] };
	},
	format: (terminal) => (terminal === undefined ? [] : [terminal]),
};

/** What an agent's tabs' ids start with, as the coding app makes them. */
const TABS = `side:${AgentTab.part}`;

/** The terminal whose tab goes in with the chat's as it opens, where it is the only agent's tab. */
let joining: TerminalId | undefined;

/** Has `terminal`'s tab, the first of its session's, join the chat's row; the next ones open where the others are. */
export function joinChat(terminal: TerminalId): void {
	joining = terminal;
}

/** The layout's own command, "Move pane left": a new tab stands right of the chat, in a group of its own. */
const MOVE_LEFT = "pi.layout.move-left";
const JOIN_MS = 4000;
/** How long a terminal is missing from the list before its tab closes. */
const GONE_MS = 1000;

export function AgentTabView({ session, conversation, route }: SidePartProps<TerminalId | undefined>) {
	const { t } = useMessages(messages);
	const terminal = route.value;
	const parts = useRegistry(SessionParts);
	const pane = useMemo(() => parts?.find((part) => part.slot === "side" && part.part === TerminalsPane.part), [parts]);
	const root = useRef<HTMLDivElement>(null);
	const tabs = useSessionTabs();
	const side = useSessionSide();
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
	const onPiece = useCallback(
		(piece: readonly string[]) => {
			const next = agentRoute.parse(piece)?.value;
			// None: its terminal was removed, and the tab goes with it. Another: that one's tab.
			if (next === undefined) closeOwn();
			else side?.open(AgentTab, next);
		},
		[closeOwn, side],
	);
	// A terminal ended from the sheet, or removed from the Terminals pane, takes its tab with it.
	const hold = useHeld(Terminals, { session }, ["terminals"]);
	const gone = hold.kind === "ready" && !hold.held.data.terminals.rows.some((row) => row.terminal === terminal);
	useEffect(() => {
		if (!gone) return;
		// A terminal just opened may be told a moment after its tab shows.
		const timer = setTimeout(closeOwn, GONE_MS);
		return () => clearTimeout(timer);
	}, [gone, closeOwn]);
	const piece = useMemo(() => agentRoute.format(terminal), [terminal]);
	if (terminal === undefined || pane?.slot !== "side") return <p className={styles.note}>{t("noTerminals")}</p>;
	const View = pane.component;
	return (
		<div className={styles.tab} data-agent-tab={terminal} ref={root}>
			<View conversation={conversation} onPiece={onPiece} piece={piece} session={session} />
		</div>
	);
}

/** Tells the server the person sees the agent, once it is done and its tab is in front. */
function useSeen(terminal: TerminalId | undefined): void {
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
export function AgentTabName({ session, value, onName }: SideTabNameProps<TerminalId | undefined>) {
	const name = useTerminalName(session, value);
	useEffect(() => onName(name), [name, onName]);
	return null;
}

function useTerminalName(session: SessionId, terminal: TerminalId | undefined): string | undefined {
	const hold = useHeld(Terminals, { session }, ["terminals"]);
	if (hold.kind !== "ready") return undefined;
	return hold.held.data.terminals.rows.find((row) => row.terminal === terminal)?.name || undefined;
}
