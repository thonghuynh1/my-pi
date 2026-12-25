// The Rex terminal stream: the handshake's bytes, and output told apart from Rex's own messages however it is cut.
import assert from "node:assert/strict";
import { it } from "node:test";
import { helloOf, readWelcome, type StreamPart, TerminalStream } from "../stream.ts";

const NONCE = "12912083003924832730";
const apc = (nonce: string, json: string) => `\x1b_rex1;${nonce};${json}\x1b\\`;
const bytes = (text: string) => Buffer.from(text, "utf8");
const outputOf = (parts: readonly StreamPart[]) =>
	Buffer.concat(parts.flatMap((part) => (part.kind === "output" ? [part.bytes] : []))).toString("utf8");
const messagesOf = (parts: readonly StreamPart[]) =>
	parts.flatMap((part) => (part.kind === "message" ? [part.message] : []));

it("makes a HELLO of a ticket", () => {
	const ticket = Buffer.alloc(16, 7).toString("base64url");
	const hello = helloOf(ticket);
	assert.equal(hello.length, 17);
	assert.equal(hello[0], 0x01);
	assert.equal(hello[16], 7);
	assert.throws(() => helloOf("short"));
});

it("reads a WELCOME's nonce and a REJECT's reason", () => {
	const welcome = Buffer.alloc(32);
	welcome[0] = 0x81;
	welcome.writeBigUInt64LE(BigInt(NONCE), 24);
	assert.deepEqual(readWelcome(welcome), { kind: "welcome", nonce: NONCE });
	assert.deepEqual(readWelcome(Buffer.from([0x82, 0x01])), { kind: "reject", reason: 1 });
	assert.deepEqual(readWelcome(Buffer.from([0x81, 0x00])), { kind: "malformed" });
});

it("tells Rex's messages from the program's output", () => {
	const stream = new TerminalStream(NONCE);
	const parts = stream.feed(bytes(`snapshot${apc(NONCE, '{"type":"resize","cols":80,"rows":24}')}hello`));
	assert.equal(outputOf(parts), "snapshothello");
	assert.deepEqual(messagesOf(parts), [{ type: "resize", cols: 80, rows: 24 }]);
});

it("keeps a look-alike with another nonce as output", () => {
	const fake = apc("1", '{"type":"child_exited","exit_code":0}');
	const parts = new TerminalStream(NONCE).feed(bytes(`a${fake}b`));
	assert.deepEqual(messagesOf(parts), []);
	assert.equal(outputOf(parts), `a${fake}b`);
});

it("joins a message and a UTF-8 character cut between chunks", () => {
	const whole = bytes(`→ start ${apc(NONCE, '{"type":"theme","foreground":"d8dee9"}')}é end`);
	for (let cut = 1; cut < whole.length; cut += 1) {
		const stream = new TerminalStream(NONCE);
		const parts = [...stream.feed(whole.subarray(0, cut)), ...stream.feed(whole.subarray(cut))];
		assert.equal(outputOf(parts), "→ start é end", `cut at ${cut}`);
		assert.deepEqual(messagesOf(parts), [{ type: "theme", foreground: "d8dee9" }], `cut at ${cut}`);
	}
});

it("skips a message that isn't JSON", () => {
	const parts = new TerminalStream(NONCE).feed(bytes(`x${apc(NONCE, "not json")}y`));
	assert.deepEqual(messagesOf(parts), []);
	assert.equal(outputOf(parts).startsWith("x"), true);
});
