import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { it } from "node:test";
import {
	type HubControl,
	type HubDataSocket,
	type HubEvent,
	type HubRow,
	RexTerminalHubCore,
	type TerminalSubscriber,
	type ThemeSnapshot,
} from "../core/rex-hub.ts";

const NONCE = "12912083003924832730";
const apc = (json: object) => Buffer.from(`\x1b_rex1;${NONCE};${JSON.stringify(json)}\x1b\\`, "utf8");

function makeWelcome(): Buffer {
	const buf = Buffer.alloc(32);
	buf[0] = 0x81;
	buf.writeBigUInt64LE(BigInt(NONCE), 24);
	return buf;
}

class FakeDataSocket extends EventEmitter implements HubDataSocket {
	readonly OPEN = 1;
	readonly CONNECTING = 0;
	readyState = 0;
	readonly sent: Uint8Array[] = [];
	closedCode: number | undefined;

	openNow(): void {
		this.readyState = this.OPEN;
		this.emit("open");
	}
	send(data: Uint8Array): void {
		this.sent.push(data);
	}
	close(code = 1000): void {
		this.readyState = 3;
		this.closedCode = code;
		this.emit("close", code);
	}
}

class FakeControl implements HubControl {
	readonly clientId: string;
	closed = false;
	readonly calls: { method: string; payload: Record<string, unknown> }[] = [];
	readonly #eventListeners = new Set<(event: HubEvent) => void>();
	readonly #closeListeners = new Set<() => void>();
	readonly #handler: (method: string, payload: Record<string, unknown>) => unknown;

	constructor(clientId: string, handler: (method: string, payload: Record<string, unknown>) => unknown) {
		this.clientId = clientId;
		this.#handler = handler;
	}

