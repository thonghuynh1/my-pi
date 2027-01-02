// Terminal WebSocket endpoints backed by `RexTerminalHub`:
// 1. `/x/tp.agent-launcher/mux` — one persistent multiplexed WebSocket per page (4-byte uint32LE channel ID prefix on
//    binary frames; JSON control frames keyed by `ch`). Zero per-terminal RPC or WebSocket handshake on terminal switch.
// 2. `/x/tp.agent-launcher/attach/:terminal` — single-terminal WebSocket kept for backwards compatibility (supports
//    optional `?cols=&rows=` query params so initial ownership/resize runs before first paint).

import {
	type Ctx,
	callerKeyOf,
	checkValue,
	contribute,
	type FacetHost,
	type PiRoamPrincipal,
	reportError,
} from "@earendil-works/pi-roam/v1";
import {
	callerOfPrincipal,
	Http,
	type HttpRequest,
	OwnerAccess,
	type WebSocketHandle,
} from "@earendil-works/pi-roam/v1/server";
import { RexTerminal } from "./contract.ts";
import { encodeMuxBinary, isCellPx, isChannelId, isTerminalSize } from "./mux-protocol.ts";
import { agentLauncherPlugin } from "./plugin.ts";
import type { RexTerminalHub, TerminalHandle, TerminalSize, TerminalSubscriber } from "./rex-hub.ts";
import type { RexLink } from "./rex-link.ts";

export const ATTACH_PATH = agentLauncherPlugin.route("attach");
export const MUX_PATH = agentLauncherPlugin.route("mux");

/** The single-terminal socket's path for `terminal`. */
export function attachPath(terminal: RexTerminal): string {
	return `${ATTACH_PATH}/${encodeURIComponent(terminal)}`;
}

const CLOSE_GONE = 4000;
const CLOSE_FORBIDDEN = 4003;
const CLOSE_FAILED = 4011;
const MAX_INPUT_CHARS = 65_536;

/** Serves both the multiplexed and per-terminal attach sockets on `host`, backed by `link` and `hub`. */
export function serveAttach(host: FacetHost<PiRoamPrincipal>, link: RexLink, hub: RexTerminalHub): void {
	contribute(host, agentLauncherPlugin.id("attach"), (self) => {
		self.contribute(Http, {
			sockets: {
				[MUX_PATH]: (socket, ctx_or_req, ctx) =>
					serveMux(socket, ctx_or_req, link, hub, ctx).catch((error: unknown) => {
						reportError("agent launcher: Rex mux socket failed", error);
						socket.close(CLOSE_FAILED, "failed");
					}),
				[`${ATTACH_PATH}/:terminal`]: (socket, request, ctx) =>
					attachSingle(socket, request, link, hub, ctx).catch((error: unknown) => {
						reportError("agent launcher: a Rex terminal could not be shown", error);
						sendJson(socket, { t: "error", message: String((error as Error)?.message ?? error) });
						socket.close(CLOSE_FAILED, "failed");
					}),
			},
		});
	});
}

