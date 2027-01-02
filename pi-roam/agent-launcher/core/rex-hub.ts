// Pure, dependency-injected persistent terminal hub (`RexTerminalHubCore`):
// - Shares ONE persistent viewer control connection (`RexControl`) across every terminal view.
// - Keeps per-terminal `/api/data` streams warm in an LRU cache (16 channels, 15m idle TTL) with passive read-only
//   background pre-warming for active agent terminals.
// - Delivers cached theme (0ms), pipelined ownership+resize BEFORE formatting when dimensions differ (Mobile Rex ->
//   Desktop), instant active-only VT init (~2-15ms, never blocked on 400ms Ghostty snapshot or 2.3s 900KB scrollback),
//   zero-flicker cold-stream diff sync, and tail-sliced on-demand scrollback via `blob_read`.

import { helloOf, readWelcome, TerminalStream } from "../stream.ts";
import { isOwnResize } from "../viewport.ts";

/** How long an unviewed warm `/api/data` stream stays alive on the server for instant return switches. */
const IDLE_TTL_MS = 15 * 60_000;
/** Maximum number of warm terminal channels held concurrently on the server. */
const MAX_WARM_CHANNELS = 16;
/** Maximum number of active agent terminals proactively pre-warmed in the background (read-only). */
const PREWARM_MAX = 8;
/** Stagger between background pre-warm stream opens to keep CPU flat on startup. */
const PREWARM_STAGGER_MS = 150;
/** Brief settle window after a real grid resize so ConPTY/agy redraws either finish (plain shell) or trip flood suppression. */
const RESIZE_SETTLE_MS = 90;
/** How long after a resize `RexTerminalHub` watches for an inline-TUI (agy) full-history redraw flood. */
const FLOOD_ARM_MS = 3_000;
/** Trailing guard after a resize flood finishes: passes small live typing at 0ms while re-muting late >4 KB / ESC[3J waves. */
const FLOOD_TRAILING_GUARD_MS = 600;
/** Output byte threshold during a post-resize window that classifies the burst as a full-history redraw flood (normal prompt redraws are <4 KB; agy long sessions dump 500 KB–1.5 MB). */
const FLOOD_THRESHOLD_BYTES = 4_096;
/** Short staging window to hold <=4 KB post-resize bytes before deciding whether to flush (normal) or drop (flood). */
const FLOOD_STAGE_MS = 90;
/** Silence window after which an absorbed resize flood is considered settled (clears ~180ms Windows ConPTY / GC stalls). */
const FLOOD_QUIET_MS = 220;
/** Hard upper bound for muting a resize flood so live output can never stall indefinitely. */
const FLOOD_MAX_MUTE_MS = 5_000;
/** Erase-scrollback CSI sequence (`ESC[3J`) emitted by inline TUIs (agy/Ink) when starting a full-history resize re-dump. */
const ERASE_SCROLLBACK_SEQ = new Uint8Array([0x1b, 0x5b, 0x33, 0x4a]);

function containsSequence(haystack: Uint8Array, needle: Uint8Array): boolean {
	if (haystack.byteLength < needle.byteLength) return false;
	const end = haystack.byteLength - needle.byteLength;
	for (let i = 0; i <= end; i += 1) {
		let match = true;
		for (let j = 0; j < needle.byteLength; j += 1) {
			if (haystack[i + j] !== needle[j]) {
				match = false;
				break;
			}
		}
		if (match) return true;
	}
	return false;
}
/** Maximum VT bytes fetched for on-demand scrollback history (keeps transfer & xterm parse snappy). */
const HISTORY_MAX_BYTES = 262_144;
/** Tail window read via `blob_read` when full terminal scrollback exceeds `HISTORY_MAX_BYTES`. */
const HISTORY_TAIL_BYTES = 200_000;
/** Rex's JSON-encoded `blob_read` max_bytes ceiling (960 KiB); needed because VT escapes expand ~1.25-2x in JSON. */
const BLOB_READ_MAX_BYTES = 983_040;
/** Safety upper bound on `blob_read` iterations when draining to EOF. */
const MAX_BLOB_READS = 12;

export type HubRow = {
	readonly terminal: string;
	readonly session: string;
	readonly place: string;
	readonly name: string;
};

export type HubEvent = {
	readonly event: string;
	readonly sessionId?: string;
	readonly payload: Readonly<Record<string, unknown>>;
};

export type ThemeSnapshot = {
	readonly foreground?: unknown;
	readonly background?: unknown;
	readonly cursor?: unknown;
	readonly palette?: unknown;
};

/** Minimal control connection surface (implemented by `RexControl` and mockable in unit tests). */
export type HubControl = {
	readonly clientId: string | undefined;
	readonly closed: boolean;
	call<T = Record<string, unknown>>(method: string, payload?: Record<string, unknown>): Promise<T>;
	onEvent(listener: (event: HubEvent) => void): () => void;
	onClose(listener: () => void): () => void;
	close(): void;
};

/** Minimal data socket surface (implemented by `rexSocket` / `ws` and mockable in unit tests). */
export type HubDataSocket = {
	readonly readyState: number;
	readonly OPEN: number;
	readonly CONNECTING: number;
	send(data: Uint8Array): void;
	close(code?: number): void;
	once(event: "open", listener: () => void): unknown;
	once(event: "error", listener: (error: Error) => void): unknown;
	on(event: "message", listener: (chunk: Buffer, binary: boolean) => void): unknown;
	on(event: "close", listener: (code: number) => void): unknown;
	on(event: "error", listener: (error: Error) => void): unknown;
};

