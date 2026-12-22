// A file's bytes as the editor's text and back, losing nothing: its byte order mark and its line ends are kept, and a
// file that isn't UTF-8 isn't edited at all. The editor's lines end at `\n`; a file whose every line ends at `\r\n` is
// given back so, one that mixes both keeps each `\r` as a character of its line.

/** The most bytes the editor takes: what Pi's own text viewer shows. */
export const TEXT_MAX = 1024 * 1024;

/** A file's text as the editor holds it, and what its bytes need besides. */
export type FileText = { readonly text: string; readonly bom: boolean; readonly crlf: boolean };

/** `bytes` as text; `undefined` past `TEXT_MAX`, not UTF-8, or holding a NUL (a binary file). */
export function decoded(bytes: Uint8Array): FileText | undefined {
	if (bytes.length > TEXT_MAX) return undefined;
	let raw: string;
	try {
		raw = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
	} catch {
		return undefined;
	}
	if (raw.includes("\0")) return undefined;
	const bom = raw.startsWith("\uFEFF");
	const whole = bom ? raw.slice(1) : raw;
	const crlf = whole.includes("\r\n") && !/\r(?!\n)|(?<!\r)\n/.test(whole);
	return { text: crlf ? whole.replaceAll("\r\n", "\n") : whole, bom, crlf };
}

/** The bytes of `text` with `shape`'s mark and line ends. */
export function encoded(text: string, shape: Omit<FileText, "text">): Uint8Array<ArrayBuffer> {
	const lines = shape.crlf ? text.replaceAll("\n", "\r\n") : text;
	return new TextEncoder().encode(shape.bom ? `\uFEFF${lines}` : lines);
}

/** Whether two files hold the same bytes. */
export function sameText(a: FileText, b: FileText): boolean {
	return a.text === b.text && a.bom === b.bom && a.crlf === b.crlf;
}