	async call<T = Record<string, unknown>>(method: string, payload: Record<string, unknown> = {}): Promise<T> {
		this.calls.push({ method, payload });
		return (await this.#handler(method, payload)) as T;
	}
	emitEvent(evt: HubEvent): void {
		for (const fn of this.#eventListeners) fn(evt);
	}
	onEvent(listener: (event: HubEvent) => void): () => void {
		this.#eventListeners.add(listener);
		return () => this.#eventListeners.delete(listener);
	}
	onClose(listener: () => void): () => void {
		this.#closeListeners.add(listener);
		return () => this.#closeListeners.delete(listener);
	}
	close(): void {
		if (this.closed) return;
		this.closed = true;
		for (const fn of this.#closeListeners) fn();
	}
}

function makeRecorder() {
	const log: {
		previews: string[];
		inits: { vt: string; partial: boolean; cols?: number; rows?: number }[];
		syncs: string[];
		histories: string[];
		outputs: string[];
		resizes: { cols: number; rows: number }[];
		themes: ThemeSnapshot[];
		exits: (number | undefined)[];
		errors: { message: string; gone?: boolean }[];
	} = {
		previews: [],
		inits: [],
		syncs: [],
		histories: [],
		outputs: [],
		resizes: [],
		themes: [],
		exits: [],
		errors: [],
	};
	const sub: TerminalSubscriber = {
		onPreview: (vt) => log.previews.push(vt),
		onInit: (vt, meta) => log.inits.push({ vt, ...meta }),
		onSync: (vt) => log.syncs.push(vt),
		onHistory: (vt) => log.histories.push(vt),
		onOutput: (bytes) => log.outputs.push(Buffer.from(bytes).toString("utf8")),
		onResize: (cols, rows) => log.resizes.push({ cols, rows }),
		onTheme: (theme) => log.themes.push(theme),
		onExit: (code) => log.exits.push(code),
		onError: (message, gone) => log.errors.push({ message, ...(gone ? { gone } : {}) }),
	};
	return { log, sub };
}

const ROW_A: HubRow = {
	terminal: "block:01a2aaaa-0000-7000-8000-000000000001",
	session: "session:01a20000-0000-7000-8000-000000000001",
	place: "Pi agents",
	name: "Antigravity 2",
};

const ROW_B: HubRow = {
	terminal: "block:01a2bbbb-0000-7000-8000-000000000002",
	session: "session:01a20000-0000-7000-8000-000000000001",
	place: "Pi agents",
	name: "Antigravity 4",
};

const TICKET = Buffer.alloc(16, 3).toString("base64url");

async function flush(): Promise<void> {
	for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

it("delivers instant active-only init BEFORE Ghostty snapshot finishes, and skips sync when unchanged", async () => {
	const activeScreen = "LIVE_ACTIVE_FRAME_1";
	let controlOpens = 0;
	const sockets: FakeDataSocket[] = [];
	const ctrl = new FakeControl("client:pi-view", (method, payload) => {
		if (method === "session.attach") return {};
		if (method === "session.own_block") return { blocks: [{ block_id: ROW_A.terminal, owner: "client:pi-view" }] };
		if (method === "com.superlogical.terminal.resize") return {};
		if (method === "data.connect") return { ticket: TICKET };
		if (method === "com.superlogical.terminal.format") {
			const args = payload.args as { area?: unknown };
			assert.ok(args.area !== undefined, "initial format must request active area only, never full 900KB");
			return { content: activeScreen };
		}
		return {};
	});

	const hub = new RexTerminalHubCore({
		openControl: async () => {
			controlOpens += 1;
			return ctrl;
		},
		openDataSocket: () => {
			const s = new FakeDataSocket();
			sockets.push(s);
			return s;
		},
		loadScreen: async () => undefined,
		saveScreen: async () => undefined,
		resizeSettleMs: 0,
		floodStageMs: 0,
	});

	const rec = makeRecorder();
	const handle = hub.subscribe(ROW_A, rec.sub, { cols: 139, rows: 46 });
	await flush();

	// Instant active-only init already arrived BEFORE the data socket even opened!
	assert.equal(controlOpens, 1);
	assert.equal(rec.log.inits.length, 1);
	assert.equal(rec.log.inits[0]?.vt, "LIVE_ACTIVE_FRAME_1");
	assert.equal(rec.log.inits[0]?.partial, true);
	// Ownership + resize were pipelined BEFORE formatting!
	const methods = ctrl.calls.map((c) => c.method);
	assert.ok(methods.indexOf("session.own_block") < methods.indexOf("com.superlogical.terminal.format"));
	assert.ok(methods.indexOf("com.superlogical.terminal.resize") < methods.indexOf("com.superlogical.terminal.format"));
	// Never calls redundant `terminal.size`.
	assert.equal(methods.includes("com.superlogical.terminal.size"), false);

	// Now finish the background Ghostty snapshot with NO screen change -> zero flicker (no `sync`)!
	assert.equal(sockets.length, 1);
	const ds = sockets[0];
	assert.ok(ds !== undefined);
	ds.openNow();
	await flush();
	ds.emit("message", makeWelcome(), true);
	ds.emit("message", Buffer.from("ghostty-binary-snapshot-bytes"), true);
	ds.emit("message", apc({ type: "resize", cols: 139, rows: 46, owner: "client:pi-view" }), true);
	ds.emit("message", Buffer.from("AFTER_LIVE"), true);
	await new Promise((resolve) => setTimeout(resolve, 20));
	await flush();

	assert.equal(rec.log.syncs.length, 0);
	assert.deepEqual(rec.log.outputs, ["AFTER_LIVE"]);
	// Own resize echo is suppressed.
	assert.equal(rec.log.resizes.length, 0);

	handle.unsubscribe();
	hub.dispose();
});

it("sends diff sync when active screen changed during cold Ghostty snapshot", async () => {
	let activeScreen = "FRAME_AT_T0";
	const sockets: FakeDataSocket[] = [];
	const ctrl = new FakeControl("client:pi-view", (method) => {
		if (method === "data.connect") return { ticket: TICKET };
		if (method === "com.superlogical.terminal.format") return { content: activeScreen };
		return {};
	});

	const hub = new RexTerminalHubCore({
		openControl: async () => ctrl,
		openDataSocket: () => {
			const s = new FakeDataSocket();
			sockets.push(s);
			return s;
		},
	});

	const rec = makeRecorder();
	const handle = hub.subscribe(ROW_A, rec.sub);
	await flush();
	assert.equal(rec.log.inits[0]?.vt, "FRAME_AT_T0");

	// Screen changed while Ghostty snapshot was in flight!
	activeScreen = "FRAME_AT_T400";
	const ds = sockets[0];
	assert.ok(ds !== undefined);
	ds.openNow();
	await flush();
	ds.emit("message", makeWelcome(), true);
	ds.emit("message", apc({ type: "resize", cols: 120, rows: 40, owner: "client:pi-view" }), true);
	await flush();

	assert.deepEqual(rec.log.syncs, ["FRAME_AT_T400"]);

	handle.unsubscribe();
	hub.dispose();
});

it("reuses warm channel across reconnects with ZERO new data sockets and ZERO redundant resize RPCs", async () => {
	const sockets: FakeDataSocket[] = [];
	const ctrl = new FakeControl("client:pi-view", (method) => {
		if (method === "session.own_block") return { blocks: [{ block_id: ROW_A.terminal, owner: "client:pi-view" }] };
		if (method === "data.connect") return { ticket: TICKET };
		if (method === "com.superlogical.terminal.format") return { content: "SCREEN_OK" };
		return {};
	});

	const hub = new RexTerminalHubCore({
		openControl: async () => ctrl,
		openDataSocket: () => {
			const s = new FakeDataSocket();
			sockets.push(s);
			return s;
		},
		loadScreen: async () => undefined,
		saveScreen: async () => undefined,
		resizeSettleMs: 0,
	});

	const rec1 = makeRecorder();
	const h1 = hub.subscribe(ROW_A, rec1.sub, { cols: 120, rows: 40 });
	await flush();
	const ds = sockets[0];
	assert.ok(ds !== undefined);
	ds.openNow();
	await flush();
	ds.emit("message", makeWelcome(), true);
	ds.emit("message", apc({ type: "resize", cols: 120, rows: 40, owner: "client:pi-view" }), true);
	ds.emit("message", apc({ type: "theme", background: "#111111", foreground: "#eeeeee" }), true);
	await flush();

	// 2nd viewer attaches while channel is already owned at exact size: ZERO new data sockets, ZERO own_block/resize RPCs!
	const callsBeforeSecond = ctrl.calls.length;
	const recSame = makeRecorder();
	const hSame = hub.subscribe(ROW_A, recSame.sub, { cols: 120, rows: 40 });
	await flush();
	assert.equal(sockets.length, 1, "must reuse warm data socket");
	assert.equal(recSame.log.themes.length, 1, "cached theme replayed at 0ms");
	assert.deepEqual(
		ctrl.calls.slice(callsBeforeSecond).map((c) => c.method),
		["com.superlogical.terminal.format"],
	);

	// Unsubscribing ALL viewers keeps ownership warm so background Rex Desktop does not bounce width & trigger agy floods!
	const beforeLastUnsub = ctrl.calls.length;
	hSame.unsubscribe();
	h1.unsubscribe();
	await flush();
	assert.equal(
		ctrl.calls.slice(beforeLastUnsub).some((c) => c.method === "session.disown_block"),
		false,
		"must not auto-disown on transient unsubscribe while background Rex Desktop may be attached",
	);

	// Re-subscribe after unsubscribe: reuses warm data socket AND skips own_block/resize when size is unchanged!
	const beforeResub = ctrl.calls.length;
	const rec2 = makeRecorder();
	const h2 = hub.subscribe(ROW_A, rec2.sub, { cols: 120, rows: 40 });
	await flush();

	assert.equal(sockets.length, 1, "must reuse warm data socket across unsubscribe/re-subscribe");
	assert.equal(rec2.log.themes.length, 1, "cached theme replayed at 0ms");
	assert.equal(rec2.log.inits.length, 1);
	assert.deepEqual(
		ctrl.calls.slice(beforeResub).map((c) => c.method),
		["com.superlogical.terminal.format"],
	);

	// Another client (Mobile Rex) takes ownership and shrinks to 48x44!
	ctrl.emitEvent({
		event: "block_owner_changed",
		payload: { block_id: ROW_A.terminal, owner: "client:iphone" },
	});
	ds.emit("message", apc({ type: "resize", cols: 48, rows: 44, owner: "client:iphone" }), true);
	await flush();
	assert.deepEqual(rec2.log.resizes, [{ cols: 48, rows: 44 }]);

	// User looks back at Pi Roam -> resize(120, 40) reclaims from mobile in 1 pipelined round-trip with cell pixels!
	const beforeReclaim = ctrl.calls.length;
	h2.resize({ cols: 120, rows: 40, cellWidthPx: 8, cellHeightPx: 18 }, true);
	await flush();
	const reclaimCalls = ctrl.calls.slice(beforeReclaim);
	assert.deepEqual(
		reclaimCalls.map((c) => c.method),
		["session.own_block", "com.superlogical.terminal.resize"],
	);
	assert.deepEqual((reclaimCalls[1]?.payload as { args?: unknown }).args, {
		columns: 120,
		rows: 40,
		cell_width_px: 8,
		cell_height_px: 18,
	});

	// Window blur / switching to Rex Desktop -> disown releases ownership immediately!
	const beforeDisown = ctrl.calls.length;
	h2.disown();
	await flush();
	assert.deepEqual(
		ctrl.calls.slice(beforeDisown).map((c) => c.method),
		["session.disown_block"],
	);

	h2.unsubscribe();
	hub.dispose();
});

it("reads TAIL scrollback via blob_read when full terminal.format is truncated, and background warm() never steals ownership", async () => {
	const sockets: FakeDataSocket[] = [];
	const ctrl = new FakeControl("client:pi-view", (method, payload) => {
		if (method === "data.connect") return { ticket: TICKET };
		if (method === "com.superlogical.terminal.format") {
			const args = payload.args as { area?: unknown };
			if (args.area !== undefined) return { content: "ACTIVE" };
			// Simulate truncated 900 KB terminal (like Antigravity 2)
			return { content: "OLD_HEAD_TRUNCATED", id: 77, total: 900_000 };
		}
		if (method === "com.superlogical.terminal.blob_read") {
			const args = payload.args as { id: number; offset: number };
			assert.equal(args.id, 77);
			assert.equal(args.offset, 700_000);
			return { data: "partial_esc_cut\nCLEAN_TAIL_LINE_1\nLIVE_BOTTOM", eof: true };
		}
		return {};
	});

	const hub = new RexTerminalHubCore({
		openControl: async () => ctrl,
		openDataSocket: () => {
			const s = new FakeDataSocket();
			sockets.push(s);
			return s;
		},
		loadScreen: async () => undefined,
		saveScreen: async () => undefined,
		prewarmStaggerMs: 0,
	});

	// Background warm MUST be passive read-only (never calls own_block or resize!)
	hub.warm([ROW_A, ROW_B]);
	await flush();
	assert.equal(sockets.length, 2);
	assert.equal(
		ctrl.calls.some((c) => c.method === "session.own_block" || c.method === "com.superlogical.terminal.resize"),
		false,
	);
	// Only 1 `session.attach` even though ROW_A and ROW_B share the same session!
	assert.equal(ctrl.calls.filter((c) => c.method === "session.attach").length, 1);

	const rec = makeRecorder();
	const h = hub.subscribe(ROW_A, rec.sub);
	await flush();
	h.requestHistory();
	await flush();

	assert.equal(rec.log.histories.length, 1);
	assert.equal(rec.log.histories[0], "\x1b[0mCLEAN_TAIL_LINE_1\nLIVE_BOTTOM");

	// Block closed event immediately notifies subscribers as gone.
	ctrl.emitEvent({ event: "block_closed", payload: { block_id: ROW_A.terminal } });
	assert.equal(rec.log.errors.length, 1);
	assert.equal(rec.log.errors[0]?.gone, true);

	h.unsubscribe();
	hub.dispose();
});

it("never leaks live onOutput bytes before onInit while claim/resize is in flight", async () => {
	const sockets: FakeDataSocket[] = [];
	let releaseFormat!: () => void;
	const formatGate = new Promise<void>((resolve) => {
		releaseFormat = resolve;
	});
	let gateNextFormat = false;
	const ctrl = new FakeControl("client:pi-view", async (method) => {
		if (method === "session.own_block") return { blocks: [{ block_id: ROW_A.terminal, owner: "client:pi-view" }] };
		if (method === "data.connect") return { ticket: TICKET };
		if (method === "com.superlogical.terminal.format") {
			if (gateNextFormat) {
				gateNextFormat = false;
				await formatGate;
			}
			return { content: "ACTIVE" };
		}
		return {};
	});

	const hub = new RexTerminalHubCore({
		openControl: async () => ctrl,
		openDataSocket: () => {
			const s = new FakeDataSocket();
			sockets.push(s);
			return s;
		},
		resizeSettleMs: 0,
		floodStageMs: 0,
	});

	// First viewer brings channel to "live"
	const rec1 = makeRecorder();
	const h1 = hub.subscribe(ROW_A, rec1.sub, { cols: 178, rows: 51 });
	await flush();
	const ds = sockets[0];
	assert.ok(ds !== undefined);
	ds.openNow();
	await flush();
	ds.emit("message", makeWelcome(), true);
	ds.emit("message", apc({ type: "resize", cols: 178, rows: 51, owner: "client:pi-view" }), true);
	await flush();

	// Second viewer subscribes while format is paused; ConPTY emits resize burst BEFORE onInit!
	gateNextFormat = true;
	const rec2 = makeRecorder();
	const h2 = hub.subscribe(ROW_A, rec2.sub, { cols: 107, rows: 46 });
	await flush();
	ds.emit("message", Buffer.from("CONPTY_RESIZE_BURST_BEFORE_INIT"), true);
	await flush();
	// rec2 MUST NOT have received pre-init output!
	assert.deepEqual(rec2.log.outputs, []);

	// Now release format -> rec2 gets clean onInit, then subsequent live bytes flow!
	releaseFormat();
	await flush();
	assert.equal(rec2.log.inits.length, 1);
	ds.emit("message", Buffer.from("LIVE_AFTER_INIT"), true);
	await new Promise((resolve) => setTimeout(resolve, 20));
	assert.deepEqual(rec2.log.outputs, ["LIVE_AFTER_INIT"]);

	h1.unsubscribe();
	h2.unsubscribe();
	hub.dispose();
});

it("absorbs post-resize agy history flood (>16 KB) on the server and reconciles with one clean sync", async () => {
	const sockets: FakeDataSocket[] = [];
	let screen = "INITIAL_SCREEN";
	const ctrl = new FakeControl("client:pi-view", (method) => {
		if (method === "session.own_block") return { blocks: [{ block_id: ROW_A.terminal, owner: "client:pi-view" }] };
		if (method === "data.connect") return { ticket: TICKET };
		if (method === "com.superlogical.terminal.format") return { content: screen };
		return {};
	});

	const hub = new RexTerminalHubCore({
		openControl: async () => ctrl,
		openDataSocket: () => {
			const s = new FakeDataSocket();
			sockets.push(s);
			return s;
		},
		resizeSettleMs: 0,
		floodThresholdBytes: 100,
		floodStageMs: 25,
		floodQuietMs: 30,
		floodMaxMuteMs: 500,
	});

	const rec = makeRecorder();
	const h = hub.subscribe(ROW_A, rec.sub, { cols: 107, rows: 46 });
	await flush();
	const ds = sockets[0];
	assert.ok(ds !== undefined);
	ds.openNow();
	await flush();
	ds.emit("message", makeWelcome(), true);
	ds.emit("message", apc({ type: "resize", cols: 107, rows: 46, owner: "client:pi-view" }), true);
	await flush();

	// Simulate agy re-dumping 100 KB of conversation history right after resize (starting with a small 20B chunk)!
	screen = "SETTLED_CLEAN_ACTIVE_SCREEN";
	ds.emit("message", Buffer.from("FIRST_SMALL_CHUNK\n"), true);
	for (let i = 0; i < 20; i += 1) {
		ds.emit("message", Buffer.from(`line-${i}-`.repeat(200) + "\n"), true);
	}
	// ZERO flood bytes (not even the first 20B chunk!) should have leaked to xterm!
	assert.equal(rec.log.outputs.length, 0);

	// Wait for floodQuietMs (30ms) -> server reconciles with ONE clean `sync`!
	await new Promise((resolve) => setTimeout(resolve, 80));
	assert.deepEqual(rec.log.syncs, ["SETTLED_CLEAN_ACTIVE_SCREEN"]);

	// Subsequent normal live output resumes immediately!
	ds.emit("message", Buffer.from("LIVE_TYPING"), true);
	assert.deepEqual(rec.log.outputs, ["LIVE_TYPING"]);

	h.unsubscribe();
	hub.dispose();
});

it("never opens a duplicate /api/data socket when subscribe() races with warm() mid-Ghostty-snapshot (prevents REJECT reason 2)", async () => {
	const sockets: FakeDataSocket[] = [];
	let dataConnectCalls = 0;
	const ctrl = new FakeControl("client:pi-view", (method) => {
		if (method === "data.connect") {
			dataConnectCalls += 1;
			return { ticket: TICKET };
		}
		if (method === "com.superlogical.terminal.format") return { content: "ACTIVE_OK" };
		return {};
	});

	const hub = new RexTerminalHubCore({
		openControl: async () => ctrl,
		openDataSocket: () => {
			const s = new FakeDataSocket();
			sockets.push(s);
			return s;
		},
		prewarmStaggerMs: 0,
		resizeSettleMs: 0,
	});

	// 1. warm() starts opening the stream and sends HELLO, but Ghostty snapshot hasn't sent `resize` yet!
	hub.warm([ROW_A]);
	await flush();
	assert.equal(sockets.length, 1);
	sockets[0]?.openNow();
	await flush();
	sockets[0]?.emit("message", makeWelcome(), true);
	await flush();

	// 2. User clicks the terminal WHILE Ghostty snapshot is still streaming (`phase === "connecting"`)!
	const rec = makeRecorder();
	const h = hub.subscribe(ROW_A, rec.sub);
	await flush();

	// MUST NOT open a 2nd `/api/data` socket or call `data.connect` twice (which caused Rex REJECT reason 2)!
	assert.equal(sockets.length, 1);
	assert.equal(dataConnectCalls, 1);
	assert.equal(rec.log.inits.length, 1);
	assert.equal(rec.log.errors.length, 0);

	h.unsubscribe();
	hub.dispose();
});

it("absorbs ESC[3J full-history re-dump + late wave across pauses while keeping 0ms typing after settle", async () => {
	const sockets: FakeDataSocket[] = [];
	let screen = "INITIAL";
	const ctrl = new FakeControl("client:pi-view", (method) => {
		if (method === "session.own_block") return { blocks: [{ block_id: ROW_A.terminal, owner: "client:pi-view" }] };
		if (method === "data.connect") return { ticket: TICKET };
		if (method === "com.superlogical.terminal.format") return { content: screen };
		return {};
	});

	const hub = new RexTerminalHubCore({
		openControl: async () => ctrl,
		openDataSocket: () => {
			const s = new FakeDataSocket();
			sockets.push(s);
			return s;
		},
		resizeSettleMs: 0,
		floodThresholdBytes: 500,
		floodStageMs: 20,
		floodQuietMs: 30,
		floodMaxMuteMs: 500,
	});

	const rec = makeRecorder();
	const h = hub.subscribe(ROW_A, rec.sub, { cols: 120, rows: 46, cellWidthPx: 8, cellHeightPx: 20 });
	await flush();
	const ds = sockets[0];
	assert.ok(ds !== undefined);
	ds.openNow();
	await flush();
	ds.emit("message", makeWelcome(), true);
	ds.emit(
		"message",
		apc({ type: "resize", cols: 120, rows: 46, cell_width_px: 8, cell_height_px: 20, owner: "client:pi-view" }),
		true,
	);
	await flush();

	// Trigger a real grid resize and emit a small ESC[3J clear-scrollback header (well under 500B threshold!).
	h.resize({ cols: 100, rows: 46, cellWidthPx: 8, cellHeightPx: 20 }, true);
	await flush();
	screen = "SETTLED_AFTER_3J";
	ds.emit("message", Buffer.from("\x1b[2J\x1b[3J\x1b[HSMALL_HEADER"), true);
	// Must mute immediately on ESC[3J without leaking even the 25-byte header!
	await new Promise((resolve) => setTimeout(resolve, 15));
	assert.deepEqual(rec.log.outputs, []);

	// Wait for quiet settle -> clean sync!
	await new Promise((resolve) => setTimeout(resolve, 60));
	assert.deepEqual(rec.log.syncs, ["SETTLED_AFTER_3J"]);

	// Small live typing passes through at 0ms immediately after settle!
	ds.emit("message", Buffer.from("KEY"), true);
	assert.deepEqual(rec.log.outputs, ["KEY"]);

	// A sudden late >threshold wave during the trailing guard still re-mutes cleanly!
	screen = "SETTLED_AFTER_LATE_WAVE";
	ds.emit("message", Buffer.from("X".repeat(600)), true);
	assert.deepEqual(rec.log.outputs, ["KEY"]);
	await new Promise((resolve) => setTimeout(resolve, 60));
	assert.deepEqual(rec.log.syncs, ["SETTLED_AFTER_3J", "SETTLED_AFTER_LATE_WAVE"]);

	h.unsubscribe();
	hub.dispose();
});

it("ignores stale pre-claim Ghostty snapshot resize and skips terminal.resize when prewarmed dims + cellPx match", async () => {
	const sockets: FakeDataSocket[] = [];
	const ctrl = new FakeControl("client:pi-view", (method, payload) => {
		if (method === "session.own_block") {
			const ids = (payload.block_ids as string[] | undefined) ?? [ROW_A.terminal];
			return { blocks: ids.map((block_id) => ({ block_id, owner: "client:pi-view" })) };
		}
		if (method === "data.connect") return { ticket: TICKET };
		if (method === "com.superlogical.terminal.format") return { content: "ACTIVE" };
		return {};
	});

	const hub = new RexTerminalHubCore({
		openControl: async () => ctrl,
		openDataSocket: () => {
			const s = new FakeDataSocket();
			sockets.push(s);
			return s;
		},
		prewarmStaggerMs: 0,
		resizeSettleMs: 0,
	});

	// 1. Prewarmed channel receives exact 120x46 (8x20) owned by Rex Desktop.
	hub.warm([ROW_A]);
	await flush();
	const ds = sockets[0];
	assert.ok(ds !== undefined);
	ds.openNow();
	await flush();
	ds.emit("message", makeWelcome(), true);
	ds.emit(
		"message",
		apc({ type: "resize", cols: 120, rows: 46, cell_width_px: 8, cell_height_px: 20, owner: "client:rex-win32" }),
		true,
	);
	await flush();

	// Subscribe with matching 120x46 (8x20): must call session.own_block ONLY, ZERO terminal.resize RPCs!
	const beforeSub = ctrl.calls.length;
	const rec = makeRecorder();
	const h = hub.subscribe(ROW_A, rec.sub, { cols: 120, rows: 46, cellWidthPx: 8, cellHeightPx: 20 });
	await flush();
	const subMethods = ctrl.calls.slice(beforeSub).map((c) => c.method);
	assert.equal(subMethods.includes("session.own_block"), true);
	assert.equal(subMethods.includes("com.superlogical.terminal.resize"), false);

	// 2. Cold channel where subscribe claims & resizes BEFORE initial Ghostty snapshot arrives with stale owner.
	const recB = makeRecorder();
	const hB = hub.subscribe(ROW_B, recB.sub, { cols: 120, rows: 46, cellWidthPx: 8, cellHeightPx: 20 });
	await flush();
	const dsB = sockets[1];
	assert.ok(dsB !== undefined);
	dsB.openNow();
	await flush();
	dsB.emit("message", makeWelcome(), true);
	dsB.emit("message", apc({ type: "resize", cols: 165, rows: 51, owner: "client:rex-win32" }), true);
	await flush();
	assert.deepEqual(recB.log.resizes, [], "stale pre-claim Ghostty snapshot must not poison theirs");

	h.unsubscribe();
	hB.unsubscribe();
	hub.dispose();
});

it("drains blob_read to EOF when JSON escaping splits the tail across chunks so bottom lines are never cut off", async () => {
	const sockets: FakeDataSocket[] = [];
	const blobCalls: { offset: number; max_bytes: number }[] = [];
	const part1 = "partial_cut\nLINE_MIDDLE\n";
	const part2 = "LINE_BOTTOM\n> PROMPT_END";
	const total = 700_000 + Buffer.byteLength(part1, "utf8") + Buffer.byteLength(part2, "utf8");
	const ctrl = new FakeControl("client:pi-view", (method, payload) => {
		if (method === "data.connect") return { ticket: TICKET };
		if (method === "com.superlogical.terminal.format") {
			const args = payload.args as { area?: unknown };
			if (args.area !== undefined) return { content: "ACTIVE" };
			return { content: "HEAD_TRUNCATED", id: 99, total, eof: false };
		}
		if (method === "com.superlogical.terminal.blob_read") {
			const args = payload.args as { id: number; offset: number; max_bytes: number };
			blobCalls.push({ offset: args.offset, max_bytes: args.max_bytes });
			if (blobCalls.length === 1) return { data: part1, eof: false };
			return { data: part2, eof: true };
		}
		return {};
	});

	const hub = new RexTerminalHubCore({
		openControl: async () => ctrl,
		openDataSocket: () => {
			const s = new FakeDataSocket();
			sockets.push(s);
			return s;
		},
		resizeSettleMs: 0,
	});

	const rec = makeRecorder();
	const h = hub.subscribe(ROW_A, rec.sub);
	await flush();
	h.requestHistory();
	await flush();

	assert.equal(blobCalls.length, 2, "must loop blob_read until eof === true");
	assert.equal(blobCalls[1]?.offset, (blobCalls[0]?.offset ?? 0) + Buffer.byteLength(part1, "utf8"));
	assert.equal(rec.log.histories[0], "\x1b[0mLINE_MIDDLE\nLINE_BOTTOM\n> PROMPT_END");

	h.unsubscribe();
	hub.dispose();
});

it("waits for an active resize flood to settle before formatting history so ESC[3J never returns a blank 1-line screen", async () => {
	const sockets: FakeDataSocket[] = [];
	let fullScreen = "MID_FLOOD_BLANK_1_LINE";
	const ctrl = new FakeControl("client:pi-view", (method, payload) => {
		if (method === "session.own_block") return { blocks: [{ block_id: ROW_A.terminal, owner: "client:pi-view" }] };
		if (method === "data.connect") return { ticket: TICKET };
		if (method === "com.superlogical.terminal.format") {
			const args = payload.args as { area?: unknown };
			return { content: args.area !== undefined ? "ACTIVE" : fullScreen };
		}
		return {};
	});

	const hub = new RexTerminalHubCore({
		openControl: async () => ctrl,
		openDataSocket: () => {
			const s = new FakeDataSocket();
			sockets.push(s);
			return s;
		},
		resizeSettleMs: 0,
		floodThresholdBytes: 500,
		floodStageMs: 15,
		floodQuietMs: 35,
		floodMaxMuteMs: 500,
	});

	const rec = makeRecorder();
	const h = hub.subscribe(ROW_A, rec.sub, { cols: 147, rows: 46 });
	await flush();
	const ds = sockets[0];
	assert.ok(ds !== undefined);
	ds.openNow();
	await flush();
	ds.emit("message", makeWelcome(), true);
	ds.emit("message", apc({ type: "resize", cols: 147, rows: 46, owner: "client:pi-view" }), true);
	await flush();

	// Trigger a resize flood (ESC[3J wipes scrollback mid-redraw) and immediately request history!
	h.resize({ cols: 141, rows: 46 }, true);
	await flush();
	ds.emit("message", Buffer.from("\x1b[2J\x1b[3J\x1b[Hesc to cancel"), true);
	h.requestHistory();
	await new Promise((resolve) => setTimeout(resolve, 15));
	assert.equal(rec.log.histories.length, 0, "must wait while floodMuted instead of sending mid-flood 1-line screen");

	// Now flood settles with full history intact!
	fullScreen = "FULL_SETTLED_SCROLLBACK\n> PROMPT";
	await new Promise((resolve) => setTimeout(resolve, 60));
	assert.deepEqual(rec.log.histories, ["FULL_SETTLED_SCROLLBACK\n> PROMPT"]);

	h.unsubscribe();
	hub.dispose();
});