export type HubDeps = {
	readonly openControl: (name: string) => Promise<HubControl>;
	readonly openDataSocket: () => HubDataSocket;
	readonly saveScreen?: (terminal: string, vt: string) => Promise<void>;
	readonly loadScreen?: (terminal: string) => Promise<string | undefined>;
	readonly idleTtlMs?: number;
	readonly maxWarmChannels?: number;
	readonly prewarmMax?: number;
	readonly prewarmStaggerMs?: number;
	readonly resizeSettleMs?: number;
	readonly floodThresholdBytes?: number;
	readonly floodStageMs?: number;
	readonly floodQuietMs?: number;
	readonly floodMaxMuteMs?: number;
	readonly reportError?: (label: string, error: unknown) => void;
};

export type TerminalSubscriber = {
	onPreview(vt: string): void;
	onInit(vt: string, meta: { readonly partial: boolean; readonly cols?: number; readonly rows?: number }): void;
	onSync(vt: string): void;
	onHistory(vt: string): void;
	onOutput(bytes: Uint8Array): void;
	onResize(cols: number, rows: number): void;
	onTheme(theme: ThemeSnapshot): void;
	onExit(code: number | undefined): void;
	onError(message: string, gone?: boolean): void;
};

export type TerminalSize = {
	readonly cols: number;
	readonly rows: number;
	readonly cellWidthPx?: number;
	readonly cellHeightPx?: number;
};

export type TerminalHandle = {
	input(data: string): void;
	resize(size: TerminalSize, claim?: boolean): void;
	disown(): void;
	requestHistory(): void;
	unsubscribe(): void;
};

type FormatReply = {
	readonly content?: string;
	readonly id?: number;
	readonly total?: number;
	readonly eof?: boolean;
};
type BlobReply = { readonly data?: string; readonly eof?: boolean };

type PendingSync = {
	readonly subscriber: TerminalSubscriber;
	readonly initialActiveVt: string;
};

type ChannelPhase = "idle" | "connecting" | "live" | "closed";

type ChannelState = {
	readonly terminal: string;
	readonly session: string;
	phase: ChannelPhase;
	dataSocket: HubDataSocket | undefined;
	cols: number | undefined;
	rows: number | undefined;
	owner: string | undefined;
	theme: ThemeSnapshot | undefined;
	exitedCode: number | undefined;
	exited: boolean;
	readonly subscribers: Set<TerminalSubscriber>;
	/** Subscribers currently running `start()` before `onInit` (counted as active viewers, but not yet receiving live `onOutput`). */
	readonly attachingSubscribers: Set<TerminalSubscriber>;
	readonly pendingSync: Map<TerminalSubscriber, PendingSync>;
	wantedSize: TerminalSize | undefined;
	cellWidthPx: number | undefined;
	cellHeightPx: number | undefined;
	claiming: boolean;
	reclaim: boolean;
	idleTimer: ReturnType<typeof setTimeout> | undefined;
	lastUsedAt: number;
	connecting: Promise<void> | undefined;
	/** Post-resize flood suppressor state (buffers <=4 KB briefly and drops 500 KB–1.5 MB agy re-dumps with 0 lines leaked to xterm). */
	floodWatchUntil: number;
	floodTrailingUntil: number;
	floodBytes: number;
	floodBuffer: Uint8Array[];
	floodMuted: boolean;
	readonly floodWaiters: Set<() => void>;
	floodStageTimer: ReturnType<typeof setTimeout> | undefined;
	floodQuietTimer: ReturnType<typeof setTimeout> | undefined;
	floodMaxTimer: ReturnType<typeof setTimeout> | undefined;
};

export class RexTerminalHubCore {
	readonly #openControl: (name: string) => Promise<HubControl>;
	readonly #openDataSocket: () => HubDataSocket;
	readonly #saveScreen: (terminal: string, vt: string) => Promise<void>;
	readonly #loadScreen: (terminal: string) => Promise<string | undefined>;
	readonly #idleTtlMs: number;
	readonly #maxWarmChannels: number;
	readonly #prewarmMax: number;
	readonly #prewarmStaggerMs: number;
	readonly #resizeSettleMs: number;
	readonly #floodThresholdBytes: number;
	readonly #floodStageMs: number;
	readonly #floodQuietMs: number;
	readonly #floodMaxMuteMs: number;
	readonly #reportError: (label: string, error: unknown) => void;

	#control: Promise<HubControl> | undefined;
	#controlReady = false;
	#clientId: string | undefined;
	readonly #attachedSessions = new Set<string>();
	readonly #attachingSessions = new Map<string, Promise<void>>();
	readonly #channels = new Map<string, ChannelState>();
	/** Last size this control connection requested per terminal (survives channel eviction; cleared on control reconnect). */
	readonly #lastRequestedSizes = new Map<string, TerminalSize>();
	#disposed = false;
	readonly #prewarmTimers = new Set<ReturnType<typeof setTimeout>>();

	constructor(deps: HubDeps) {
		this.#openControl = deps.openControl;
		this.#openDataSocket = deps.openDataSocket;
		this.#saveScreen = deps.saveScreen ?? (async () => undefined);
		this.#loadScreen = deps.loadScreen ?? (async () => undefined);
		this.#idleTtlMs = deps.idleTtlMs ?? IDLE_TTL_MS;
		this.#maxWarmChannels = deps.maxWarmChannels ?? MAX_WARM_CHANNELS;
		this.#prewarmMax = deps.prewarmMax ?? PREWARM_MAX;
		this.#prewarmStaggerMs = deps.prewarmStaggerMs ?? PREWARM_STAGGER_MS;
		this.#resizeSettleMs = deps.resizeSettleMs ?? RESIZE_SETTLE_MS;
		this.#floodThresholdBytes = deps.floodThresholdBytes ?? FLOOD_THRESHOLD_BYTES;
		this.#floodStageMs = deps.floodStageMs ?? FLOOD_STAGE_MS;
		this.#floodQuietMs = deps.floodQuietMs ?? FLOOD_QUIET_MS;
		this.#floodMaxMuteMs = deps.floodMaxMuteMs ?? FLOOD_MAX_MUTE_MS;
		this.#reportError = deps.reportError ?? (() => undefined);
	}

