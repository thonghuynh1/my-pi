import assert from "node:assert/strict";
import { it } from "node:test";
import {
	decodeMuxBinary,
	encodeMuxBinary,
	isCellPx,
	isChannelId,
	isTerminalSize,
	MUX_BINARY_HEADER_BYTES,
	reconnectDelayMs,
} from "../mux-protocol.ts";

it("encodes and decodes multiplexed binary frames with 4-byte uint32LE channel prefix", () => {
	const payload = Buffer.from("hello \x1b[32mworld\x1b[0m", "utf8");
	const frame = encodeMuxBinary(42, payload);
	assert.equal(frame.byteLength, MUX_BINARY_HEADER_BYTES + payload.byteLength);

	const decoded = decodeMuxBinary(frame);
	assert.ok(decoded !== undefined);
	assert.equal(decoded.ch, 42);
	assert.equal(Buffer.from(decoded.bytes).toString("utf8"), "hello \x1b[32mworld\x1b[0m");

	// Also decodes from raw ArrayBuffer (browser WebSocket `binaryType = "arraybuffer"`).
	const ab = new ArrayBuffer(frame.byteLength);
	new Uint8Array(ab).set(frame);
	const fromAb = decodeMuxBinary(ab);
	assert.equal(fromAb?.ch, 42);
	assert.equal(Buffer.from(fromAb?.bytes ?? []).toString("utf8"), "hello \x1b[32mworld\x1b[0m");
});

it("handles high uint32 channel IDs and rejects empty or truncated binary frames", () => {
	const highCh = 0xffff_fffe;
	const frame = encodeMuxBinary(highCh, new Uint8Array([0x41]));
	const decoded = decodeMuxBinary(frame);
	assert.equal(decoded?.ch, highCh);
	assert.deepEqual(Array.from(decoded?.bytes ?? []), [0x41]);

	assert.equal(decodeMuxBinary(new Uint8Array(0)), undefined);
	assert.equal(decodeMuxBinary(new Uint8Array(4)), undefined);
});

it("uses fast exponential reconnect backoff starting at 50ms and capping at 1500ms", () => {
	assert.equal(reconnectDelayMs(0), 50);
	assert.equal(reconnectDelayMs(1), 200);
	assert.equal(reconnectDelayMs(2), 500);
	assert.equal(reconnectDelayMs(3), 1000);
	assert.equal(reconnectDelayMs(4), 1500);
	assert.equal(reconnectDelayMs(20), 1500);
});

it("validates terminal dimensions and channel IDs", () => {
	assert.equal(isTerminalSize(139), true);
	assert.equal(isTerminalSize(2), true);
	assert.equal(isTerminalSize(1), false);
	assert.equal(isTerminalSize(1001), false);
	assert.equal(isTerminalSize(46.5), false);
	assert.equal(isTerminalSize("80"), false);

	assert.equal(isChannelId(1), true);
	assert.equal(isChannelId(0), false);
	assert.equal(isChannelId(-1), false);
	assert.equal(isChannelId(1.5), false);

	assert.equal(isCellPx(9), true);
	assert.equal(isCellPx(19), true);
	assert.equal(isCellPx(0), false);
	assert.equal(isCellPx(300), false);
	assert.equal(isCellPx(9.5), false);
});
