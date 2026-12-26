// The attach socket (`/x/tp.agent-launcher/attach/<terminal>`): a page's live view of one Rex terminal, for a Pi owner
// only. It opens its own control connection to Rex, attaches it to the terminal's session, takes a ticket and opens the
// terminal's data stream; both connections start at once, since each starts a `rex` process, most of the wait. The stream starts with a snapshot in Ghostty's format, which the page's terminal can't read, so
// the screen is drawn once from `terminal.format` instead; from then on the program's output goes through as it comes.
//
// To the page: binary messages are output; text messages are JSON, `{ t: "init", vt }`, `{ t: "resize", cols, rows }`,
// `{ t: "theme", foreground, background, cursor }`, `{ t: "exit", code }` and `{ t: "error", message }`. From the page: `{ t: "in", d }` types, `{ t: "size", cols, rows }`
// claims the terminal for this view and asks Rex for that size: as in Rex, the client the person uses owns the terminal
// and sets its size. Another client (the Rex app) claiming it back sends its size, which the page draws scaled; the next
// typing claims it again.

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
import { agentLauncherPlugin } from "./plugin.ts";
import { RexControl, rexSocket } from "./rex.ts";
import type { RexLink } from "./rex-link.ts";
import { screens } from "./screens.ts";
import { helloOf, readWelcome, TerminalStream } from "./stream.ts";
import { isOwnResize } from "./viewport.ts";

export const ATTACH_PATH = agentLauncherPlugin.route("attach");

/** The socket's path for `terminal`. */
export function attachPath(terminal: RexTerminal): string {
	return `${ATTACH_PATH}/${encodeURIComponent(terminal)}`;
}

const CLOSE_GONE = 4000;
const CLOSE_FORBIDDEN = 4003;
const CLOSE_FAILED = 4011;

/** Serves the attach socket on `host`, its terminals found through `link`. */
export function serveAttach(host: FacetHost<PiRoamPrincipal>, link: RexLink): void {
	contribute(host, agentLauncherPlugin.id("attach"), (self) => {
		self.contribute(Http, {
			sockets: {
				[`${ATTACH_PATH}/:terminal`]: (socket, request, ctx) =>
					attach(socket, request, link, ctx).catch((error: unknown) => {
						reportError("agent launcher: a Rex terminal could not be shown", error);
						send(socket, { t: "error", message: String((error as Error)?.message ?? error) });
						socket.close(CLOSE_FAILED, "failed");
					}),
			},
		});
	});
}

