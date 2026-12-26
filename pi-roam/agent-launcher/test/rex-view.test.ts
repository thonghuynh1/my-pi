import assert from "node:assert/strict";
import { it } from "node:test";
import { isLaidOut, isOwnResize, restoredScroll } from "../viewport.ts";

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
