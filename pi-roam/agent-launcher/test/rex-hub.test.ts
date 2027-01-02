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
		if (method === "session.own_block")
			return { blocks: [{ block_id: ROW_A.terminal, owner: "client:pi-view" }] };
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
		if (method === "session.own_block")
			return { blocks: [{ block_id: ROW_A.terminal, owner: "client:pi-view" }] };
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

	// Unsubscribe (simulating switching away or mobile backgrounding)
	h1.unsubscribe();
	await flush();
	const callsBeforeReturn = ctrl.calls.length;

	// Re-subscribe at same size: ZERO new data sockets, ZERO session.attach, ZERO own_block, ZERO resize!
	const rec2 = makeRecorder();
	const h2 = hub.subscribe(ROW_A, rec2.sub, { cols: 120, rows: 40 });
	await flush();

	assert.equal(sockets.length, 1, "must reuse warm data socket");
	assert.equal(rec2.log.themes.length, 1, "cached theme replayed at 0ms");
	assert.equal(rec2.log.inits.length, 1);
	const newCalls = ctrl.calls.slice(callsBeforeReturn).map((c) => c.method);
	assert.deepEqual(newCalls, ["com.superlogical.terminal.format"]);

	// Another client (Mobile Rex) takes ownership and shrinks to 48x44!
	ctrl.emitEvent({
		event: "block_owner_changed",
		payload: { block_id: ROW_A.terminal, owner: "client:iphone" },
	});
	ds.emit("message", apc({ type: "resize", cols: 48, rows: 44, owner: "client:iphone" }), true);
	await flush();
	assert.deepEqual(rec2.log.resizes, [{ cols: 48, rows: 44 }]);

	// User looks back at Pi Roam -> resize(120, 40) reclaims from mobile in 1 pipelined round-trip!
	const beforeReclaim = ctrl.calls.length;
	h2.resize(120, 40, true);
	await flush();
	const reclaimCalls = ctrl.calls.slice(beforeReclaim).map((c) => c.method);
	assert.deepEqual(reclaimCalls, ["session.own_block", "com.superlogical.terminal.resize"]);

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
	assert.equal(rec.log.histories[0], "CLEAN_TAIL_LINE_1\nLIVE_BOTTOM");

	// Block closed event immediately notifies subscribers as gone.
	ctrl.emitEvent({ event: "block_closed", payload: { block_id: ROW_A.terminal } });
	assert.equal(rec.log.errors.length, 1);
	assert.equal(rec.log.errors[0]?.gone, true);

	h.unsubscribe();
	hub.dispose();
});
