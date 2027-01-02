export const DEFAULT_FONT_SIZE = 14;
export const MIN_USER_FONT_SIZE = 9;
export const MAX_USER_FONT_SIZE = 22;
/** Trailing debounce for continuous drag/sidebar-animation resizes so ConPTY & inline TUIs (agy) reflow once at settle. */
export const RESIZE_DEBOUNCE_MS = 120;
/** Snapshots at or below this size (~7-11 KB active screens) parse in one atomic `ESC c + vt` frame with zero blank flash. */
export const INLINE_ATOMIC_VT_MAX_BYTES = 32_768;

/** Whether a bulk VT write is large enough (e.g. 200 KB scrollback history) to hide the canvas until scroll settles. */
export function shouldHideDuringBulkWrite(vtLength: number): boolean {
	return vtLength > INLINE_ATOMIC_VT_MAX_BYTES;
}

/**
 * Picks a consistent starting DOM `scrollTop` for smooth wheel scrolling.
 * If DOM `scrollTop` is stale (for example `0` right after reparenting or `history` write while xterm is at `baseY`),
 * derives the pixel position from xterm's authoritative `viewportY / baseY` ratio so the first wheel tick never jumps.
 */
export function wheelStartScrollTop(
	domScrollTop: number,
	maxScroll: number,
	viewportY: number,
	baseY: number,
	rowHeight: number,
): number {
	if (maxScroll <= 0 || baseY <= 0) return Math.max(0, Math.min(maxScroll, domScrollTop));
	const clamped = Math.max(0, Math.min(maxScroll, domScrollTop));
	const expected = Math.round((Math.max(0, Math.min(baseY, viewportY)) / baseY) * maxScroll);
	const tolerance = Math.max(4, rowHeight * 2);
	return Math.abs(clamped - expected) > tolerance ? expected : clamped;
}

const MOUSE_TRACKING_MODES = new Set([1000, 1002, 1003]);
const WHEEL_LINE_MODE = 1;
const WHEEL_PAGE_MODE = 2;

/** Converts a DOM `WheelEvent` delta into pixels for the terminal viewport. */
export function wheelPixels(deltaY: number, deltaMode: number, rowHeight: number, rows: number): number {
	if (deltaMode === WHEEL_LINE_MODE) return deltaY * rowHeight;
	if (deltaMode === WHEEL_PAGE_MODE) return deltaY * rowHeight * rows;
	return deltaY;
}

/** Advances a smooth scroll position toward `target` using frame-rate-independent exponential decay. */
export function smoothStep(current: number, target: number, dtMs: number, tauMs = 55): number {
	const diff = target - current;
	if (Math.abs(diff) < 0.5) return target;
	const dt = Math.max(0, Math.min(dtMs, 100));
	const next = current + diff * (1 - Math.exp(-dt / tauMs));
	return Math.abs(target - next) < 0.5 ? target : next;
}

/** Clamps a user-chosen terminal font size to the supported range. */
export function clampFontSize(size: number): number {
	if (!Number.isFinite(size)) return DEFAULT_FONT_SIZE;
	return Math.max(MIN_USER_FONT_SIZE, Math.min(MAX_USER_FONT_SIZE, Math.round(size)));
}

/** Filters DECSET private mode params so mouse-tracking modes do not block plain drag-to-select. */
export function filterMouseModes(params: readonly number[]): {
	readonly swallow: boolean;
	readonly keep: readonly number[];
} {
	const hasMouse = params.some((code) => MOUSE_TRACKING_MODES.has(code));
	if (!hasMouse) return { swallow: false, keep: params };
	return { swallow: true, keep: params.filter((code) => !MOUSE_TRACKING_MODES.has(code)) };
}

/** Whether a terminal box has real layout dimensions; hidden (`display: none`) or detached boxes measure `0x0`. */
export function isLaidOut(box: { readonly clientWidth: number; readonly clientHeight: number }): boolean {
	return box.clientWidth > 0 && box.clientHeight > 0;
}

/** Target buffer line and DOM `scrollTop` to restore after a terminal was hidden or detached. */
export function restoredScroll(
	baseY: number,
	linesAboveBottom: number,
	scrollHeight: number,
	clientHeight: number,
): { readonly line: number; readonly scrollTop: number; readonly atBottom: boolean } {
	const atBottom = linesAboveBottom <= 0 || baseY <= 0;
	const line = atBottom ? baseY : Math.max(0, baseY - linesAboveBottom);
	const maxScroll = Math.max(0, scrollHeight - clientHeight);
	const scrollTop = atBottom ? maxScroll : Math.round((line / baseY) * maxScroll);
	return { line, scrollTop, atBottom };
}

/** Whether scrolling down or reaching the bottom of the DOM track should force-snap xterm to `baseY`. */
export function shouldSnapToBottom(
	scrollTop: number,
	maxScroll: number,
	deltaY: number,
	viewportY: number,
	baseY: number,
): boolean {
	if (viewportY >= baseY || deltaY < 0) return false;
	return maxScroll <= 0 || scrollTop >= maxScroll - 2;
}

/** Whether a Rex `resize` event is this view's own echo rather than another client taking ownership. */
export function isOwnResize(owner: unknown, me: string | undefined): boolean {
	return me !== undefined && typeof owner === "string" && owner === me;
}

/** Whether wheeling up at the top of a fast active-only terminal should automatically fetch scrollback history. */
export function shouldAutoLoadHistory(
	hasFullHistory: boolean,
	loadingHistory: boolean,
	deltaY: number,
	viewportY: number,
): boolean {
	return !hasFullHistory && !loadingHistory && deltaY < 0 && viewportY <= 0;
}

/** Computes integer character cell pixel dimensions from the rendered xterm screen box and cell grid. */
export function measureCellPx(
	screenRect: { readonly width: number; readonly height: number } | undefined,
	cols: number,
	rows: number,
): { readonly cellWidthPx: number; readonly cellHeightPx: number } | undefined {
	if (screenRect === undefined || cols <= 0 || rows <= 0 || screenRect.width <= 0 || screenRect.height <= 0) {
		return undefined;
	}
	const cellWidthPx = Math.max(1, Math.min(256, Math.round(screenRect.width / cols)));
	const cellHeightPx = Math.max(1, Math.min(256, Math.round(screenRect.height / rows)));
	return { cellWidthPx, cellHeightPx };
}
