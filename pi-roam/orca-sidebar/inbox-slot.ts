// Where the header draws the Inbox. The coding app gives the Inbox to the foot alone, so the foot draws its button
// into this element of the header (a portal).

import { useSyncExternalStore } from "react";

let element: HTMLElement | null = null;
const readers = new Set<() => void>();

/** The header's ref for the Inbox's place. */
export function placeInbox(next: HTMLElement | null): void {
	element = next;
	for (const read of readers) read();
}

function subscribe(read: () => void): () => void {
	readers.add(read);
	return () => readers.delete(read);
}

/** The Inbox's place in the header, `null` while none is drawn. */
export function useInboxSlot(): HTMLElement | null {
	return useSyncExternalStore(
		subscribe,
		() => element,
		() => null,
	);
}