async function serveMux(
	socket: WebSocketHandle,
	_request: HttpRequest,
	link: RexLink,
	hub: RexTerminalHub,
	ctx: Ctx,
): Promise<void> {
	if (!(await isOwner(ctx))) {
		return socket.close(CLOSE_FORBIDDEN, "forbidden");
	}
	// Warm the shared viewer control connection immediately while waiting for the first `sub` frame.
	void hub.control().catch(() => undefined);

	const channels = new Map<number, TerminalHandle>();
	const pendingSubs = new Map<number, { cancelled: boolean }>();
	let closed = false;

	const dropChannel = (ch: number) => {
		const pending = pendingSubs.get(ch);
		if (pending !== undefined) {
			pending.cancelled = true;
			pendingSubs.delete(ch);
		}
		const handle = channels.get(ch);
		if (handle !== undefined) {
			channels.delete(ch);
			handle.unsubscribe();
		}
	};

	socket.once("close", () => {
		closed = true;
		for (const pending of pendingSubs.values()) pending.cancelled = true;
		pendingSubs.clear();
		for (const handle of channels.values()) handle.unsubscribe();
		channels.clear();
	});

	socket.on("message", (raw: Buffer, binary: boolean) => {
		if (binary || closed) return;
		let msg: {
			t?: unknown;
			ch?: unknown;
			terminal?: unknown;
			d?: unknown;
			cols?: unknown;
			rows?: unknown;
			cellWidthPx?: unknown;
			cellHeightPx?: unknown;
			claim?: unknown;
		};
		try {
			msg = JSON.parse(String(raw));
		} catch {
			return;
		}
		if (msg.t === "disown") {
			if (isChannelId(msg.ch)) {
				channels.get(msg.ch)?.disown();
			} else {
				for (const handle of channels.values()) handle.disown();
			}
			return;
		}
		if (!isChannelId(msg.ch)) return;
		const ch = msg.ch;

		if (msg.t === "sub") {
			if (typeof msg.terminal !== "string" || checkValue(RexTerminal, msg.terminal) !== undefined) {
				sendJson(socket, { t: "error", ch, message: "This terminal was closed in Rex.", gone: true });
				return;
			}
			dropChannel(ch);
			const token = { cancelled: false };
			pendingSubs.set(ch, token);
			const initialSize = parseSize(msg.cols, msg.rows, msg.cellWidthPx, msg.cellHeightPx);
			const terminalName = msg.terminal;

			const subscribe = async () => {
				const row = await link.find(terminalName);
				if (closed || token.cancelled) return;
				pendingSubs.delete(ch);
				if (row === undefined) {
					sendJson(socket, { t: "error", ch, message: "This terminal was closed in Rex.", gone: true });
					return;
				}
				const subscriber: TerminalSubscriber = {
					onPreview: (vt) => sendJson(socket, { t: "preview", ch, vt }),
					onInit: (vt, meta) =>
						sendJson(socket, {
							t: "init",
							ch,
							vt,
							partial: meta.partial,
							...(meta.cols !== undefined ? { cols: meta.cols } : {}),
							...(meta.rows !== undefined ? { rows: meta.rows } : {}),
						}),
					onSync: (vt) => sendJson(socket, { t: "sync", ch, vt }),
					onHistory: (vt) => sendJson(socket, { t: "history", ch, vt }),
					onOutput: (bytes) => {
						if (socket.readyState === socket.OPEN) socket.send(encodeMuxBinary(ch, bytes));
					},
					onResize: (cols, rows) => sendJson(socket, { t: "resize", ch, cols, rows }),
					onTheme: (theme) => sendJson(socket, { t: "theme", ch, ...theme }),
					onExit: (code) => sendJson(socket, { t: "exit", ch, code }),
					onError: (message, gone) => {
						dropChannel(ch);
						sendJson(socket, { t: "error", ch, message, ...(gone ? { gone: true } : {}) });
					},
				};
				const handle = hub.subscribe(row, subscriber, initialSize);
				channels.set(ch, handle);
			};

			void subscribe().catch((error: unknown) => {
				if (closed || token.cancelled) return;
				pendingSubs.delete(ch);
				reportError("agent launcher: a Rex terminal could not be shown", error);
				sendJson(socket, { t: "error", ch, message: String((error as Error)?.message ?? error) });
			});
			return;
		}

		if (msg.t === "unsub") {
			dropChannel(ch);
			return;
		}

		const handle = channels.get(ch);
		if (handle === undefined) return;

		if (msg.t === "in" && typeof msg.d === "string" && msg.d.length <= MAX_INPUT_CHARS) {
			handle.input(msg.d);
		} else if (msg.t === "size") {
			const size = parseSize(msg.cols, msg.rows, msg.cellWidthPx, msg.cellHeightPx);
			if (size !== undefined) handle.resize(size, msg.claim !== false);
		} else if (msg.t === "history") {
			handle.requestHistory();
		}
	});
}

