// Page-wide singleton multiplexed WebSocket client for Rex terminals (`/x/tp.agent-launcher/mux`).
// One persistent WebSocket serves every Rex terminal view on the page with:
// - Reusable 1-hour URL token cached in memory (zero RPC round-trips on mobile/background reconnects).
// - Fast exponential backoff (50ms -> 200ms -> 500ms -> 1000ms -> 1500ms) + 0ms wake reconnect on focus/visibility/online.
// - 4-byte uint32LE binary output framing routed directly to each subscribed terminal view without copying.

import type { RexTerminal } from "./contract.ts";
import { decodeMuxBinary, type MuxClientMessage, type MuxServerMessage, reconnectDelayMs } from "./mux-protocol.ts";
import { socketUrl } from "./socket-url.ts";

const CLOSE_FORBIDDEN = 4003;
/** Reuse a 1-hour mux URL token for 50 minutes before proactively refreshing it. */
const TOKEN_TTL_MS = 50 * 60_000;

export type MuxUrlFetcher = () => Promise<{ kind: string; value?: { url: string }; error?: unknown }>;

export type MuxTerminalSize = {
	readonly cols: number;
	readonly rows: number;
	readonly cellWidthPx?: number;
	readonly cellHeightPx?: number;
};

export type MuxChannelCallbacks = {
	readonly terminal: RexTerminal;
	/** Called before every initial subscribe and reconnect so the server resizes before formatting `init`. */
	readonly getSize: () => MuxTerminalSize | undefined;
	readonly onMessage: (message: MuxServerMessage) => void;
	readonly onOutput: (bytes: Uint8Array) => void;
	readonly onDisconnected: (reason: { readonly forbidden?: boolean; readonly error?: string }) => void;
};

export type MuxSubscription = {
	readonly ch: number;
	sendInput(data: string): void;
	sendSize(size: MuxTerminalSize, claim?: boolean): void;
	disown(): void;
	requestHistory(): void;
	resubscribe(): void;
	unsubscribe(): void;
};

type Entry = {
	readonly ch: number;
	readonly callbacks: MuxChannelCallbacks;
	subscribedOnSocket: WebSocket | undefined;
};

class RexMuxClient {
	#socket: WebSocket | undefined;
	#connecting = false;
	#attempt = 0;
	#retryTimer: ReturnType<typeof setTimeout> | undefined;
	#cachedUrl: { readonly url: string; readonly expiresAt: number } | undefined;
	#fetcher: MuxUrlFetcher | undefined;
	#nextCh = 1;
	readonly #entries = new Map<number, Entry>();
	#listenersBound = false;

	/** Registers the latest RPC URL token fetcher from a mounted view. */
	setFetcher(fetcher: MuxUrlFetcher): void {
		this.#fetcher = fetcher;
	}

