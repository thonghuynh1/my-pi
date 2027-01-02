// Shared binary and JSON wire protocol for the multiplexed Rex terminal WebSocket (`/x/tp.agent-launcher/mux`).
// Binary frames carry raw terminal output prefixed with a 4-byte little-endian uint32 channel ID (`ch`), so a single
// browser WebSocket serves any number of live Rex terminals with zero per-terminal RPC or WebSocket handshake latency.

export type MuxClientMessage =
	| {
			readonly t: "sub";
			readonly ch: number;
			readonly terminal: string;
			readonly cols?: number;
			readonly rows?: number;
			readonly cellWidthPx?: number;
			readonly cellHeightPx?: number;
	  }
	| { readonly t: "unsub"; readonly ch: number }
	| { readonly t: "in"; readonly ch: number; readonly d: string }
	| {
			readonly t: "size";
			readonly ch: number;
			readonly cols: number;
			readonly rows: number;
			readonly cellWidthPx?: number;
			readonly cellHeightPx?: number;
			readonly claim?: boolean;
	  }
	| { readonly t: "disown"; readonly ch?: number }
	| { readonly t: "history"; readonly ch: number };

export type MuxServerMessage =
	| { readonly t: "preview"; readonly ch: number; readonly vt: string }
	| {
			readonly t: "init";
			readonly ch: number;
			readonly vt: string;
			readonly partial?: boolean;
			readonly cols?: number;
			readonly rows?: number;
	  }
	| { readonly t: "sync"; readonly ch: number; readonly vt: string }
	| { readonly t: "history"; readonly ch: number; readonly vt: string }
	| { readonly t: "resize"; readonly ch: number; readonly cols: number; readonly rows: number }
	| {
			readonly t: "theme";
			readonly ch: number;
			readonly foreground?: unknown;
			readonly background?: unknown;
			readonly cursor?: unknown;
			readonly palette?: unknown;
	  }
	| { readonly t: "exit"; readonly ch: number; readonly code?: number }
	| { readonly t: "error"; readonly ch: number; readonly message: string; readonly gone?: boolean };

/** Header size for multiplexed binary terminal output frames (`uint32LE` channel id). */
export const MUX_BINARY_HEADER_BYTES = 4;

/** Encodes a terminal output chunk for channel `ch` into a single binary WebSocket frame. */
export function encodeMuxBinary(ch: number, bytes: Uint8Array): Uint8Array {
	const frame = new Uint8Array(MUX_BINARY_HEADER_BYTES + bytes.byteLength);
	const view = new DataView(frame.buffer, frame.byteOffset, MUX_BINARY_HEADER_BYTES);
	view.setUint32(0, ch >>> 0, true);
	frame.set(bytes, MUX_BINARY_HEADER_BYTES);
	return frame;
}

/** Decodes a multiplexed binary WebSocket frame into `{ ch, bytes }` without copying the payload bytes. */
export function decodeMuxBinary(
	data: ArrayBuffer | Uint8Array,
): { readonly ch: number; readonly bytes: Uint8Array } | undefined {
	const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
	if (bytes.byteLength <= MUX_BINARY_HEADER_BYTES) return undefined;
	const view = new DataView(bytes.buffer, bytes.byteOffset, MUX_BINARY_HEADER_BYTES);
	const ch = view.getUint32(0, true);
	return { ch, bytes: bytes.subarray(MUX_BINARY_HEADER_BYTES) };
}

const BACKOFF_MS = [50, 200, 500, 1000, 1500] as const;

/** Fast exponential reconnect backoff: starts at 50ms for instant mobile/background resume, capping at 1500ms. */
export function reconnectDelayMs(attempt: number): number {
	const index = Math.max(0, Math.min(BACKOFF_MS.length - 1, Math.floor(attempt)));
	return BACKOFF_MS[index] ?? 1500;
}

/** Validates terminal dimensions sent over the wire. */
export function isTerminalSize(value: unknown): value is number {
	return typeof value === "number" && Number.isInteger(value) && value >= 2 && value <= 1000;
}

/** Validates character cell pixel dimensions (`cell_width_px` / `cell_height_px`). */
export function isCellPx(value: unknown): value is number {
	return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 256;
}

/** Validates a positive uint32 channel identifier. */
export function isChannelId(value: unknown): value is number {
	return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 0xffff_ffff;
}
