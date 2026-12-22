// A project's tile: its letter follows the name, its colour the id alone.
import assert from "node:assert/strict";
import { it } from "node:test";
import { tileOf } from "../tile.ts";

it("takes the name's first letter, upper case, and a whole one", () => {
	assert.equal(tileOf("a", "my-pi").letter, "M");
	assert.equal(tileOf("a", "  éclair").letter, "É");
	assert.equal(tileOf("a", "🐋 orca").letter, "🐋");
	assert.equal(tileOf("a", "").letter, "?");
});

it("keeps the colour on a rename, within the six there are", () => {
	const colors = Array.from({ length: 200 }, (_, n) => tileOf(`place-${n}`, "x").color);
	assert.equal(tileOf("place-1", "other").color, colors[1]);
	assert.deepEqual([...new Set(colors)].sort(), [0, 1, 2, 3, 4, 5]);
});