	/** Current viewer client ID on Rex (populated once the shared control connection opens). */
	get clientId(): string | undefined {
		return this.#clientId;
	}

	/** Number of channels currently held (active + warm idle). */
	get channelCount(): number {
		return this.#channels.size;
	}

	/** Returns the shared persistent viewer control connection, opening or reconnecting it lazily. */
	async control(): Promise<HubControl> {
		if (this.#disposed) throw new Error("agent launcher: terminal hub is disposed");
		const current = this.#control === undefined ? undefined : await this.#control.catch(() => undefined);
		if (current !== undefined && !current.closed) return current;
		this.#attachedSessions.clear();
		this.#attachingSessions.clear();
		this.#lastRequestedSizes.clear();
		const opening = this.#openControl("pi-agent-launcher-view").then((ctrl) => {
			this.#controlReady = true;
			this.#clientId = ctrl.clientId;
			ctrl.onEvent((evt) => this.#onControlEvent(evt));
			ctrl.onClose(() => {
				this.#controlReady = false;
				if (this.#control === opening) this.#control = undefined;
				this.#attachedSessions.clear();
				this.#attachingSessions.clear();
				this.#lastRequestedSizes.clear();
				for (const channel of this.#channels.values()) {
					this.#resetDataStream(channel, false);
				}
			});
			return ctrl;
		});
		this.#control = opening;
		opening.catch(() => {
			if (this.#control === opening) this.#control = undefined;
		});
		return opening;
	}

	async #ensureSessionAttached(ctrl: HubControl, session: string): Promise<void> {
		if (this.#attachedSessions.has(session)) return;
		const inflight = this.#attachingSessions.get(session);
		if (inflight !== undefined) return inflight;
		const run = ctrl
			.call("session.attach", { session_id: session })
			.then(() => {
				this.#attachedSessions.add(session);
			})
			.finally(() => {
				if (this.#attachingSessions.get(session) === run) this.#attachingSessions.delete(session);
			});
		this.#attachingSessions.set(session, run);
		return run;
	}

	#onControlEvent(evt: HubEvent): void {
		if (evt.event === "block_owner_changed" && typeof evt.payload.block_id === "string") {
			const channel = this.#channels.get(evt.payload.block_id);
			if (channel === undefined) return;
			channel.owner = typeof evt.payload.owner === "string" ? evt.payload.owner : undefined;
			return;
		}
		if (evt.event === "block_closed" && typeof evt.payload.block_id === "string") {
			const channel = this.#channels.get(evt.payload.block_id);
			if (channel === undefined) return;
			this.#closeChannel(channel, "This terminal was closed in Rex.", true);
		}
	}

	#getOrCreateChannel(row: HubRow): ChannelState {
		const existing = this.#channels.get(row.terminal);
		if (existing !== undefined && existing.phase !== "closed") {
			existing.lastUsedAt = Date.now();
			this.#channels.delete(row.terminal);
			this.#channels.set(row.terminal, existing);
			return existing;
		}
		const created: ChannelState = {
			terminal: row.terminal,
			session: row.session,
			phase: "idle",
			dataSocket: undefined,
			cols: undefined,
			rows: undefined,
			owner: undefined,
			theme: undefined,
			exitedCode: undefined,
			exited: false,
			subscribers: new Set(),
			attachingSubscribers: new Set(),
			pendingSync: new Map(),
			wantedSize: undefined,
			cellWidthPx: undefined,
			cellHeightPx: undefined,
			claiming: false,
			reclaim: false,
			idleTimer: undefined,
			lastUsedAt: Date.now(),
			connecting: undefined,
			floodWatchUntil: 0,
			floodTrailingUntil: 0,
			floodBytes: 0,
			floodBuffer: [],
			floodMuted: false,
			floodWaiters: new Set(),
			floodStageTimer: undefined,
			floodQuietTimer: undefined,
			floodMaxTimer: undefined,
		};
		this.#channels.set(row.terminal, created);
		this.#evictOverflow();
		return created;
	}

	/** Gently pre-warms passive read-only `/api/data` streams for active agent terminals so first switch is 0ms. */
	warm(rows: readonly HubRow[]): void {
		if (this.#disposed || rows.length === 0) return;
		let scheduled = 0;
		for (const row of rows) {
			if (scheduled >= this.#prewarmMax) break;
			if (this.#channels.size >= this.#maxWarmChannels) break;
			const existing = this.#channels.get(row.terminal);
			if (existing !== undefined && existing.phase !== "idle" && existing.phase !== "closed") continue;
			const channel = this.#getOrCreateChannel(row);
			const delay = scheduled * this.#prewarmStaggerMs;
			scheduled += 1;
			const run = () => {
				if (this.#disposed || channel.phase !== "idle") return;
				void this.#ensureStream(channel).catch(() => undefined);
				this.#armIdleTimer(channel);
			};
			if (delay === 0) {
				run();
			} else {
				const timer = setTimeout(() => {
					this.#prewarmTimers.delete(timer);
					run();
				}, delay);
				this.#prewarmTimers.add(timer);
			}
		}
	}

	/**
	 * Subscribes a browser viewer to `row`.
	 * Sends cached theme + instant active-only VT screen (pipelining ownership/resize first if `initialSize` differs),
	 * never waiting for `/api/data`'s Ghostty snapshot or full scrollback formatting.
	 */
	subscribe(row: HubRow, subscriber: TerminalSubscriber, initialSize?: TerminalSize): TerminalHandle {
		const channel = this.#getOrCreateChannel(row);
		if (channel.idleTimer !== undefined) {
			clearTimeout(channel.idleTimer);
			channel.idleTimer = undefined;
		}
		let active = true;
		// Track as attaching first so live `onOutput` bytes NEVER leak into the viewer before `onInit` is sent!
		channel.attachingSubscribers.add(subscriber);

		const cleanup = () => {
			if (!active) return;
			active = false;
			channel.attachingSubscribers.delete(subscriber);
			channel.subscribers.delete(subscriber);
			channel.pendingSync.delete(subscriber);
			if (channel.subscribers.size === 0 && channel.attachingSubscribers.size === 0 && channel.phase !== "closed") {
				// Keep ownership warm on transient unsubscribes (tab switches, eviction, WS blips) so background Rex Desktop
				// does not immediately resize the block to its wider size and force agy to re-dump full history on return.
				void this.#snapshotPreview(channel).catch(() => undefined);
				this.#armIdleTimer(channel);
			}
		};

		const start = async () => {
			// Only send a disk preview while the shared control connection itself is still cold-starting; once control is
			// open, live `formatActive` finishes in ~2-15ms so a stale preview would only cause an extra flash.
			if (!this.#controlReady && channel.phase !== "live") {
				const preview = await this.#loadScreen(channel.terminal).catch(() => undefined);
				if (!active) return;
				if (preview !== undefined) subscriber.onPreview(preview);
			}
			if (channel.theme !== undefined) subscriber.onTheme(channel.theme);

			const ctrl = await this.control();
			if (!active) return;
			await this.#ensureSessionAttached(ctrl, channel.session);
			if (!active) return;

			// Kick off the `/api/data` stream IN PARALLEL (0ms if already warm & live) — never block initial paint on Ghostty snapshot!
			if (channel.phase !== "live") {
				void this.#ensureStream(channel).catch((error) => {
					const allSubs = [...channel.subscribers, ...channel.attachingSubscribers];
					if (allSubs.length > 0) {
						this.#reportError("agent launcher: a Rex terminal stream failed", error);
						for (const sub of allSubs) {
							sub.onError(String((error as Error)?.message ?? error));
						}
					}
				});
			}

			// Claim ownership and resize BEFORE formatting when initial client dimensions differ (eliminates mobile 48-col double-render!).
			let resized = false;
			if (initialSize !== undefined) {
				resized = await this.#claimAndResize(ctrl, channel, initialSize, true);
				if (!active) return;
			}

			// If we just issued a real grid resize, let the data stream become live (bounded) and short ConPTY redraws
			// settle briefly; if an inline-TUI history flood is muted, wait for it so the viewer gets ONE clean `onInit` (0 flashes).
			if (resized && this.#resizeSettleMs > 0) {
				const settleWait = new Promise<void>((resolve) => setTimeout(resolve, this.#resizeSettleMs));
				if (channel.phase !== "live" && channel.connecting !== undefined) {
					const streamCap = new Promise<void>((resolve) =>
						setTimeout(resolve, Math.max(this.#resizeSettleMs, 250)),
					);
					await Promise.all([settleWait, Promise.race([channel.connecting.catch(() => undefined), streamCap])]);
					if (!active) return;
					// Give newly-live stream one short beat to catch any in-flight flood chunk before checking floodMuted.
					if (!channel.floodMuted) {
						await new Promise((resolve) => setTimeout(resolve, 40));
						if (!active) return;
					}
				} else {
					await settleWait;
					if (!active) return;
				}
			}
			if (channel.floodMuted) {
				await this.#waitForFloodSettle(channel);
				if (!active) return;
			}

			// Fast active-only VT format (~2-15ms, ~5-8 KB) — immune to 900 KB scrollback stalls and head-truncation!
			const activeVt = await this.#formatActive(ctrl, channel);
			if (!active) return;

			subscriber.onInit(activeVt, {
				partial: true,
				...(channel.cols !== undefined ? { cols: channel.cols } : {}),
				...(channel.rows !== undefined ? { rows: channel.rows } : {}),
			});
			// Flush any small staged bytes to ALREADY-initialized viewers before promoting this new viewer so bytes
			// captured in `activeVt` are never replayed on top of `onInit`.
			if (channel.floodBuffer.length > 0 && !channel.floodMuted) {
				const staged = channel.floodBuffer.splice(0);
				for (const chunk of staged) {
					for (const sub of channel.subscribers) sub.onOutput(chunk);
				}
			}
			// Promote from attaching -> live fanout ONLY after `onInit` has been delivered.
			channel.attachingSubscribers.delete(subscriber);
			channel.subscribers.add(subscriber);

			if (channel.exited) subscriber.onExit(channel.exitedCode);

			if (channel.phase !== "live") {
				channel.pendingSync.set(subscriber, { subscriber, initialActiveVt: activeVt });
			}
		};

		void start().catch((error) => {
			if (!active) return;
			this.#reportError("agent launcher: a Rex terminal could not be shown", error);
			subscriber.onError(String((error as Error)?.message ?? error));
			cleanup();
		});

		return {
			input: (data: string) => {
				if (!active || channel.phase === "closed") return;
				void this.#sendInput(channel, data).catch(() => undefined);
			},
			resize: (size: TerminalSize, claim = true) => {
				if (!active || channel.phase === "closed") return;
				void this.control()
					.then((ctrl) =>
						this.#ensureSessionAttached(ctrl, channel.session).then(() =>
							this.#claimAndResize(ctrl, channel, size, claim),
						),
					)
					.catch((error) => this.#reportError("agent launcher: a terminal was not resized", error));
			},
			disown: () => {
				if (!active || channel.phase === "closed") return;
				void this.disownChannels([channel]).catch(() => undefined);
			},
			requestHistory: () => {
				if (!active || channel.phase === "closed") return;
				void this.#sendHistory(channel, subscriber, () => active).catch((error) =>
					this.#reportError("agent launcher: terminal scrollback could not be loaded", error),
				);
			},
			unsubscribe: cleanup,
		};
	}

	async #ensureStream(channel: ChannelState): Promise<void> {
		if (channel.phase === "live" || channel.phase === "closed") return;
		if (channel.connecting !== undefined) return channel.connecting;
		if (channel.phase === "connecting" || channel.dataSocket !== undefined) return;

		const isClosed = () => channel.phase === "closed";

		const run = new Promise<void>((resolveStream, rejectStream) => {
			let settled = false;
			const settleOk = () => {
				if (settled) return;
				settled = true;
				resolveStream();
			};
			const settleErr = (error: unknown) => {
				if (settled) return;
				settled = true;
				rejectStream(error);
			};

			void (async () => {
				channel.phase = "connecting";
				const ctrl = await this.control();
				await this.#ensureSessionAttached(ctrl, channel.session);
				if (isClosed()) return settleOk();

				const dataSocket = this.#openDataSocket();
				channel.dataSocket = dataSocket;
				const opened = new Promise<void>((resolve, reject) => {
					dataSocket.once("open", () => resolve());
					dataSocket.once("error", reject);
				});
				opened.catch(() => undefined);

				const { ticket } = await ctrl.call<{ ticket: string }>("data.connect", {
					session_id: channel.session,
					block_id: channel.terminal,
					data_ref_id: "terminal",
					subprotocol: "rex.data.terminal.v1",
				});
				await opened;
				if (channel.dataSocket !== dataSocket || isClosed()) {
					if (dataSocket.readyState === dataSocket.OPEN || dataSocket.readyState === dataSocket.CONNECTING) {
						dataSocket.close(1000);
					}
					return settleOk();
				}
				dataSocket.send(helloOf(ticket));

				let stream: TerminalStream | undefined;
				let snapshotDone = false;

				dataSocket.on("message", (chunk: Buffer, binary: boolean) => {
					if (!binary || channel.dataSocket !== dataSocket) return;
					if (stream === undefined) {
						const welcome = readWelcome(chunk);
						if (welcome.kind !== "welcome") {
							const msg = `Rex refused the terminal's stream (${JSON.stringify(welcome)})`;
							this.#resetDataStream(channel, true);
							// Reason 2 means a prior close frame was still draining on Rex; retry once cleanly instead of erroring.
							if (welcome.kind === "reject" && welcome.reason === 2 && !isClosed()) {
								setTimeout(() => {
									if (!isClosed() && (channel.subscribers.size > 0 || channel.attachingSubscribers.size > 0)) {
										void this.#ensureStream(channel).catch(() => undefined);
									}
								}, 250);
								return settleOk();
							}
							for (const sub of [...channel.subscribers, ...channel.attachingSubscribers]) sub.onError(msg);
							return settleErr(new Error(msg));
						}
						stream = new TerminalStream(welcome.nonce);
						return;
					}
					for (const part of stream.feed(chunk)) {
						if (part.kind === "output") {
							if (snapshotDone) {
								if (this.#absorbResizeFlood(channel, part.bytes)) continue;
								for (const sub of channel.subscribers) sub.onOutput(part.bytes);
							}
							continue;
						}
						const { message } = part;
						if (
							message.type === "resize" &&
							typeof message.cols === "number" &&
							typeof message.rows === "number"
						) {
							const me = this.#clientId;
							const own = isOwnResize(message.owner, me);
							// Ignore a stale pre-claim Ghostty initial snapshot resize when we already claimed & sized this channel.
							const staleColdSnapshot =
								!snapshotDone &&
								!own &&
								me !== undefined &&
								channel.owner === me &&
								this.#lastRequestedSizes.has(channel.terminal);
							if (!staleColdSnapshot) {
								const dimsChanged =
									channel.cols !== undefined &&
									channel.rows !== undefined &&
									(channel.cols !== message.cols || channel.rows !== message.rows);
								channel.cols = message.cols;
								channel.rows = message.rows;
								if (typeof message.cell_width_px === "number" && message.cell_width_px > 0) {
									channel.cellWidthPx = message.cell_width_px;
								}
								if (typeof message.cell_height_px === "number" && message.cell_height_px > 0) {
									channel.cellHeightPx = message.cell_height_px;
								}
								if (dimsChanged) this.#armFloodWatch(channel);
								if (typeof message.owner === "string") channel.owner = message.owner;
								else if (message.owner === null) channel.owner = undefined;
							}

							if (!snapshotDone) {
								snapshotDone = true;
								channel.phase = "live";
								settleOk();
								void this.#reconcilePendingSync(channel);
							}
							if (!own && !channel.claiming && !staleColdSnapshot) {
								for (const sub of channel.subscribers) sub.onResize(message.cols, message.rows);
							}
						} else if (message.type === "theme") {
							const theme: ThemeSnapshot = {
								foreground: message.foreground,
								background: message.background,
								cursor: message.cursor,
								palette: message.palette,
							};
							channel.theme = theme;
							for (const sub of channel.subscribers) sub.onTheme(theme);
						} else if (message.type === "child_exited") {
							channel.exited = true;
							channel.exitedCode = typeof message.exit_code === "number" ? message.exit_code : undefined;
							for (const sub of channel.subscribers) sub.onExit(channel.exitedCode);
						}
					}
				});

				dataSocket.on("close", (code: number) => {
					if (channel.dataSocket !== dataSocket) return;
					channel.dataSocket = undefined;
					if (code === 4000) {
						this.#closeChannel(channel, "This terminal was closed in Rex.", true);
						return settleOk();
					}
					if (!isClosed()) {
						channel.phase = "idle";
						for (const sub of [...channel.subscribers, ...channel.attachingSubscribers]) {
							sub.onError("Rex terminal stream closed");
						}
					}
					settleOk();
				});

				dataSocket.on("error", () => undefined);
			})().catch((error) => {
				if (!isClosed()) this.#resetDataStream(channel, true);
				settleErr(error);
			});
		}).finally(() => {
			if (channel.connecting === run) channel.connecting = undefined;
		});

		channel.connecting = run;
		return run;
	}

	/** Arms a short post-resize watch window that catches & absorbs agy's 500 KB–1.5 MB history re-dump on the server. */
	#armFloodWatch(channel: ChannelState): void {
		channel.floodWatchUntil = Date.now() + FLOOD_ARM_MS;
		if (!channel.floodMuted) {
			channel.floodBytes = 0;
			channel.floodBuffer = [];
		}
	}

	/**
	 * Buffer-then-decide post-resize flood suppressor:
	 * - Holds <=4 KB for FLOOD_STAGE_MS (90ms); if no flood develops (normal shell), flushes cleanly.
	 * - If >4 KB or ESC[3J arrives during the post-resize window (agy full-history dump), drops staged bytes AND mutes
	 *   the flood (0 lines leaked to xterm), then reconciles with ONE 7 KB `active` sync once output settles.
	 */
	#waitForFloodSettle(channel: ChannelState): Promise<void> {
		if (!channel.floodMuted) return Promise.resolve();
		return new Promise((resolve) => {
			channel.floodWaiters.add(resolve);
		});
	}

	#notifyFloodWaiters(channel: ChannelState): void {
		if (channel.floodWaiters.size === 0) return;
		const waiters = [...channel.floodWaiters];
		channel.floodWaiters.clear();
		for (const wake of waiters) wake();
	}

	#absorbResizeFlood(channel: ChannelState, bytes: Uint8Array): boolean {
		const now = Date.now();
		if (!channel.floodMuted) {
			const hasEraseScrollback = containsSequence(bytes, ERASE_SCROLLBACK_SEQ);
			if (now > channel.floodWatchUntil) {
				// Trailing guard after a flood settled: small live typing flows at 0ms; late >4 KB or ESC[3J waves re-mute.
				if (now > channel.floodTrailingUntil) return false;
				if (!hasEraseScrollback && bytes.byteLength <= this.#floodThresholdBytes) return false;
				channel.floodBytes = bytes.byteLength;
			} else {
				channel.floodBytes += bytes.byteLength;
				if (!hasEraseScrollback && channel.floodBytes <= this.#floodThresholdBytes) {
					channel.floodBuffer.push(bytes);
					if (channel.floodStageTimer === undefined) {
						channel.floodStageTimer = setTimeout(() => {
							channel.floodStageTimer = undefined;
							if (channel.floodMuted || channel.phase === "closed") return;
							const staged = channel.floodBuffer.splice(0);
							// Keep cumulative floodBytes across the watch window so trickling dumps still trip suppression.
							for (const chunk of staged) {
								for (const sub of channel.subscribers) sub.onOutput(chunk);
							}
						}, this.#floodStageMs);
					}
					return true;
				}
			}
			// Crossed flood threshold or saw ESC[3J full-history clear: discard staged bytes so ZERO flood lines scroll xterm!
			if (channel.floodStageTimer !== undefined) {
				clearTimeout(channel.floodStageTimer);
				channel.floodStageTimer = undefined;
			}
			channel.floodBuffer = [];
			channel.floodMuted = true;
			channel.floodMaxTimer = setTimeout(() => {
				void this.#finishResizeFlood(channel);
			}, this.#floodMaxMuteMs);
		}
		if (channel.floodQuietTimer !== undefined) clearTimeout(channel.floodQuietTimer);
		channel.floodQuietTimer = setTimeout(() => {
			void this.#finishResizeFlood(channel);
		}, this.#floodQuietMs);
		return true;
	}

	async #finishResizeFlood(channel: ChannelState): Promise<void> {
		if (!channel.floodMuted) return;
		this.#clearFloodTimers(channel);
		channel.floodMuted = false;
		channel.floodBytes = 0;
		channel.floodBuffer = [];
		channel.floodWatchUntil = 0;
		channel.floodTrailingUntil = Date.now() + FLOOD_TRAILING_GUARD_MS;
		this.#notifyFloodWaiters(channel);
		if (channel.phase === "closed" || channel.subscribers.size === 0) return;
		try {
			const ctrl = await this.control();
			const latestVt = await this.#formatActive(ctrl, channel);
			for (const sub of channel.subscribers) sub.onSync(latestVt);
		} catch {
			// Best-effort reconciliation; live stream continues cleanly.
		}
	}

	#clearFloodTimers(channel: ChannelState): void {
		if (channel.floodStageTimer !== undefined) {
			clearTimeout(channel.floodStageTimer);
			channel.floodStageTimer = undefined;
		}
		if (channel.floodQuietTimer !== undefined) {
			clearTimeout(channel.floodQuietTimer);
			channel.floodQuietTimer = undefined;
		}
		if (channel.floodMaxTimer !== undefined) {
			clearTimeout(channel.floodMaxTimer);
			channel.floodMaxTimer = undefined;
		}
		channel.floodBuffer = [];
	}

	async #reconcilePendingSync(channel: ChannelState): Promise<void> {
		if (channel.pendingSync.size === 0) return;
		const batch = [...channel.pendingSync.values()];
		channel.pendingSync.clear();
		// If a post-resize flood is currently being absorbed, `#finishResizeFlood` will send the final settled `sync`.
		if (channel.floodMuted) return;
		try {
			const ctrl = await this.control();
			const latestVt = await this.#formatActive(ctrl, channel);
			for (const item of batch) {
				if (!channel.subscribers.has(item.subscriber)) continue;
				if (latestVt !== item.initialActiveVt) item.subscriber.onSync(latestVt);
			}
		} catch {
			// Best-effort reconciliation; live stream bytes continue flowing either way.
		}
	}

	/** Releases ownership of any owned channels among `terminals` (or all owned channels if omitted) so Rex apps get their native size immediately. */
	async disownAll(terminals?: readonly string[]): Promise<void> {
		const list =
			terminals === undefined
				? [...this.#channels.values()]
				: terminals.map((id) => this.#channels.get(id)).filter((ch): ch is ChannelState => ch !== undefined);
		await this.disownChannels(list);
	}

	async disownChannels(channels: readonly ChannelState[]): Promise<void> {
		const me = this.#clientId;
		if (me === undefined || this.#disposed) return;
		const bySession = new Map<string, ChannelState[]>();
		for (const channel of channels) {
			if (channel.phase === "closed" || channel.owner !== me) continue;
			let group = bySession.get(channel.session);
			if (group === undefined) {
				group = [];
				bySession.set(channel.session, group);
			}
			group.push(channel);
		}
		if (bySession.size === 0) return;
		const ctrl = await this.control().catch(() => undefined);
		if (ctrl === undefined) return;
		await Promise.all(
			[...bySession.entries()].map(async ([session, group]) => {
				await this.#ensureSessionAttached(ctrl, session);
				const res = await ctrl.call<{ blocks?: { block_id?: string; owner?: string | null }[] }>(
					"session.disown_block",
					{
						session_id: session,
						block_ids: group.map((ch) => ch.terminal),
					},
				);
				for (const ch of group) {
					const updated = res.blocks?.find((each) => each.block_id === ch.terminal);
					ch.owner = typeof updated?.owner === "string" ? updated.owner : undefined;
				}
			}),
		);
	}

	async #claimAndResize(
		ctrl: HubControl,
		channel: ChannelState,
		size: TerminalSize,
		claimOwnership: boolean,
	): Promise<boolean> {
		const me = this.#clientId;
		const alreadyMine = me !== undefined && channel.owner === me;
		const sameSize =
			channel.cols === size.cols &&
			channel.rows === size.rows &&
			(size.cellWidthPx === undefined || channel.cellWidthPx === size.cellWidthPx) &&
			(size.cellHeightPx === undefined || channel.cellHeightPx === size.cellHeightPx);
		if (alreadyMine && sameSize) return false;

		channel.wantedSize = size;
		if (claimOwnership && !alreadyMine) channel.reclaim = true;
		if (channel.claiming) return false;

		let sentResize = false;
		channel.claiming = true;
		try {
			while (channel.reclaim || channel.wantedSize !== undefined) {
				const needOwn = channel.reclaim || (me !== undefined && channel.owner !== me);
				channel.reclaim = false;
				const target = channel.wantedSize;
				channel.wantedSize = undefined;

				const ids = { session_id: channel.session, block_id: channel.terminal };
				const calls: Promise<unknown>[] = [];

				if (needOwn) {
					calls.push(
						ctrl
							.call<{ blocks?: { block_id?: string; owner?: string }[] }>("session.own_block", {
								session_id: channel.session,
								block_ids: [channel.terminal],
								mode: "take",
							})
							.then((owned) => {
								const found = owned.blocks?.find((each) => each.block_id === channel.terminal)?.owner;
								if (typeof found === "string") {
									channel.owner = found;
									if (this.#clientId === undefined) this.#clientId = found;
								}
							}),
					);
				}

				const gridDiffers = target !== undefined && (channel.cols !== target.cols || channel.rows !== target.rows);
				const cellPxDiffers =
					target !== undefined &&
					((target.cellWidthPx !== undefined && channel.cellWidthPx !== target.cellWidthPx) ||
						(target.cellHeightPx !== undefined && channel.cellHeightPx !== target.cellHeightPx));
				const lastReq = this.#lastRequestedSizes.get(channel.terminal);
				const ownRestoresDifferentSize =
					needOwn &&
					target !== undefined &&
					lastReq !== undefined &&
					(lastReq.cols !== target.cols ||
						lastReq.rows !== target.rows ||
						(target.cellWidthPx !== undefined && lastReq.cellWidthPx !== target.cellWidthPx) ||
						(target.cellHeightPx !== undefined && lastReq.cellHeightPx !== target.cellHeightPx));
				const needsResizeRpc = target !== undefined && (gridDiffers || cellPxDiffers || ownRestoresDifferentSize);
				if (target !== undefined && needsResizeRpc) {
					if (gridDiffers) {
						sentResize = true;
						this.#armFloodWatch(channel);
					}
					const hasCellPx = target.cellWidthPx !== undefined && target.cellHeightPx !== undefined;
					calls.push(
						ctrl
							.call("com.superlogical.terminal.resize", {
								...ids,
								args: {
									columns: target.cols,
									rows: target.rows,
									...(hasCellPx
										? { cell_width_px: target.cellWidthPx, cell_height_px: target.cellHeightPx }
										: {}),
								},
							})
							.then(() => {
								channel.cols = target.cols;
								channel.rows = target.rows;
								this.#lastRequestedSizes.set(channel.terminal, target);
								if (hasCellPx) {
									channel.cellWidthPx = target.cellWidthPx;
									channel.cellHeightPx = target.cellHeightPx;
								}
							}),
					);
				}

				if (calls.length > 0) await Promise.all(calls);
			}
		} finally {
			channel.claiming = false;
		}
		return sentResize;
	}

	async #sendInput(channel: ChannelState, data: string): Promise<void> {
		const ctrl = await this.control();
		await this.#ensureSessionAttached(ctrl, channel.session);
		const me = this.#clientId;
		if (me !== undefined && channel.owner !== me) {
			channel.reclaim = true;
			void this.#claimAndResize(
				ctrl,
				channel,
				channel.wantedSize ?? { cols: channel.cols ?? 120, rows: channel.rows ?? 40 },
				true,
			).catch(() => undefined);
		}
		await ctrl.call("com.superlogical.terminal.input", {
			session_id: channel.session,
			block_id: channel.terminal,
			args: { parts: [{ text: data }] },
		});
	}

	async #formatActive(ctrl: HubControl, channel: ChannelState): Promise<string> {
		const { content } = await ctrl.call<FormatReply>("com.superlogical.terminal.format", {
			session_id: channel.session,
			block_id: channel.terminal,
			args: {
				format: "vt",
				area: { from: { tag: "active", x: 0, y: 0 } },
				extra_cursor: true,
				extra_modes: true,
				extra_style: true,
				extra_scrolling_region: true,
				extra_charsets: true,
			},
		});
		return content ?? "";
	}

	async #sendHistory(channel: ChannelState, subscriber: TerminalSubscriber, isActive: () => boolean): Promise<void> {
		const ctrl = await this.control();
		if (!isActive()) return;
		await this.#ensureSessionAttached(ctrl, channel.session);
		if (!isActive()) return;
		// Never capture scrollback mid-resize-flood (agy's ESC[3J wipes scrollback before re-dumping it!).
		if (channel.floodMuted) {
			await this.#waitForFloodSettle(channel);
			if (!isActive()) return;
		}

		const reply = await ctrl.call<FormatReply>("com.superlogical.terminal.format", {
			session_id: channel.session,
			block_id: channel.terminal,
			args: {
				format: "vt",
				max_bytes: HISTORY_MAX_BYTES,
				extra_cursor: true,
				extra_modes: true,
				extra_style: true,
				extra_scrolling_region: true,
				extra_charsets: true,
			},
		});
		if (!isActive()) return;

		let vt = reply.content ?? "";
		if (
			typeof reply.id === "number" &&
			typeof reply.total === "number" &&
			reply.eof !== true &&
			reply.total > Buffer.byteLength(vt, "utf8")
		) {
			// Rex measures `max_bytes` after JSON encoding (where \u001b is 6 bytes), so loop `blob_read` to EOF so
			// the bottom lines and live prompt are NEVER truncated off the end of scrollback.
			let offset = Math.max(0, reply.total - HISTORY_TAIL_BYTES);
			const chunks: string[] = [];
			for (let reads = 0; offset < reply.total && reads < MAX_BLOB_READS; reads += 1) {
				const blob = await ctrl.call<BlobReply>("com.superlogical.terminal.blob_read", {
					session_id: channel.session,
					block_id: channel.terminal,
					args: { id: reply.id, offset, max_bytes: BLOB_READ_MAX_BYTES },
				});
				if (!isActive()) return;
				const piece = blob.data ?? "";
				if (piece.length === 0) break;
				chunks.push(piece);
				offset += Buffer.byteLength(piece, "utf8");
				if (blob.eof === true) break;
			}
			const raw = chunks.join("");
			const nl = raw.indexOf("\n");
			vt = nl >= 0 ? `\x1b[0m${raw.slice(nl + 1)}` : raw;
		}
		subscriber.onHistory(vt);
	}

	async #snapshotPreview(channel: ChannelState): Promise<void> {
		if (this.#disposed || channel.phase === "closed") return;
		const ctrl = await this.control().catch(() => undefined);
		if (ctrl === undefined) return;
		const { content } = await ctrl.call<FormatReply>("com.superlogical.terminal.format", {
			session_id: channel.session,
			block_id: channel.terminal,
			args: {
				format: "vt",
				area: { from: { tag: "active", x: 0, y: 0 } },
				extra_cursor: true,
				extra_style: true,
			},
		});
		if (content) await this.#saveScreen(channel.terminal, content);
	}

	#armIdleTimer(channel: ChannelState): void {
		if (channel.idleTimer !== undefined) clearTimeout(channel.idleTimer);
		channel.idleTimer = setTimeout(() => {
			channel.idleTimer = undefined;
			if (channel.subscribers.size === 0 && channel.attachingSubscribers.size === 0) {
				this.#evictChannel(channel);
			}
		}, this.#idleTtlMs);
	}

	#evictOverflow(): void {
		if (this.#channels.size <= this.#maxWarmChannels) return;
		for (const channel of this.#channels.values()) {
			if (this.#channels.size <= this.#maxWarmChannels) break;
			if (channel.subscribers.size === 0 && channel.attachingSubscribers.size === 0) this.#evictChannel(channel);
		}
	}

	#evictChannel(channel: ChannelState): void {
		if (channel.idleTimer !== undefined) {
			clearTimeout(channel.idleTimer);
			channel.idleTimer = undefined;
		}
		// Release ownership once a channel is truly evicted after idle TTL (never on transient unsubscribes).
		if (!this.#disposed) void this.disownChannels([channel]).catch(() => undefined);
		this.#clearFloodTimers(channel);
		channel.floodMuted = false;
		this.#notifyFloodWaiters(channel);
		this.#resetDataStream(channel, true);
		this.#channels.delete(channel.terminal);
	}

	#closeChannel(channel: ChannelState, message: string, gone: boolean): void {
		if (channel.phase === "closed") return;
		channel.phase = "closed";
		if (channel.idleTimer !== undefined) {
			clearTimeout(channel.idleTimer);
			channel.idleTimer = undefined;
		}
		this.#clearFloodTimers(channel);
		channel.floodMuted = false;
		this.#notifyFloodWaiters(channel);
		this.#resetDataStream(channel, true);
		this.#channels.delete(channel.terminal);
		for (const sub of [...channel.subscribers, ...channel.attachingSubscribers]) sub.onError(message, gone);
		channel.subscribers.clear();
		channel.attachingSubscribers.clear();
		channel.pendingSync.clear();
	}

	#resetDataStream(channel: ChannelState, closeSocket: boolean): void {
		const sock = channel.dataSocket;
		channel.dataSocket = undefined;
		if (closeSocket && sock !== undefined && (sock.readyState === sock.OPEN || sock.readyState === sock.CONNECTING)) {
			try {
				sock.close(1000);
			} catch {
				// Already closed.
			}
		}
		if (channel.phase !== "closed") channel.phase = "idle";
	}

	/** Ends all warm streams and the shared viewer control connection. */
	dispose(): void {
		if (this.#disposed) return;
		this.#disposed = true;
		for (const timer of this.#prewarmTimers) clearTimeout(timer);
		this.#prewarmTimers.clear();
		for (const channel of [...this.#channels.values()]) {
			this.#evictChannel(channel);
		}
		void this.#control?.then((ctrl) => ctrl.close()).catch(() => undefined);
		this.#control = undefined;
		this.#attachedSessions.clear();
		this.#attachingSessions.clear();
	}
}
