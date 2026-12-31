// What was asked of the launcher: the sheet open, and the agents on their way to a session, which its area opens (only
// something in it can show a tab there), also in a session just made whose area isn't up yet.

import type { SessionId, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { useSyncExternalStore } from "react";
import type { Agent } from "./agents.ts";
import type { RexTerminal } from "./contract.ts";

/** The sheet: which agent to start, and where; or why one wasn't started. */
export type Sheet =
	| { readonly kind: "session"; readonly session: SessionId }
	| { readonly kind: "project"; readonly project: WorkspaceId; readonly name: string }
	| { readonly kind: "failed"; readonly why: string };

/** What a session's chat is to open: an agent to start, by its command line, or the tab of one running (`here`: where the
 * person is, not joined to the chat's row). */
export type Launch =
	| { readonly kind: "start"; readonly agent: Agent; readonly command: string }
	| { readonly kind: "show"; readonly terminal: RexTerminal; readonly here?: boolean };

let sheet: Sheet | undefined;
let launches: ReadonlyMap<SessionId, Launch> = new Map();
const readers = new Set<() => void>();
const tell = () => {
	for (const read of readers) read();
};
const follow = (read: () => void) => {
	readers.add(read);
	return () => readers.delete(read);
};

export function showSheet(next: Sheet | undefined): void {
	sheet = next;
	tell();
}

export function useSheetAsked(): Sheet | undefined {
	return useSyncExternalStore(follow, () => sheet);
}

/** Has `launch` done in `session` once its chat shows. */
export function launchIn(session: SessionId, launch: Launch): void {
	launches = new Map(launches).set(session, launch);
	tell();
}

export function useLaunch(session: SessionId | undefined): Launch | undefined {
	return useSyncExternalStore(follow, () => (session === undefined ? undefined : launches.get(session)));
}

/** Takes the launch of `session`: one chat of several alone gets it. */
export function takeLaunch(session: SessionId): Launch | undefined {
	const launch = launches.get(session);
	if (launch === undefined) return undefined;
	const next = new Map(launches);
	next.delete(session);
	launches = next;
	tell();
	return launch;
}

/** The sessions whose area is up, the one that came up last last. */
const areas = new Map<SessionId, number>();

/** Notes the area of `session`; answers its end. */
export function areaUp(session: SessionId): () => void {
	const count = (areas.get(session) ?? 0) + 1;
	areas.delete(session);
	areas.set(session, count);
	tell();
	return () => {
		const left = (areas.get(session) ?? 1) - 1;
		if (left > 0) {
			areas.set(session, left);
			return;
		}
		areas.delete(session);
		tell();
	};
}

/** The session in view: the one whose area came up last; none while no session shows. */
export function useSessionInView(): SessionId | undefined {
	return useSyncExternalStore(follow, () => [...areas.keys()].at(-1));
}

/** Whether `session` is in sight: what is asked of it is done without opening it. */
export function showsSession(session: SessionId): boolean {
	return areas.has(session);
}
