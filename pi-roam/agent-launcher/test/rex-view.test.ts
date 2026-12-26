import assert from "node:assert/strict";
import { it } from "node:test";
import {
	clampFontSize,
	DEFAULT_FONT_SIZE,
	filterMouseModes,
	isLaidOut,
	isOwnResize,
	MAX_USER_FONT_SIZE,
	MIN_USER_FONT_SIZE,
	restoredScroll,
} from "../viewport.ts";

it("treats hidden or zero-sized containers as not laid out", () => {
	assert.equal(isLaidOut({ clientWidth: 0, clientHeight: 0 }), false);
	assert.equal(isLaidOut({ clientWidth: 0, clientHeight: 800 }), false);
	assert.equal(isLaidOut({ clientWidth: 1100, clientHeight: 0 }), false);
	assert.equal(isLaidOut({ clientWidth: 1100, clientHeight: 800 }), true);
});

it("restores bottom scroll when following live output, and keeps the user's offset when scrolled up", () => {
	assert.deepEqual(restoredScroll(288, 0, 5145, 825), { line: 288, scrollTop: 4320, atBottom: true });
	assert.deepEqual(restoredScroll(0, 0, 825, 825), { line: 0, scrollTop: 0, atBottom: true });
	assert.deepEqual(restoredScroll(200, 50, 4800, 800), { line: 150, scrollTop: 3000, atBottom: false });
	assert.deepEqual(restoredScroll(20, 50, 1200, 800), { line: 0, scrollTop: 0, atBottom: false });
});

it("recognizes only this view's own resize echoes, leaving initial snapshots and other owners through", () => {
	assert.equal(isOwnResize("client-1", "client-1"), true);
	assert.equal(isOwnResize("client-2", "client-1"), false);
	assert.equal(isOwnResize(undefined, "client-1"), false);
	assert.equal(isOwnResize("client-1", undefined), false);
});

it("clamps user font sizes within bounds and falls back to default for non-finite inputs", () => {
	assert.equal(clampFontSize(4), MIN_USER_FONT_SIZE);
	assert.equal(clampFontSize(40), MAX_USER_FONT_SIZE);
	assert.equal(clampFontSize(15.6), 16);
	assert.equal(clampFontSize(Number.NaN), DEFAULT_FONT_SIZE);
});

it("filters mouse-tracking DECSET modes while preserving non-mouse modes like bracketed paste", () => {
	assert.deepEqual(filterMouseModes([2004]), { swallow: false, keep: [2004] });
	assert.deepEqual(filterMouseModes([1000]), { swallow: true, keep: [] });
	assert.deepEqual(filterMouseModes([1000, 1002, 2004]), { swallow: true, keep: [2004] });
});