async function attachSingle(
	socket: WebSocketHandle,
	request: HttpRequest,
	link: RexLink,
	hub: RexTerminalHub,
	ctx: Ctx,
): Promise<void> {
	const named = request.params.terminal;
	if (named === undefined || checkValue(RexTerminal, named) !== undefined) return socket.close(CLOSE_GONE, "gone");
	if (!(await isOwner(ctx))) {
		return socket.close(CLOSE_FORBIDDEN, "forbidden");
	}
	const row = await link.find(named);
	if (row === undefined) {
		return socket.close(CLOSE_GONE, "gone");
	}
	const qCols = Number(request.query.get("cols"));
	const qRows = Number(request.query.get("rows"));
	const initialSize = isTerminalSize(qCols) && isTerminalSize(qRows) ? { cols: qCols, rows: qRows } : undefined;

	const handle = hub.subscribe(
		row,
		{
			onPreview: (vt) => sendJson(socket, { t: "preview", vt }),
			onInit: (vt, meta) =>
				sendJson(socket, {
					t: "init",
					vt,
					partial: meta.partial,
					...(meta.cols !== undefined ? { cols: meta.cols } : {}),
					...(meta.rows !== undefined ? { rows: meta.rows } : {}),
				}),
			onSync: (vt) => sendJson(socket, { t: "sync", vt }),
			onHistory: (vt) => sendJson(socket, { t: "history", vt }),
			onOutput: (bytes) => {
				if (socket.readyState === socket.OPEN) socket.send(bytes);
			},
			onResize: (cols, rows) => sendJson(socket, { t: "resize", cols, rows }),
			onTheme: (theme) => sendJson(socket, { t: "theme", ...theme }),
			onExit: (code) => sendJson(socket, { t: "exit", code }),
			onError: (message, gone) => {
				sendJson(socket, { t: "error", message });
				socket.close(gone ? CLOSE_GONE : CLOSE_FAILED, gone ? "gone" : "failed");
			},
		},
		initialSize,
	);

	socket.once("close", () => handle.unsubscribe());
	socket.on("message", (raw: Buffer, binary: boolean) => {
		if (binary) return;
		let asked: {
			t?: unknown;
			d?: unknown;
			cols?: unknown;
			rows?: unknown;
			cellWidthPx?: unknown;
			cellHeightPx?: unknown;
			claim?: unknown;
		};
		try {
			asked = JSON.parse(String(raw));
		} catch {
			return;
		}
		if (asked.t === "in" && typeof asked.d === "string" && asked.d.length <= MAX_INPUT_CHARS) {
			handle.input(asked.d);
		} else if (asked.t === "size") {
			const size = parseSize(asked.cols, asked.rows, asked.cellWidthPx, asked.cellHeightPx);
			if (size !== undefined) handle.resize(size, asked.claim !== false);
		} else if (asked.t === "disown") {
			handle.disown();
		} else if (asked.t === "history") {
			handle.requestHistory();
		}
	});
}

/** Whether the socket's caller is one of the Pi's owners now: a person with the owner flag. */
async function isOwner(ctx: Ctx): Promise<boolean> {
	const principal = ctx.principal as PiRoamPrincipal | undefined;
	if (principal?.kind !== "person") return false;
	const access = await ctx.get(OwnerAccess, { callerKey: callerKeyOf(callerOfPrincipal(principal)) });
	try {
		return access.owner.value === true;
	} finally {
		access.release();
	}
}

function parseSize(
	cols: unknown,
	rows: unknown,
	cellWidthPx: unknown,
	cellHeightPx: unknown,
): TerminalSize | undefined {
	if (!isTerminalSize(cols) || !isTerminalSize(rows)) return undefined;
	if (isCellPx(cellWidthPx) && isCellPx(cellHeightPx)) {
		return { cols, rows, cellWidthPx, cellHeightPx };
	}
	return { cols, rows };
}

function sendJson(socket: WebSocketHandle, message: Record<string, unknown>): void {
	if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
}
