export const DEFAULT_FONT_SIZE = 13;
export const MIN_USER_FONT_SIZE = 9;
export const MAX_USER_FONT_SIZE = 22;

const MOUSE_TRACKING_MODES = new Set([1000, 1002, 1003]);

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

/** Whether a Rex `resize` event is this view's own echo rather than another client taking ownership. */
export function isOwnResize(owner: unknown, me: string | undefined): boolean {
	return me !== undefined && typeof owner === "string" && owner === me;
}
