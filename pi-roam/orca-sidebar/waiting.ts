// The workspaces with a request waiting for the reader, from the Inbox: read again at each change of its revision.

import { RequestInbox, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { useAction, useHeld } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useState } from "react";

/** The most requests one read answers: more than anyone has waiting at once. */
const LIMIT = 50;
const NONE: readonly WorkspaceId[] = [];

/** The workspaces waiting for the reader, the newest request's first, each once. */
export function useWaiting(): readonly WorkspaceId[] {
	const hold = useHeld(RequestInbox, {}, ["revision"]);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const revision = held?.data.revision;
	const { overlap } = useAction(held);
	const [waiting, setWaiting] = useState(NONE);
	// biome-ignore lint/correctness/useExhaustiveDependencies: the revision says the requests changed.
	useEffect(() => {
		if (held === undefined) return;
		let active = true;
		queueMicrotask(() => {
			if (!active) return;
			void overlap((ctx) => held.plain.actionablePage({ limit: LIMIT }, ctx)).then((reply) => {
				// A read that failed keeps the last answer: the next revision reads again.
				if (active && reply.kind === "done") setWaiting([...new Set(reply.value.rows.map((row) => row.workspace))]);
			});
		});
		return () => {
			active = false;
		};
	}, [held, revision, overlap]);
	return held === undefined ? NONE : waiting;
}