	/** Subscribes a terminal view to the shared multiplexed WebSocket. */
	subscribe(callbacks: MuxChannelCallbacks): MuxSubscription {
		this.#bindWakeListeners();
		const ch = this.#nextCh++;
		const entry: Entry = { ch, callbacks, subscribedOnSocket: undefined };
		this.#entries.set(ch, entry);

		if (this.#socket?.readyState === WebSocket.OPEN) {
			this.#sendSub(this.#socket, entry);
		} else {
			void this.#ensureConnected();
		}

		return {
			ch,
			sendInput: (d: string) => {
				if (!this.#entries.has(ch)) return;
				this.#sendJson({ t: "in", ch, d });
			},
			sendSize: (size: MuxTerminalSize, claim = true) => {
				if (!this.#entries.has(ch)) return;
				this.#sendJson({
					t: "size",
					ch,
					cols: size.cols,
					rows: size.rows,
					...(size.cellWidthPx !== undefined && size.cellHeightPx !== undefined
						? { cellWidthPx: size.cellWidthPx, cellHeightPx: size.cellHeightPx }
						: {}),
					claim,
				});
			},
			disown: () => {
				if (!this.#entries.has(ch)) return;
				this.#sendJson({ t: "disown", ch });
			},
			requestHistory: () => {
				if (!this.#entries.has(ch)) return;
				this.#sendJson({ t: "history", ch });
			},
			resubscribe: () => {
				const current = this.#entries.get(ch);
				if (current === undefined) return;
				if (this.#socket?.readyState === WebSocket.OPEN) {
					this.#sendSub(this.#socket, current);
				} else {
					this.wakeNow();
				}
			},
			unsubscribe: () => {
				if (!this.#entries.delete(ch)) return;
				if (this.#socket?.readyState === WebSocket.OPEN) {
					this.#sendJson({ t: "unsub", ch });
				}
			},
		};
	}

	/** Cancels any pending backoff timer and reconnects immediately (e.g. returning from Mobile Rex or waking screen). */
	wakeNow(): void {
		if (this.#entries.size === 0) return;
		if (this.#socket?.readyState === WebSocket.OPEN || this.#connecting) return;
		if (this.#retryTimer !== undefined) {
			clearTimeout(this.#retryTimer);
			this.#retryTimer = undefined;
		}
		this.#attempt = 0;
		void this.#ensureConnected();
	}

	/** Releases Pi Roam's Rex block ownership so Rex Desktop / Mobile Rex immediately gets its native terminal size. */
	disownAll(): void {
		if (this.#entries.size === 0) return;
		this.#sendJson({ t: "disown" });
	}

	#bindWakeListeners(): void {
		if (this.#listenersBound || typeof window === "undefined" || typeof document === "undefined") return;
		this.#listenersBound = true;
		// Note: Do NOT disown on `window.blur` — if Rex Desktop is running in the background at a wider size,
		// alt-tabbing away from Pi Roam and back would bounce width (107 -> 178 -> 107) and trigger agy to re-dump
		// ~1 MB of conversation history on every alt-tab. Rex Desktop / Mobile Rex claim ownership on interaction,
		// and Pi Roam releases ownership only after idle channel eviction or explicit disown.
		const onWake = () => {
			if (document.visibilityState === "visible") this.wakeNow();
		};
		window.addEventListener("online", () => this.wakeNow());
		window.addEventListener("focus", onWake);
		document.addEventListener("visibilitychange", onWake);
	}

	async #resolveUrl(): Promise<{ readonly url?: string; readonly error?: string }> {
		const now = Date.now();
		if (this.#cachedUrl !== undefined && this.#cachedUrl.expiresAt > now) {
			return { url: this.#cachedUrl.url };
		}
		const fetcher = this.#fetcher;
		if (fetcher === undefined) return { error: "no-fetcher" };
		const answer = await fetcher();
		if (answer.kind !== "done" || answer.value?.url === undefined) {
			return { error: "error" in answer && answer.error !== undefined ? String(answer.error) : "failed" };
		}
		this.#cachedUrl = { url: answer.value.url, expiresAt: now + TOKEN_TTL_MS };
		return { url: answer.value.url };
	}

	async #ensureConnected(): Promise<void> {
		if (this.#connecting || this.#entries.size === 0) return;
		if (this.#socket?.readyState === WebSocket.OPEN || this.#socket?.readyState === WebSocket.CONNECTING) return;
		this.#connecting = true;
		let resolved: { readonly url?: string; readonly error?: string };
		try {
			resolved = await this.#resolveUrl();
		} catch (error) {
			resolved = { error: String((error as Error)?.message ?? error) };
		} finally {
			this.#connecting = false;
		}
		if (this.#entries.size === 0) return;
		if (resolved.url === undefined) {
			for (const entry of this.#entries.values()) {
				entry.callbacks.onDisconnected({ error: resolved.error });
			}
			this.#scheduleRetry();
			return;
		}

		const ws = new WebSocket(socketUrl(resolved.url, location));
		ws.binaryType = "arraybuffer";
		this.#socket = ws;
		let everOpened = false;

		ws.onopen = () => {
			if (this.#socket !== ws) {
				ws.close();
				return;
			}
			everOpened = true;
			this.#attempt = 0;
			for (const entry of this.#entries.values()) {
				this.#sendSub(ws, entry);
			}
		};

		ws.onmessage = ({ data }: MessageEvent) => {
			if (this.#socket !== ws) return;
			if (data instanceof ArrayBuffer) {
				const frame = decodeMuxBinary(data);
				if (frame === undefined) return;
				this.#entries.get(frame.ch)?.callbacks.onOutput(frame.bytes);
				return;
			}
			let msg: MuxServerMessage;
			try {
				msg = JSON.parse(String(data)) as MuxServerMessage;
			} catch {
				return;
			}
			if (typeof msg.ch !== "number") return;
			this.#entries.get(msg.ch)?.callbacks.onMessage(msg);
		};

		ws.onclose = ({ code }: CloseEvent) => {
			if (this.#socket !== ws) return;
			this.#socket = undefined;
			for (const entry of this.#entries.values()) {
				entry.subscribedOnSocket = undefined;
			}
			if (!everOpened || code === CLOSE_FORBIDDEN) {
				// Token may have expired or been invalidated; force fresh token fetch on next connect.
				this.#cachedUrl = undefined;
			}
			if (code === CLOSE_FORBIDDEN) {
				for (const entry of this.#entries.values()) {
					entry.callbacks.onDisconnected({ forbidden: true });
				}
				return;
			}
			for (const entry of this.#entries.values()) {
				entry.callbacks.onDisconnected({});
			}
			if (this.#entries.size > 0) this.#scheduleRetry();
		};
	}

	#sendSub(ws: WebSocket, entry: Entry): void {
		if (ws.readyState !== WebSocket.OPEN) return;
		entry.subscribedOnSocket = ws;
		const size = entry.callbacks.getSize();
		const msg: MuxClientMessage = {
			t: "sub",
			ch: entry.ch,
			terminal: entry.callbacks.terminal,
			...(size !== undefined
				? {
						cols: size.cols,
						rows: size.rows,
						...(size.cellWidthPx !== undefined && size.cellHeightPx !== undefined
							? { cellWidthPx: size.cellWidthPx, cellHeightPx: size.cellHeightPx }
							: {}),
					}
				: {}),
		};
		ws.send(JSON.stringify(msg));
	}

	#sendJson(msg: MuxClientMessage): void {
		if (this.#socket?.readyState === WebSocket.OPEN) {
			this.#socket.send(JSON.stringify(msg));
		}
	}

	#scheduleRetry(): void {
		if (this.#retryTimer !== undefined || this.#entries.size === 0) return;
		const delay = reconnectDelayMs(this.#attempt);
		this.#attempt += 1;
		this.#retryTimer = setTimeout(() => {
			this.#retryTimer = undefined;
			void this.#ensureConnected();
		}, delay);
	}
}

/** Page-wide shared multiplexed Rex terminal client. */
export const rexMuxClient = new RexMuxClient();
