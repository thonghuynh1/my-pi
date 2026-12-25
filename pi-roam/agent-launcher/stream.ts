// A Rex terminal's data stream (`rex.data.terminal.v1`), as the server documents it at `GET /llms.txt`: a HELLO with the
// ticket, a WELCOME with the channel's nonce, then the terminal's bytes with Rex's own messages among them, each an APC
// sequence `ESC _ rex1;<nonce>;<json> ESC \`. One that carries another nonce was printed by a program, and stays output.

/** What the WELCOME or a REJECT says. */
export type Welcome =
	| { readonly kind: "welcome"; readonly nonce: string }
	| { readonly kind: "reject"; readonly reason: number }
	| { readonly kind: "malformed" };

/** A message of Rex's own: `resize`, `theme`, `child_exited`, or a newer one to skip. */
export type RexMessage = { readonly type: string } & Readonly<Record<string, unknown>>;

/** A piece of the stream: the program's output, or a message of Rex's. */
export type StreamPart =
	| { readonly kind: "output"; readonly bytes: Uint8Array }
	| { readonly kind: "message"; readonly message: RexMessage };

const APC = "\x1b_rex1;";
const END = "\x1b\\";

/** The HELLO that opens a data connection with `ticket` (base64url, as `data.connect` answers it). */
export function helloOf(ticket: string): Uint8Array {
	const bytes = Buffer.from(ticket, "base64url");
	if (bytes.length !== 16) throw new Error("agent launcher: a Rex ticket is 16 bytes");
	return Buffer.concat([Buffer.from([0x01]), bytes]);
}

/** Reads the server's answer to a HELLO. */
export function readWelcome(message: Uint8Array): Welcome {
	if (message[0] === 0x82 && message.length >= 2) return { kind: "reject", reason: message[1] ?? 0 };
	if (message[0] !== 0x81 || message.length !== 32) return { kind: "malformed" };
	const view = new DataView(message.buffer, message.byteOffset, message.byteLength);
	return { kind: "welcome", nonce: view.getBigUint64(24, true).toString() };
}

/**
 * Splits the stream after the WELCOME into output and Rex's messages. Bytes are carried as latin1 text, one character a
 * byte, so a UTF-8 sequence cut between two chunks comes out whole.
 */
export class TerminalStream {
	readonly #nonce: string;
	#carry = "";

	constructor(nonce: string) {
		this.#nonce = nonce;
	}

	/** The parts of `chunk`, in order; a message cut at the chunk's end waits for the next one. */
	feed(chunk: Uint8Array): StreamPart[] {
		const parts: StreamPart[] = [];
		const output = (text: string) => {
			if (text !== "") parts.push({ kind: "output", bytes: Buffer.from(text, "latin1") });
		};
		let text = this.#carry + Buffer.from(chunk).toString("latin1");
		this.#carry = "";
		for (;;) {
			const start = text.indexOf(APC);
			if (start < 0) {
				const kept = partialAt(text);
				output(text.slice(0, text.length - kept));
				this.#carry = text.slice(text.length - kept);
				break;
			}
			output(text.slice(0, start));
			const end = text.indexOf(END, start);
			if (end < 0) {
				this.#carry = text.slice(start);
				break;
			}
			const body = text.slice(start + APC.length, end);
			const semicolon = body.indexOf(";");
			const message =
				semicolon < 0 || body.slice(0, semicolon) !== this.#nonce ? undefined : parse(body.slice(semicolon + 1));
			if (message === undefined) output(text.slice(start, end + END.length));
			else parts.push({ kind: "message", message });
			text = text.slice(end + END.length);
		}
		return parts;
	}
}

/** How many characters at the end of `text` could begin a message. */
function partialAt(text: string): number {
	for (let length = Math.min(APC.length - 1, text.length); length > 0; length -= 1)
		if (APC.startsWith(text.slice(-length))) return length;
	return 0;
}

/** A message's JSON (UTF-8 carried as latin1), or nothing where it isn't one. */
function parse(latin1: string): RexMessage | undefined {
	try {
		const value: unknown = JSON.parse(Buffer.from(latin1, "latin1").toString("utf8"));
		if (typeof value === "object" && value !== null && typeof (value as { type?: unknown }).type === "string")
			return value as RexMessage;
	} catch {
		// Not JSON: skipped, as an unknown message is.
	}
	return undefined;
}
