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
/** Maximum VT bytes fetched for on-demand scrollback history (keeps transfer & xterm parse snappy). */
const HISTORY_MAX_BYTES = 262_144;
/** Tail window read via `blob_read` when full terminal scrollback exceeds `HISTORY_MAX_BYTES`. */
const HISTORY_TAIL_BYTES = 200_000;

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

export type TerminalHandle = {
	input(data: string): void;
	resize(cols: number, rows: number, claim?: boolean): void;
	requestHistory(): void;
	unsubscribe(): void;
};

type FormatReply = { readonly content?: string; readonly id?: number; readonly total?: number };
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
	readonly pendingSync: Map<TerminalSubscriber, PendingSync>;
	wantedSize: { readonly cols: number; readonly rows: number } | undefined;
	claiming: boolean;
	reclaim: boolean;
	idleTimer: ReturnType<typeof setTimeout> | undefined;
	lastUsedAt: number;
	connecting: Promise<void> | undefined;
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
	readonly #reportError: (label: string, error: unknown) => void;

	#control: Promise<HubControl> | undefined;
	#clientId: string | undefined;
	readonly #attachedSessions = new Set<string>();
	readonly #attachingSessions = new Map<string, Promise<void>>();
	readonly #channels = new Map<string, ChannelState>();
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
		const opening = this.#openControl("pi-agent-launcher-view").then((ctrl) => {
			this.#clientId = ctrl.clientId;
			ctrl.onEvent((evt) => this.#onControlEvent(evt));
			ctrl.onClose(() => {
				if (this.#control === opening) this.#control = undefined;
				this.#attachedSessions.clear();
				this.#attachingSessions.clear();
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
			pendingSync: new Map(),
			wantedSize: undefined,
			claiming: false,
			reclaim: false,
			idleTimer: undefined,
			lastUsedAt: Date.now(),
			connecting: undefined,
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
	subscribe(
		row: HubRow,
		subscriber: TerminalSubscriber,
		initialSize?: { readonly cols: number; readonly rows: number },
	): TerminalHandle {
		const channel = this.#getOrCreateChannel(row);
		if (channel.idleTimer !== undefined) {
			clearTimeout(channel.idleTimer);
			channel.idleTimer = undefined;
		}
		let active = true;
		channel.subscribers.add(subscriber);

		const cleanup = () => {
			if (!active) return;
			active = false;
			channel.subscribers.delete(subscriber);
			channel.pendingSync.delete(subscriber);
			if (channel.subscribers.size === 0 && channel.phase !== "closed") {
				void this.#snapshotPreview(channel).catch(() => undefined);
				this.#armIdleTimer(channel);
			}
		};

		const start = async () => {
			if (channel.phase !== "live") {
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
					if (channel.subscribers.size > 0) {
						this.#reportError("agent launcher: a Rex terminal stream failed", error);
						for (const sub of [...channel.subscribers]) {
							sub.onError(String((error as Error)?.message ?? error));
						}
					}
				});
			}

			// Claim ownership and resize BEFORE formatting when initial client dimensions differ (eliminates mobile 48-col double-render!).
			if (initialSize !== undefined) {
				await this.#claimAndResize(ctrl, channel, initialSize, true);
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
			resize: (cols: number, rows: number, claim = true) => {
				if (!active || channel.phase === "closed") return;
				void this.control()
					.then((ctrl) =>
						this.#ensureSessionAttached(ctrl, channel.session).then(() =>
							this.#claimAndResize(ctrl, channel, { cols, rows }, claim),
						),
					)
					.catch((error) => this.#reportError("agent launcher: a terminal was not resized", error));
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

		const isClosed = () => channel.phase === "closed";

		const run = (async () => {
			channel.phase = "connecting";
			const ctrl = await this.control();
			await this.#ensureSessionAttached(ctrl, channel.session);
			if (isClosed()) return;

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
				return;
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
						this.#resetDataStream(channel, false);
						for (const sub of [...channel.subscribers]) sub.onError(msg);
						return;
					}
					stream = new TerminalStream(welcome.nonce);
					return;
				}
				for (const part of stream.feed(chunk)) {
					if (part.kind === "output") {
						if (snapshotDone) {
							for (const sub of channel.subscribers) sub.onOutput(part.bytes);
						}
						continue;
					}
					const { message } = part;
					if (message.type === "resize" && typeof message.cols === "number" && typeof message.rows === "number") {
						channel.cols = message.cols;
						channel.rows = message.rows;
						const me = this.#clientId;
						const own = isOwnResize(message.owner, me);
						if (typeof message.owner === "string") channel.owner = message.owner;
						else if (message.owner === null) channel.owner = undefined;

						if (!snapshotDone) {
							snapshotDone = true;
							channel.phase = "live";
							void this.#reconcilePendingSync(channel);
						}
						if (!own && !channel.claiming) {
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
					return;
				}
				if (!isClosed()) {
					channel.phase = "idle";
					for (const sub of [...channel.subscribers]) sub.onError("Rex terminal stream closed");
				}
			});

			dataSocket.on("error", () => undefined);
		})().finally(() => {
			if (channel.connecting === run) channel.connecting = undefined;
		});

		channel.connecting = run;
		return run;
	}

	async #reconcilePendingSync(channel: ChannelState): Promise<void> {
		if (channel.pendingSync.size === 0) return;
		const batch = [...channel.pendingSync.values()];
		channel.pendingSync.clear();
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

	async #claimAndResize(
		ctrl: HubControl,
		channel: ChannelState,
		size: { readonly cols: number; readonly rows: number },
		claimOwnership: boolean,
	): Promise<void> {
		const me = this.#clientId;
		const alreadyMine = me !== undefined && channel.owner === me;
		const sameSize = channel.cols === size.cols && channel.rows === size.rows;
		if (alreadyMine && sameSize) return;

		channel.wantedSize = size;
		if (claimOwnership && !alreadyMine) channel.reclaim = true;
		if (channel.claiming) return;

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

				if (target !== undefined && (needOwn || channel.cols !== target.cols || channel.rows !== target.rows)) {
					calls.push(
						ctrl
							.call("com.superlogical.terminal.resize", {
								...ids,
								args: { columns: target.cols, rows: target.rows },
							})
							.then(() => {
								channel.cols = target.cols;
								channel.rows = target.rows;
							}),
					);
				}

				if (calls.length > 0) await Promise.all(calls);
			}
		} finally {
			channel.claiming = false;
		}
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
			reply.total > Buffer.byteLength(vt, "utf8")
		) {
			const tailOffset = Math.max(0, reply.total - HISTORY_TAIL_BYTES);
			const blob = await ctrl.call<BlobReply>("com.superlogical.terminal.blob_read", {
				session_id: channel.session,
				block_id: channel.terminal,
				args: { id: reply.id, offset: tailOffset, max_bytes: HISTORY_TAIL_BYTES },
			});
			if (!isActive()) return;
			const raw = blob.data ?? "";
			const nl = raw.indexOf("\n");
			vt = nl >= 0 ? raw.slice(nl + 1) : raw;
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
			if (channel.subscribers.size === 0) {
				this.#evictChannel(channel);
			}
		}, this.#idleTtlMs);
	}

	#evictOverflow(): void {
		if (this.#channels.size <= this.#maxWarmChannels) return;
		for (const channel of this.#channels.values()) {
			if (this.#channels.size <= this.#maxWarmChannels) break;
			if (channel.subscribers.size === 0) this.#evictChannel(channel);
		}
	}

	#evictChannel(channel: ChannelState): void {
		if (channel.idleTimer !== undefined) {
			clearTimeout(channel.idleTimer);
			channel.idleTimer = undefined;
		}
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
		this.#resetDataStream(channel, true);
		this.#channels.delete(channel.terminal);
		for (const sub of [...channel.subscribers]) sub.onError(message, gone);
		channel.subscribers.clear();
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
