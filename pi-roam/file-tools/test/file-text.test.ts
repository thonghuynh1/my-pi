// A file read and saved untouched has the bytes it had; what isn't text isn't opened.
import assert from "node:assert/strict";
import { it } from "node:test";
import { decoded, encoded, sameText, TEXT_MAX } from "../file-text.ts";
import { relativePath } from "../relative-path.ts";

const bytes = (text: string) => new TextEncoder().encode(text);

it("gives every file back byte for byte", () => {
	for (const text of [
		"",
		"a",
		"a\nb\n",
		"a\r\nb\r\n",
		"\uFEFFa\r\nb",
		"mixed\r\nends\nhere\r",
		"é 🐋\n",
		"\r\n",
		"\n\r\n",
	]) {
		const read = decoded(bytes(text));
		assert.ok(read, JSON.stringify(text));
		// As the editor holds it: lines, joined again.
		assert.deepEqual(encoded(read.text.split("\n").join("\n"), read), bytes(text), JSON.stringify(text));
	}
});

it("ends a new line as the file's lines end", () => {
	const read = decoded(bytes("a\r\nb"))!;
	assert.equal(read.text, "a\nb");
	assert.deepEqual(encoded(`${read.text}\nc`, read), bytes("a\r\nb\r\nc"));
});

it("opens neither binary, nor other encodings, nor what is too large", () => {
	assert.equal(decoded(Uint8Array.of(0x66, 0xe9, 0x66)), undefined);
	assert.equal(decoded(bytes("a\0b")), undefined);
	assert.equal(decoded(new Uint8Array(TEXT_MAX + 1).fill(97)), undefined);
});

it("tells a change of line ends alone", () => {
	assert.equal(sameText(decoded(bytes("a\nb"))!, decoded(bytes("a\r\nb"))!), false);
});

it("says a path from a folder in the machine's spelling", () => {
	assert.equal(relativePath("C:\\work\\pi", "C:\\work\\pi\\src\\a.ts"), "src\\a.ts");
	assert.equal(relativePath("/work", "/work/src/a.ts"), "src/a.ts");
	assert.equal(relativePath("/work", "/other/a.ts"), undefined);
	assert.equal(relativePath("/work", "/work"), undefined);
});