async function attach(socket: WebSocketHandle, request: HttpRequest, link: RexLink, ctx: Ctx): Promise<void> {
	const named = request.params.terminal;
	if (named === undefined || checkValue(RexTerminal, named) !== undefined) return socket.close(CLOSE_GONE, "gone");
	// The view's two connections to Rex each start a `rex` process, most of the wait: both start at once, first.
	const opening = RexControl.open("pi-agent-launcher-view");
	opening.catch(() => undefined);
	const data = rexSocket("/api/data", "rex.data.terminal.v1");
	const opened = new Promise<void>((resolve, reject) => {
		data.once("open", () => resolve());
		data.once("error", reject);
	});
	opened.catch(() => undefined);
	/** Keeps the terminal's visible screen (nothing before it is known). */
	let keepScreen = async (_control: RexControl): Promise<void> => undefined;
	const end = () => {
		// The screen as it is now is the next view's first picture.
		opening
			.then(async (control) => {
				await keepScreen(control).catch(() => undefined);
				control.close();
			})
			.catch(() => undefined);
		if (data.readyState === data.OPEN || data.readyState === data.CONNECTING) data.close(1000);
	};
	socket.once("close", end);
	if (!(await isOwner(ctx))) {
		end();
		return socket.close(CLOSE_FORBIDDEN, "forbidden");
	}
	const row = await link.find(named);
	if (row === undefined) {
		end();
		return socket.close(CLOSE_GONE, "gone");
	}
	const { session, terminal } = row;
	keepScreen = async (control) => {
		const { content } = await control.call<{ content?: string }>("com.superlogical.terminal.format", {
			session_id: session,
			block_id: terminal,
			args: {
				format: "vt",
				area: { from: { tag: "active", x: 0, y: 0 } },
				extra_cursor: true,
				extra_style: true,
				extra_palette: true,
			},
		});
		await screens.save(terminal, content ?? "");
	};
	// Its last screen at once, drawn dimmed while the connections start (screens.ts).
	const last = await screens.get(terminal).catch(() => undefined);
	if (last !== undefined) send(socket, { t: "preview", vt: last });
	let control: RexControl;
	try {
		control = await opening;
		// Rex gives a terminal's stream only to a connection attached to its session.
		await control.call("session.attach", { session_id: session });
		const { ticket } = await control.call<{ ticket: string }>("data.connect", {
			session_id: session,
			block_id: terminal,
			data_ref_id: "terminal",
			subprotocol: "rex.data.terminal.v1",
		});
		await opened;
		data.send(helloOf(ticket));
	} catch (error) {
		end();
		throw error;
	}

	/** The size the page asked last, and whether this view owns the terminal. */
	let wanted: { readonly cols: number; readonly rows: number } | undefined;
	let applied: { readonly cols: number; readonly rows: number } | undefined;
	let mine = false;
	let me: string | undefined;
	let claiming = false;
	let reclaim = false;
	const ids = { session_id: session, block_id: terminal };
	/** Claims the terminal and asks for the page's size; tells the page the size Rex keeps where that isn't it. */
	const claim = async () => {
		if (claiming) return;
		claiming = true;
		try {
			while (reclaim || (wanted !== undefined && wanted !== applied)) {
				reclaim = false;
				const size = wanted;
				const owned = await control.call<{ blocks?: { block_id?: string; owner?: string }[] }>(
					"session.own_block",
					{
						session_id: session,
						block_ids: [terminal],
						mode: "take",
					},
				);
				me = owned.blocks?.find((each) => each.block_id === terminal)?.owner ?? me;
				mine = true;
				if (size === undefined) continue;
				if (wanted !== size) continue;
				// Rex names the width `columns`.
				await control.call("com.superlogical.terminal.resize", {
					...ids,
					args: { columns: size.cols, rows: size.rows },
				});
				if (wanted !== size) continue;
				const now = await control.call<{ columns?: number; rows?: number }>("com.superlogical.terminal.size", ids);
				if (wanted !== size) continue;
				applied = size;
				if (
					typeof now.columns === "number" &&
					typeof now.rows === "number" &&
					(now.columns !== size.cols || now.rows !== size.rows)
				)
					send(socket, { t: "resize", cols: now.columns, rows: now.rows });
			}
		} finally {
			claiming = false;
		}
	};
	let stream: TerminalStream | undefined;
	/** snapshot: until Rex's first message; syncing: while the screen is read; live: output goes to the page. */
	let phase: "snapshot" | "syncing" | "live" = "snapshot";
	const drawScreen = async () => {
		const { content } = await control.call<{ content?: string }>("com.superlogical.terminal.format", {
			session_id: session,
			block_id: terminal,
			args: {
				format: "vt",
				max_bytes: 900_000,
				extra_cursor: true,
				extra_modes: true,
				extra_style: true,
				extra_palette: true,
				extra_scrolling_region: true,
				extra_charsets: true,
			},
		});
		send(socket, { t: "init", vt: content ?? "" });
		phase = "live";
		keepScreen(control).catch(() => undefined);
	};
	data.on("message", (chunk: Buffer, binary: boolean) => {
		if (!binary) return;
		if (stream === undefined) {
			const welcome = readWelcome(chunk);
			if (welcome.kind !== "welcome") {
				send(socket, { t: "error", message: `Rex refused the terminal's stream (${JSON.stringify(welcome)})` });
				socket.close(CLOSE_FAILED, "refused");
				return;
			}
			stream = new TerminalStream(welcome.nonce);
			return;
		}
		for (const part of stream.feed(chunk)) {
			if (part.kind === "output") {
				// Output before the screen was read is part of what it shows.
				if (phase === "live" && socket.readyState === socket.OPEN) socket.send(part.bytes);
				continue;
			}
			const { message } = part;
			if (message.type === "resize") {
				const own = isOwnResize(message.owner, me);
				if (me !== undefined && typeof message.owner === "string" && !own) mine = false;
				if (!own && !claiming) send(socket, { t: "resize", cols: message.cols, rows: message.rows });
			} else if (message.type === "theme")
				send(socket, {
					t: "theme",
					foreground: message.foreground,
					background: message.background,
					cursor: message.cursor,
				});
			else if (message.type === "child_exited") send(socket, { t: "exit", code: message.exit_code });
			if (phase === "snapshot" && message.type === "resize") {
				// The snapshot ends right before Rex's first message.
				phase = "syncing";
				drawScreen().catch((error: unknown) => {
					send(socket, { t: "error", message: String((error as Error)?.message ?? error) });
					socket.close(CLOSE_FAILED, "failed");
				});
			}
		}
	});
	data.on("close", (code: number) => socket.close(code === 4000 ? CLOSE_GONE : CLOSE_FAILED, "closed"));

	socket.on("message", (raw: Buffer, binary: boolean) => {
		if (binary) return;
		let asked: { t?: unknown; d?: unknown; cols?: unknown; rows?: unknown };
		try {
			asked = JSON.parse(String(raw));
		} catch {
			return;
		}
		if (asked.t === "in" && typeof asked.d === "string" && asked.d.length <= 65_536) {
			// Typing here takes the terminal back from another client.
			if (!mine) {
				reclaim = true;
				claim().catch((error: unknown) => reportError("agent launcher: a terminal was not claimed", error));
			}
			control
				.call("com.superlogical.terminal.input", { ...ids, args: { parts: [{ text: asked.d }] } })
				.catch(() => undefined);
		} else if (asked.t === "size" && isSize(asked.cols) && isSize(asked.rows)) {
			wanted = { cols: asked.cols, rows: asked.rows };
			applied = undefined;
			claim().catch((error: unknown) => reportError("agent launcher: a terminal was not resized", error));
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

function isSize(value: unknown): value is number {
	return typeof value === "number" && Number.isInteger(value) && value >= 2 && value <= 1000;
}

function send(socket: WebSocketHandle, message: Record<string, unknown>): void {
	if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
}
