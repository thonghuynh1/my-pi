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
	shouldAutoLoadHistory,
	shouldSnapToBottom,
	smoothStep,
	wheelPixels,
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

it("converts wheel deltas across pixel, line, and page modes and eases smoothly toward target", () => {
	assert.equal(wheelPixels(120, 0, 16, 40), 120);
	assert.equal(wheelPixels(3, 1, 16, 40), 48);
	assert.equal(wheelPixels(1, 2, 16, 40), 640);
	const mid = smoothStep(0, 100, 16, 55);
	assert.ok(mid > 15 && mid < 35);
	assert.equal(smoothStep(99.7, 100, 16, 55), 100);
});

it("snaps xterm to bottom when the DOM scrollbar reaches maxScroll while viewportY lags behind baseY", () => {
	assert.equal(shouldSnapToBottom(4320, 4320, 120, 280, 288), true);
	assert.equal(shouldSnapToBottom(4319, 4320, 0, 285, 288), true);
	assert.equal(shouldSnapToBottom(0, 0, 120, 10, 15), true);
	assert.equal(shouldSnapToBottom(4320, 4320, -120, 280, 288), false);
	assert.equal(shouldSnapToBottom(2000, 4320, 120, 280, 288), false);
	assert.equal(shouldSnapToBottom(4320, 4320, 120, 288, 288), false);
});

it("auto-loads scrollback history only when wheeling up at the top of a fast partial-init terminal", () => {
	assert.equal(shouldAutoLoadHistory(false, false, -120, 0), true);
	assert.equal(shouldAutoLoadHistory(true, false, -120, 0), false);
	assert.equal(shouldAutoLoadHistory(false, true, -120, 0), false);
	assert.equal(shouldAutoLoadHistory(false, false, 120, 0), false);
	assert.equal(shouldAutoLoadHistory(false, false, -120, 5), false);
});

it("computes integer character cell pixel metrics and guards zero/invalid rects", async () => {
	const { measureCellPx } = await import("../viewport.ts");
	assert.deepEqual(measureCellPx({ width: 963, height: 874 }, 107, 46), { cellWidthPx: 9, cellHeightPx: 19 });
	assert.equal(measureCellPx(undefined, 107, 46), undefined);
	assert.equal(measureCellPx({ width: 0, height: 800 }, 107, 46), undefined);
	assert.equal(measureCellPx({ width: 963, height: 874 }, 0, 46), undefined);
});

it("keeps small active snapshots inline-atomic and hides canvas only for large scrollback snapshots", async () => {
	const { shouldHideDuringBulkWrite, INLINE_ATOMIC_VT_MAX_BYTES } = await import("../viewport.ts");
	assert.equal(shouldHideDuringBulkWrite(0), false);
	assert.equal(shouldHideDuringBulkWrite(9_279), false);
	assert.equal(shouldHideDuringBulkWrite(INLINE_ATOMIC_VT_MAX_BYTES), false);
	assert.equal(shouldHideDuringBulkWrite(INLINE_ATOMIC_VT_MAX_BYTES + 1), true);
	assert.equal(shouldHideDuringBulkWrite(200_000), true);
});

it("recovers stale DOM scrollTop from xterm viewportY/baseY on first wheel tick without jumping to top", async () => {
	const { wheelStartScrollTop } = await import("../viewport.ts");
	// Stale DOM scrollTop=0 right after reparent/history write while xterm is at bottom (line 877/900):
	assert.equal(wheelStartScrollTop(0, 18_000, 877, 900, 20), 17_540);
	// Normal in-sync DOM scrollTop within 2 rows of expected stays untouched (preserves sub-row smooth position):
	assert.equal(wheelStartScrollTop(17_525, 18_000, 877, 900, 20), 17_525);
	// At real top (viewportY=0, domScrollTop=0) stays at 0:
	assert.equal(wheelStartScrollTop(0, 18_000, 0, 900, 20), 0);
});
