// The chats' composers on the page: each reports how to insert into it, and its session's area, while it is there, so a
// press elsewhere reaches those of its session.

import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { MentionPart } from "@earendil-works/pi-roam/v1/mentions";
import {
	type ComposerButtonProps,
	type ComposerSegment,
	type SessionSide,
	useSessionSide,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { createElement, useEffect, useRef, useSyncExternalStore } from "react";

type Reported = {
	/** The session's area, where its tabs open. */
	readonly side: SessionSide | undefined;
	readonly workspace: WorkspaceId;
	readonly insert: (value: readonly ComposerSegment[]) => void;
	readonly shows: () => boolean;
};

const reported = new Set<Reported>();
const readers = new Set<() => void>();
const tell = () => {
	for (const read of readers) read();
};
const follow = (read: () => void) => {
	readers.add(read);
	return () => readers.delete(read);
};

/** The part in each composer: nothing to see. */
export function ComposerReport({ where, insert, focus }: ComposerButtonProps) {
	const mark = useRef<HTMLSpanElement>(null);
	const latest = useRef({ insert, focus });
	useEffect(() => {
		latest.current = { insert, focus };
	}, [insert, focus]);
	const { workspace } = where;
	const side = useSessionSide();
	useEffect(() => {
		const entry: Reported = {
			workspace,
			side,
			// The focus goes to the text after it: the person writes on there, and the next insert follows this one.
			insert: (value) => {
				latest.current.insert(value);
				requestAnimationFrame(() => latest.current.focus());
			},
			shows: () => mark.current?.parentElement?.checkVisibility() === true,
		};
		reported.add(entry);
		tell();
		return () => {
			reported.delete(entry);
			tell();
		};
	}, [workspace, side]);
	return createElement("span", { hidden: true, ref: mark });
}

/** The composer of session `workspace`: the one in sight, else the last one opened; `undefined` for none. */
export function composerOf(workspace: WorkspaceId): Reported | undefined {
	const here = [...reported].filter((each) => each.workspace === workspace);
	return here.findLast((each) => each.shows()) ?? here.at(-1);
}

/** `composerOf`, followed: a chat still loading shows its composer later. */
export function useComposerOf(workspace: WorkspaceId): Reported | undefined {
	return useSyncExternalStore(follow, () => composerOf(workspace));
}

/** `mention` as the composer's chip, then `words`. */
export function chipAnd(mention: MentionPart, words = " "): readonly ComposerSegment[] {
	return [{ ...mention, id: crypto.randomUUID(), subject: mention.subject } as ComposerSegment, words];
}
