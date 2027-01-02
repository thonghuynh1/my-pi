// A Rex terminal on the page: xterm.js fed by the shared multiplexed socket (`rex-mux-client.ts` -> `attach.ts` ->
// `rex-hub.ts`), sized to its box.
//
// Fast-path optimizations:
// - Single persistent multiplexed WebSocket per page (0 RPCs & 0 WS handshakes per terminal switch; cached 1h token).
// - Global once-per-page font readiness (0ms font wait after the first terminal opens).
// - Initial `{ cols, rows }` sent in the `sub` frame so Rex claims & resizes BEFORE formatting `init` (eliminates
//   48-col mobile-to-desktop double render).
// - Zero-churn in-session tab switches: keeps `host` mounted in its hidden pane container so switching tabs in the same
//   session avoids DOM detach, WebGL texture atlas rebuilds, and redundant `size` RPCs.
// - Auto-reclaims from mobile Rex on `window.focus` / `visibilitychange` when `theirs` was set while away.
// - Active-screen-first `init` (~15ms) with automatic on-demand scrollback hydration when wheeling up at the top or
//   clicking History in the toolbar.

import { useAction, useHeld, useMessages } from "@earendil-works/pi-roam/v1/web";
import { FileLinkingContext } from "@earendil-works/pi-roam/v1/web/files";
import { usePaneShown } from "@earendil-works/pi-roam/v1/web/layout";
import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import { type ILink, Terminal } from "@xterm/xterm";
import { type MouseEvent as ReactMouseEvent, useContext, useEffect, useEffectEvent, useRef, useState } from "react";
import { copyText, keyAction } from "./clipboard.ts";
import { type RexTerminal, RexTerminals } from "./contract.ts";
import { SYMBOLS_FAMILY, SYMBOLS_FONT_PATH } from "./font-path.ts";
import styles from "./launcher.module.css";
import { findLinksInLine, labelForTarget, parseLinkTarget } from "./links.ts";
import { messages } from "./messages.ts";
import type { MuxServerMessage } from "./mux-protocol.ts";
import { type MuxSubscription, type MuxTerminalSize, type MuxUrlFetcher, rexMuxClient } from "./rex-mux-client.ts";
import { DEFAULT_THEME, resolveTheme } from "./theme.ts";
import {
	clampFontSize,
	DEFAULT_FONT_SIZE,
	filterMouseModes,
	isLaidOut,
	MAX_USER_FONT_SIZE,
	MIN_USER_FONT_SIZE,
	measureCellPx,
	RESIZE_DEBOUNCE_MS,
	restoredScroll,
	shouldAutoLoadHistory,
	shouldHideDuringBulkWrite,
	shouldSnapToBottom,
	smoothStep,
	wheelPixels,
	wheelStartScrollTop,
} from "./viewport.ts";
import { XTERM_CSS } from "./xterm-style.ts";

const NO_READ = [] as const;

let styled = false;

/**
 * Puts xterm's stylesheet on the page, once, as a constructed sheet: Pi's page allows no `<style>` element of a
 * plugin's (its CSP's `style-src` names its own files and one hash), and drops one without a word.
 */
function addStyle(): void {
	if (styled) return;
	styled = true;
	const sheet = new CSSStyleSheet();
	// xterm's box that measures glyph widths (each glyph 32 times) has no rule in its own stylesheet: hidden here, or it
	// shows as a row of repeated characters. Then the icons' font, for the private-use ranges only: every other
	// character keeps the monospace font.
	sheet.replaceSync(
		`${XTERM_CSS} .xterm .xterm-width-cache-measure-container { position: absolute; top: 0; left: -9999em; visibility: hidden; pointer-events: none; } .xterm .xterm-viewport { scrollbar-width: thin; scrollbar-color: rgba(148, 163, 184, 0.28) transparent; } .xterm .xterm-viewport::-webkit-scrollbar { width: 8px; } .xterm .xterm-viewport::-webkit-scrollbar-track { background: transparent; } .xterm .xterm-viewport::-webkit-scrollbar-thumb { background: rgba(148, 163, 184, 0.26); border-radius: 999px; border: 2px solid transparent; background-clip: padding-box; } .xterm .xterm-viewport::-webkit-scrollbar-thumb:hover { background: rgba(148, 163, 184, 0.45); border: 2px solid transparent; background-clip: padding-box; } @font-face { font-family: "${SYMBOLS_FAMILY}"; src: url("${SYMBOLS_FONT_PATH}") format("woff2"); font-display: block; unicode-range: U+23FB-23FE, U+2665, U+26A1, U+2B58, U+E000-F8FF, U+F0000-FFFFD; }`,
	);
	document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
}

/** Global once-per-page font gate so subsequent terminals never wait for `document.fonts.ready` again. */
let fontsLoadedGlobal = false;
let fontsPromiseGlobal: Promise<void> | undefined;

const FONT_LOAD_TIMEOUT_MS = 500;

function ensureFontsLoaded(): Promise<void> | undefined {
	if (fontsLoadedGlobal) return undefined;
	if (fontsPromiseGlobal === undefined) {
		const icons = document.fonts.load(`13px "${SYMBOLS_FAMILY}"`, "").catch(() => []);
		const timeout = new Promise<void>((resolve) => setTimeout(resolve, FONT_LOAD_TIMEOUT_MS));
		fontsPromiseGlobal = Promise.race([Promise.all([icons, document.fonts.ready]), timeout]).then(() => {
			fontsLoadedGlobal = true;
		});
	}
	return fontsPromiseGlobal;
}

const MIN_SCALED_FONT_SIZE = 7;
const FONT_SIZE_KEY = "tp.agent-launcher.fontSize";
const COPIED_MS = 1200;

function readFontSize(): number {
	try {
		const raw = localStorage.getItem(FONT_SIZE_KEY);
		if (raw !== null) return clampFontSize(Number(raw));
	} catch {
		// Storage unavailable.
	}
	return DEFAULT_FONT_SIZE;
}

function writeFontSize(size: number): void {
	try {
		localStorage.setItem(FONT_SIZE_KEY, String(size));
	} catch {
		// Storage unavailable.
	}
}

type Status =
	| { readonly kind: "connecting" }
	| { readonly kind: "live" }
	| { readonly kind: "said"; readonly text: string };

type UiState = {
	readonly scrolledUp: boolean;
	readonly hasSelection: boolean;
	readonly copied: boolean;
	readonly linkHint: string;
	readonly hasFullHistory: boolean;
	readonly loadingHistory: boolean;
};

const INITIAL_UI: UiState = {
	scrolledUp: false,
	hasSelection: false,
	copied: false,
	linkHint: "",
	hasFullHistory: true,
	loadingHistory: false,
};

/** Monospace first, then fonts that hold the icons programs print (Nerd Font symbols, then Windows' own). */
const FONTS = `"Cascadia Mono", "JetBrains Mono", Consolas, "${SYMBOLS_FAMILY}", "Symbols Nerd Font Mono", "Segoe UI Symbol", "Segoe UI Emoji", ui-monospace, monospace`;

/**
 * Leaves every query a program sends to Rex's own terminal, which answers it on the server: answered here too, the
 * page's answer would reach the program as typed input. Cursor position, device attributes and status, window size,
 * modes, the version, the Kitty keyboard flags, settings and termcap, and colors asked with `?`.
 */
function answerNothing(term: Terminal): void {
	const { parser } = term;
	const swallow = () => true;
	for (const id of [
		{ final: "c" },
		{ prefix: ">", final: "c" },
		{ prefix: "=", final: "c" },
		{ final: "n" },
		{ prefix: "?", final: "n" },
		{ final: "t" },
		{ intermediates: "$", final: "p" },
		{ prefix: "?", intermediates: "$", final: "p" },
		{ prefix: ">", final: "q" },
		{ prefix: "?", final: "u" },
	])
		parser.registerCsiHandler(id, swallow);
	parser.registerDcsHandler({ intermediates: "$", final: "q" }, swallow);
	parser.registerDcsHandler({ intermediates: "+", final: "q" }, swallow);
	// Keep xterm's palette and default colors owned by `resolveTheme()` so neither `?` queries nor light-mode OSC 4/10/11
	// sequences (e.g. from cached previews or a light Rex theme) can turn 256-color highlights white on a dark surface.
	for (const osc of [4, 10, 11, 12, 17, 19, 104, 110, 111, 112]) parser.registerOscHandler(osc, swallow);
	// Ignore terminal mouse-tracking DECSET modes so plain click-and-drag always highlights text without Shift.
	parser.registerCsiHandler({ prefix: "?", final: "h" }, (params) => {
		const codes = params.filter((value): value is number => typeof value === "number");
		const { swallow: blocked, keep } = filterMouseModes(codes);
		if (!blocked) return false;
		if (keep.length > 0) term.write(`\x1b[?${keep.join(";")}h`);
		return true;
	});
}

/**
 * How long a hidden view keeps its xterm + WebGL context alive in browser memory, and how many do.
 * Kept safely below Chromium's 16-context WebGL limit while server-side `RexTerminalHub` keeps 16 channels warm.
 */
const KEEP_MS = 10 * 60_000;
const KEEP_MAX = 8;

/** A terminal's view, kept while hidden. */
type Kept = {
	/** Where its status goes: the view showing it; nowhere while hidden. */
	report: (status: Status) => void;
	status: Status;
	reportUi: (ui: UiState) => void;
	ui: UiState;
	reportFontSize: (size: number) => void;
	/** Opens a Ctrl+clicked URL or file path from the terminal. */
	openLink: (raw: string, clientX: number, clientY: number) => void;
	hidden: boolean;
	show(box: HTMLDivElement): void;
	hide(): void;
	detachIfIn(box: HTMLDivElement | null): void;
	dispose(): void;
	setFontSize(size: number): void;
	jumpToBottom(): void;
	loadHistory(scrollUpAfter?: boolean): void;
	copySelection(): boolean;
	pasteClipboard(): void;
	interrupt(): void;
};

const kept = new Map<RexTerminal, Kept>();

export function RexTerminalView({ terminal }: { readonly terminal: RexTerminal }) {
	const { t } = useMessages(messages);
	const fileLinking = useContext(FileLinkingContext);
	const hold = useHeld(RexTerminals, {}, NO_READ);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const { overlap } = useAction(held);
	const shown = usePaneShown();
	const box = useRef<HTMLDivElement>(null);
	const [status, setStatus] = useState<Status>(() => kept.get(terminal)?.status ?? { kind: "connecting" });
	const [ui, setUi] = useState<UiState>(() => kept.get(terminal)?.ui ?? INITIAL_UI);
	const [fontSize, setFontSizeState] = useState<number>(readFontSize);

	const fetchMuxUrl = useEffectEvent<MuxUrlFetcher>(() =>
		held === undefined
			? Promise.resolve({ kind: "failed" as const, error: t("noTerminals") })
			: overlap((ctx) => held.plain.mux({}, ctx)),
	);

	const openLink = useEffectEvent((raw: string, clientX: number, clientY: number) => {
		const target = parseLinkTarget(raw);
		if (target === undefined) return;
		if (target.kind === "url") {
			// Anchored synthetic click inside the user's real `click` event avoids popup blockers in Edge/PWA windows.
			const link = document.createElement("a");
			link.href = target.url;
			link.target = "_blank";
			link.rel = "noopener noreferrer";
			link.click();
			return;
		}
		if (fileLinking === undefined) return;
		const anchor = document.createElement("div");
		anchor.style.position = "fixed";
		anchor.style.left = `${Math.round(clientX)}px`;
		anchor.style.top = `${Math.round(clientY)}px`;
		anchor.style.width = "1px";
		anchor.style.height = "1px";
		anchor.style.pointerEvents = "none";
		document.body.append(anchor);
		fileLinking.open(target.path, target.line, anchor);
		setTimeout(() => anchor.remove(), 15_000);
	});

	const ready = held !== undefined;

	// Detach `host` ONLY when this React component actually unmounts (session switch), never on in-session tab switch.
	useEffect(() => {
		return () => {
			kept.get(terminal)?.detachIfIn(box.current);
		};
	}, [terminal]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: a new terminal or pane visibility change updates the view; texts are read as they show.
	useEffect(() => {
		const element = box.current;
		if (!ready || !shown || element === null) return;
		rexMuxClient.setFetcher(fetchMuxUrl);
		const latestSize = readFontSize();
		setFontSizeState(latestSize);
		const known = kept.get(terminal);
		if (known !== undefined) {
			known.openLink = openLink;
			known.report = setStatus;
			known.reportUi = setUi;
			known.reportFontSize = setFontSizeState;
			known.setFontSize(latestSize);
			known.show(element);
			return () => known.hide();
		}
		addStyle();
		// The terminal lives in a host of its own, kept attached on in-session tab switches and reparented on session switches.
		const host = document.createElement("div");
		host.className = styles.rexHost ?? "";
		element.append(host);
		let baseFontSize = latestSize;
		const view: Kept = {
			report: setStatus,
			status: { kind: "connecting" },
			reportUi: setUi,
			ui: INITIAL_UI,
			reportFontSize: setFontSizeState,
			openLink,
			hidden: false,
			show,
			hide,
			detachIfIn,
			dispose,
			setFontSize,
			jumpToBottom,
			loadHistory,
			copySelection,
			pasteClipboard,
			interrupt,
		};
		kept.set(terminal, view);
		setStatus(view.status);
		setUi(view.ui);
		const say = (next: Status) => {
			view.status = next;
			view.report(next);
		};
		const updateUi = (patch: Partial<UiState>) => {
			const next: UiState = { ...view.ui, ...patch };
			if (
				next.scrolledUp === view.ui.scrolledUp &&
				next.hasSelection === view.ui.hasSelection &&
				next.copied === view.ui.copied &&
				next.linkHint === view.ui.linkHint &&
				next.hasFullHistory === view.ui.hasFullHistory &&
				next.loadingHistory === view.ui.loadingHistory
			)
				return;
			view.ui = next;
			view.reportUi(next);
		};
		let hoveredRaw: string | undefined;
		let activatedOnUp: { readonly raw: string; readonly at: number } | undefined;
		let ctrlDown: { readonly x: number; readonly y: number; readonly raw: string | undefined } | undefined;
		const showLinkHint = (raw: string) => {
			hoveredRaw = raw;
			const target = parseLinkTarget(raw);
			if (target === undefined) return;
			const mod = navigator.platform.toLowerCase().includes("mac") ? "⌘+click" : "Ctrl+click";
			updateUi({ linkHint: `${mod} · ${labelForTarget(target)}` });
		};
		const clearLinkHint = () => {
			hoveredRaw = undefined;
			updateUi({ linkHint: "" });
		};
		const activateLink = (event: MouseEvent, raw: string) => {
			if (!event.ctrlKey && !event.metaKey) return;
			event.preventDefault();
			activatedOnUp = { raw, at: Date.now() };
		};
		const term = new Terminal({
			cursorBlink: true,
			cursorStyle: "bar",
			cursorWidth: 2,
			fontFamily: FONTS,
			fontSize: baseFontSize,
			fontWeight: "400",
			fontWeightBold: "600",
			lineHeight: 1.06,
			scrollback: 10_000,
			theme: { ...DEFAULT_THEME },
			linkHandler: {
				allowNonHttpProtocols: true,
				activate: (event, text) => activateLink(event, text),
				hover: (_event, text) => showLinkHint(text),
				leave: clearLinkHint,
			},
		});
		const scanRowLinks = (bufferLineNumber: number) => {
			const buffer = term.buffer.active;
			const rowIndex = bufferLineNumber - 1;
			if (rowIndex < 0 || rowIndex >= buffer.length) return undefined;
			const minRow = Math.max(0, rowIndex - 6);
			const maxRow = Math.min(buffer.length - 1, rowIndex + 6);
			let first = rowIndex;
			while (first > minRow && buffer.getLine(first)?.isWrapped) first -= 1;
			let last = rowIndex;
			while (last < maxRow && buffer.getLine(last + 1)?.isWrapped) last += 1;
			const rows: { readonly y: number; readonly offset: number; readonly len: number }[] = [];
			let combined = "";
			for (let r = first; r <= last; r += 1) {
				const line = buffer.getLine(r);
				if (line === undefined) continue;
				const text = line.translateToString(r === last);
				rows.push({ y: r + 1, offset: combined.length, len: text.length });
				combined += text;
			}
			const matches = findLinksInLine(combined);
			if (matches.length === 0) return undefined;
			const posOf = (offset: number): { readonly x: number; readonly y: number } | undefined => {
				for (const row of rows) {
					if (offset >= row.offset && offset < row.offset + row.len) {
						return { x: offset - row.offset + 1, y: row.y };
					}
				}
				return undefined;
			};
			const resolved: {
				readonly range: {
					readonly start: { readonly x: number; readonly y: number };
					readonly end: { readonly x: number; readonly y: number };
				};
				readonly text: string;
			}[] = [];
			for (const match of matches) {
				const start = posOf(match.start);
				const end = posOf(match.end - 1);
				if (start === undefined || end === undefined) continue;
				if (start.y > bufferLineNumber || end.y < bufferLineNumber) continue;
				resolved.push({ range: { start, end }, text: match.text });
			}
			return resolved.length > 0 ? resolved : undefined;
		};
		const findLinkAtPoint = (clientX: number, clientY: number): string | undefined => {
			const screen = host.querySelector<HTMLElement>(".xterm-screen");
			if (screen === null || term.cols <= 0 || term.rows <= 0) return undefined;
			const rect = screen.getBoundingClientRect();
			if (rect.width <= 0 || rect.height <= 0) return undefined;
			const col = Math.floor(((clientX - rect.left) / rect.width) * term.cols) + 1;
			const vpRow = Math.floor(((clientY - rect.top) / rect.height) * term.rows);
			if (col < 1 || col > term.cols || vpRow < 0 || vpRow >= term.rows) return undefined;
			const lineNumber = term.buffer.active.viewportY + vpRow + 1;
			const found = scanRowLinks(lineNumber);
			if (found === undefined) return undefined;
			for (const item of found) {
				const { start, end } = item.range;
				const afterStart = lineNumber > start.y || (lineNumber === start.y && col >= start.x);
				const beforeEnd = lineNumber < end.y || (lineNumber === end.y && col <= end.x);
				if (afterStart && beforeEnd) return item.text;
			}
			return undefined;
		};
		const linkProvider = term.registerLinkProvider({
			provideLinks(bufferLineNumber, callback) {
				const resolved = scanRowLinks(bufferLineNumber);
				if (resolved === undefined) return callback(undefined);
				const links: ILink[] = resolved.map((item) => ({
					range: item.range,
					text: item.text,
					decorations: { pointerCursor: true, underline: true },
					activate: (event, text) => activateLink(event, text),
					hover: (_event, text) => showLinkHint(text),
					leave: clearLinkHint,
				}));
				callback(links);
			},
		});
		const syncSurface = (target: HTMLElement | null) => {
			const surface = target?.parentElement;
			const bg = term.options.theme?.background;
			if (surface !== null && surface !== undefined && bg !== undefined) surface.style.backgroundColor = bg;
		};
		syncSurface(element);
		answerNothing(term);

		let copiedTimer: ReturnType<typeof setTimeout> | undefined;
		let subscription: MuxSubscription | undefined;
		let stopped = false;
		let lastSent: { readonly cols: number; readonly rows: number } | undefined;
		let pendingScrollUpAfterHistory = false;

		function copySelection(): boolean {
			const text = term.getSelection();
			if (text === "") return false;
			void copyText(text);
			term.clearSelection();
			updateUi({ hasSelection: false, copied: true });
			clearTimeout(copiedTimer);
			copiedTimer = setTimeout(() => {
				copiedTimer = undefined;
				if (!stopped) updateUi({ copied: false });
			}, COPIED_MS);
			term.focus();
			return true;
		}
		function pasteClipboard(): void {
			navigator.clipboard
				?.readText()
				.then((text) => {
					if (!stopped && text !== "") term.paste(text);
					if (!stopped) term.focus();
				})
				.catch(() => {
					if (!stopped) term.focus();
				});
		}
		function interrupt(): void {
			subscription?.sendInput("\x03");
			term.focus();
		}
		function loadHistory(scrollUpAfter = false): void {
			if (stopped || view.ui.hasFullHistory || view.ui.loadingHistory) return;
			pendingScrollUpAfterHistory = scrollUpAfter;
			updateUi({ loadingHistory: true });
			subscription?.requestHistory();
		}

		const selectionChanged = term.onSelectionChange(() => {
			if (!stopped) updateUi({ hasSelection: term.hasSelection() });
		});
		term.attachCustomKeyEventHandler((event) => {
			const action = keyAction(event, term.hasSelection());
			if (action === "copy") {
				event.preventDefault();
				copySelection();
				return false;
			}
			return action !== "paste";
		});
		const rightClick = (event: MouseEvent) => {
			event.preventDefault();
			if (term.hasSelection()) {
				copySelection();
				return;
			}
			pasteClipboard();
		};
		host.addEventListener("contextmenu", rightClick);

		const fit = new FitAddon();
		term.loadAddon(fit);
		term.open(host);

		let webgl: WebglAddon | undefined;
		let webglLost = 0;
		const attachWebgl = () => {
			if (stopped || webgl !== undefined || webglLost >= 2) return;
			try {
				const addon = new WebglAddon();
				addon.onContextLoss(() => {
					webglLost += 1;
					addon.dispose();
					if (webgl === addon) webgl = undefined;
				});
				term.loadAddon(addon);
				webgl = addon;
			} catch {
				webgl = undefined;
			}
		};
		const refreshAtlas = () => {
			if (stopped || view.hidden) return;
			webgl?.clearTextureAtlas();
			term.refresh(0, term.rows - 1);
		};
		attachWebgl();

		/** Measures rendered character cell pixels from `.xterm-screen` so Rex clears stale mobile HiDPI cell metrics. */
		const currentCellPx = () => {
			const screen = host.querySelector<HTMLElement>(".xterm-screen");
			return measureCellPx(screen?.getBoundingClientRect(), term.cols, term.rows);
		};

		/** Measures the terminal box in cells without mutating xterm options (avoids corrupting the WebGL glyph atlas). */
		const measureSize = (): MuxTerminalSize | undefined => {
			if (view.hidden || !isLaidOut(host)) return undefined;
			if (term.options.fontSize !== baseFontSize) return undefined;
			let proposed: { cols: number; rows: number } | undefined;
			try {
				proposed = fit.proposeDimensions();
			} catch {
				proposed = undefined;
			}
			if (proposed !== undefined && proposed.cols >= 2 && proposed.rows >= 2) {
				const cellPx = currentCellPx();
				return { cols: proposed.cols, rows: proposed.rows, ...(cellPx ?? {}) };
			}
			return undefined;
		};

		const sendSize = (forceClaim = false) => {
			if (subscription === undefined) return;
			if (!forceClaim && lastSent !== undefined && lastSent.cols === term.cols && lastSent.rows === term.rows)
				return;
			lastSent = { cols: term.cols, rows: term.rows };
			const cellPx = currentCellPx();
			subscription.sendSize({ cols: term.cols, rows: term.rows, ...(cellPx ?? {}) }, true);
		};

		/** The size Rex last said, when it isn't the one asked (e.g. Mobile Rex app owns the terminal). */
		let theirs: { readonly cols: number; readonly rows: number } | undefined;
		let linesAboveBottom = 0;
		let needsRestore = false;
		let scrollFrame: number | undefined;
		let wheelFrame: number | undefined;
		let wheelTarget: number | undefined;
		let wheelCurrent = 0;
		let wheelLastTime = 0;
		let wheelDown = false;

		const stopWheel = () => {
			if (wheelFrame !== undefined) {
				cancelAnimationFrame(wheelFrame);
				wheelFrame = undefined;
			}
			wheelTarget = undefined;
		};
		const snapToBottom = () => {
			stopWheel();
			term.scrollToBottom();
			linesAboveBottom = 0;
			updateUi({ scrolledUp: false });
		};
		const captureScroll = () => {
			if (view.hidden || needsRestore || !isLaidOut(host)) return;
			linesAboveBottom = Math.max(0, term.buffer.active.baseY - term.buffer.active.viewportY);
			updateUi({ scrolledUp: linesAboveBottom > 0 });
		};
		const viewport = host.querySelector<HTMLElement>(".xterm-viewport");
		const onViewportScroll = () => {
			if (view.hidden || needsRestore || !isLaidOut(host) || viewport === null) return;
			const maxScroll = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
			const scrollingUp = wheelFrame !== undefined && !wheelDown;
			if (
				!scrollingUp &&
				shouldSnapToBottom(viewport.scrollTop, maxScroll, 0, term.buffer.active.viewportY, term.buffer.active.baseY)
			) {
				term.scrollToBottom();
			}
			captureScroll();
		};
		const scrolled = term.onScroll(captureScroll);

		const reclaimOnPointer = (event: PointerEvent) => {
			stopWheel();
			if (event.ctrlKey || event.metaKey) return;
			// Clicking back into Pi Roam after using Mobile Rex reclaims ownership and desktop size at once.
			if (theirs !== undefined && !view.hidden) {
				lastSent = undefined;
				refit(true);
			}
		};
		const onMouseDownCapture = (event: MouseEvent) => {
			if (event.button === 0 && (event.ctrlKey || event.metaKey)) {
				ctrlDown = { x: event.clientX, y: event.clientY, raw: hoveredRaw };
			} else {
				ctrlDown = undefined;
			}
		};
		const onClickCapture = (event: MouseEvent) => {
			const down = ctrlDown;
			ctrlDown = undefined;
			const freshUp =
				activatedOnUp !== undefined && Date.now() - activatedOnUp.at < 400 ? activatedOnUp.raw : undefined;
			activatedOnUp = undefined;
			if (event.button !== 0 || (!event.ctrlKey && !event.metaKey)) return;
			if (down !== undefined && Math.hypot(event.clientX - down.x, event.clientY - down.y) > 6) return;
			const raw = freshUp ?? down?.raw ?? hoveredRaw ?? findLinkAtPoint(event.clientX, event.clientY);
			if (raw === undefined) return;
			event.preventDefault();
			event.stopPropagation();
			view.openLink(raw, event.clientX, event.clientY);
		};
		const restoreOnReturn = () => {
			if (stopped || view.hidden || document.visibilityState !== "visible") return;
			rexMuxClient.wakeNow();
			if (webgl === undefined) attachWebgl();
			refreshAtlas();
			// Returning from Mobile Rex to look at Pi Roam: auto-reclaim desktop width immediately when Pi Roam has focus!
			if (theirs !== undefined && document.hasFocus() && isLaidOut(host)) {
				lastSent = undefined;
				refit(true);
			}
		};
		viewport?.addEventListener("scroll", onViewportScroll, { passive: true });
		host.addEventListener("pointerdown", reclaimOnPointer, { passive: true });
		host.addEventListener("mousedown", onMouseDownCapture, true);
		host.addEventListener("click", onClickCapture, true);
		window.addEventListener("focus", restoreOnReturn);
		document.addEventListener("visibilitychange", restoreOnReturn);

		term.attachCustomWheelEventHandler((event) => {
			if (event.ctrlKey) {
				event.preventDefault();
				if (event.deltaY !== 0) {
					const next = clampFontSize(baseFontSize + (event.deltaY < 0 ? 1 : -1));
					writeFontSize(next);
					view.reportFontSize(next);
					setFontSize(next);
				}
				return false;
			}
			if (event.shiftKey || event.deltaY === 0 || viewport === null) return true;
			// User took control of scrolling: cancel any pending post-switch restore so it never yanks them back.
			if (needsRestore) {
				needsRestore = false;
				if (scrollFrame !== undefined) {
					cancelAnimationFrame(scrollFrame);
					scrollFrame = undefined;
				}
			}
			const active = term.buffer.active;
			// Automatic on-demand scrollback hydration when wheeling up at the top of a fast active-only load.
			if (shouldAutoLoadHistory(view.ui.hasFullHistory, view.ui.loadingHistory, event.deltaY, active.viewportY)) {
				loadHistory(true);
				event.preventDefault();
				return false;
			}
			const maxScroll = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
			if (shouldSnapToBottom(viewport.scrollTop, maxScroll, event.deltaY, active.viewportY, active.baseY)) {
				event.preventDefault();
				snapToBottom();
				return false;
			}
			const rowHeight = viewport.clientHeight / Math.max(1, term.rows);
			const deltaPx = wheelPixels(event.deltaY, event.deltaMode, rowHeight, term.rows);
			if (maxScroll <= 0) {
				if (active.baseY <= 0) return true;
				event.preventDefault();
				const lines = Math.round(deltaPx / Math.max(1, rowHeight)) || (deltaPx > 0 ? 1 : -1);
				term.scrollLines(lines);
				captureScroll();
				return false;
			}
			event.preventDefault();
			wheelDown = deltaPx > 0;
			if (wheelTarget === undefined) {
				wheelCurrent = wheelStartScrollTop(
					viewport.scrollTop,
					maxScroll,
					active.viewportY,
					active.baseY,
					rowHeight,
				);
				wheelTarget = wheelCurrent;
			}
			wheelTarget = Math.max(0, Math.min(maxScroll, wheelTarget + deltaPx));
			if (wheelFrame === undefined) {
				wheelLastTime = performance.now();
				const step = (now: number) => {
					wheelFrame = undefined;
					if (stopped || view.hidden || wheelTarget === undefined) {
						wheelTarget = undefined;
						return;
					}
					const liveMax = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
					if (wheelDown && wheelTarget >= liveMax - 2) wheelTarget = liveMax;
					const dt = now - wheelLastTime;
					wheelLastTime = now;
					wheelCurrent = smoothStep(wheelCurrent, wheelTarget, dt);
					viewport.scrollTop = wheelCurrent;
					if (wheelCurrent === wheelTarget) {
						const reachedBottom = wheelDown && wheelTarget >= liveMax - 2;
						wheelTarget = undefined;
						if (reachedBottom && term.buffer.active.viewportY < term.buffer.active.baseY) snapToBottom();
						return;
					}
					wheelFrame = requestAnimationFrame(step);
				};
				wheelFrame = requestAnimationFrame(step);
			}
			return false;
		});

		const applyScroll = () => {
			if (stopped || view.hidden || !isLaidOut(host)) return false;
			stopWheel();
			const baseY = term.buffer.active.baseY;
			const scrollHeight = viewport?.scrollHeight ?? 0;
			const clientHeight = viewport?.clientHeight ?? 0;
			const maxScroll = Math.max(0, scrollHeight - clientHeight);
			const target = restoredScroll(baseY, linesAboveBottom, scrollHeight, clientHeight);
			if (target.atBottom) {
				term.scrollToBottom();
				if (viewport !== null && maxScroll > 0 && viewport.scrollTop < target.scrollTop) {
					viewport.scrollTop = target.scrollTop;
				}
			} else {
				term.scrollToLine(target.line);
				// Never write scrollTop=0 while xterm's scrollHeight hasn't synced yet after reparent/reset!
				if (viewport !== null && maxScroll > 0) viewport.scrollTop = target.scrollTop;
			}
			term.refresh(0, term.rows - 1);
			updateUi({ scrolledUp: !target.atBottom });
			return baseY <= 0 || maxScroll > 0;
		};
		function jumpToBottom(): void {
			stopWheel();
			linesAboveBottom = 0;
			needsRestore = false;
			applyScroll();
			term.focus();
		}
		const scheduleRestore = () => {
			if (stopped || view.hidden) return;
			if (scrollFrame !== undefined) cancelAnimationFrame(scrollFrame);
			applyScroll();
			scrollFrame = requestAnimationFrame(() => {
				scrollFrame = undefined;
				if (applyScroll()) needsRestore = false;
			});
		};

		/** Draws Rex's size inside the box: the font as large as fits, at most the user's chosen size. */
		const fitTheirs = () => {
			if (theirs === undefined || view.hidden || !isLaidOut(host)) return;
			const prevSize = term.options.fontSize;
			term.options.fontSize = baseFontSize;
			const room = fit.proposeDimensions();
			if (room !== undefined && room.cols > 0 && room.rows > 0) {
				const scale = Math.min(1, (room.cols - 1) / theirs.cols, room.rows / theirs.rows);
				term.options.fontSize = Math.max(MIN_SCALED_FONT_SIZE, Math.floor(baseFontSize * scale * 10) / 10);
			}
			if (term.options.fontSize !== prevSize) webgl?.clearTextureAtlas();
			if (term.cols !== theirs.cols || term.rows !== theirs.rows) term.resize(theirs.cols, theirs.rows);
			if (linesAboveBottom === 0) term.scrollToBottom();
		};
		let resizeDebounce: ReturnType<typeof setTimeout> | undefined;
		const cancelResizeDebounce = () => {
			if (resizeDebounce !== undefined) {
				clearTimeout(resizeDebounce);
				resizeDebounce = undefined;
			}
		};

		const refit = (forceClaim = false) => {
			cancelResizeDebounce();
			if (view.hidden || !isLaidOut(host)) return;
			theirs = undefined;
			const sizeChanged = term.options.fontSize !== baseFontSize;
			term.options.fontSize = baseFontSize;
			if (sizeChanged) webgl?.clearTextureAtlas();
			try {
				fit.fit();
			} catch {
				// Not laid out yet: the next resize fits it.
			}
			sendSize(forceClaim);
			if (needsRestore) scheduleRestore();
			else if (
				linesAboveBottom === 0 &&
				wheelFrame === undefined &&
				term.buffer.active.viewportY >= term.buffer.active.baseY
			) {
				term.scrollToBottom();
			}
		};
		function setFontSize(size: number): void {
			const clamped = clampFontSize(size);
			if (clamped === baseFontSize) return;
			baseFontSize = clamped;
			webgl?.clearTextureAtlas();
			lastSent = undefined;
			if (!view.hidden) {
				refit(true);
				term.focus();
			}
		}

		const observer = new ResizeObserver(() => {
			if (view.hidden || !isLaidOut(host)) return;
			// Background window resize while Rex Desktop / Mobile Rex owns the block: rescale locally, never steal ownership.
			if (theirs !== undefined && !document.hasFocus()) {
				fitTheirs();
				return;
			}
			const proposed = measureSize();
			if (
				theirs === undefined &&
				proposed !== undefined &&
				proposed.cols === term.cols &&
				proposed.rows === term.rows
			) {
				return;
			}
			// Trailing debounce so splitter drags & sidebar transitions send 1 clean resize to ConPTY + agy instead of 10-30.
			cancelResizeDebounce();
			resizeDebounce = setTimeout(() => {
				resizeDebounce = undefined;
				if (stopped || view.hidden || !isLaidOut(host)) return;
				if (theirs !== undefined && !document.hasFocus()) {
					fitTheirs();
					return;
				}
				refit(false);
			}, RESIZE_DEBOUNCE_MS);
		});
		observer.observe(element);

		let expiry: ReturnType<typeof setTimeout> | undefined;
		const typed = term.onData((data) => {
			subscription?.sendInput(data);
		});

		/** Coordinates visibility hiding across reparenting (`show`) and bulk snapshot writes so neither unhides early. */
		let reparentHiding = false;
		let bulkWriteHiding = false;
		const syncVisibility = () => {
			host.style.visibility = reparentHiding || bulkWriteHiding ? "hidden" : "";
		};

		/**
		 * Writes a full VT snapshot (`init`, `sync`, or `history`) using parser-safe `term.reset()`.
		 * Large scrollback snapshots (>32 KB, e.g. 200 KB `history`) stay hidden until scroll settles at the target row.
		 */
		let bulkWriteSeq = 0;
		let lastBulkVt: string | undefined;
		const writeBulkAtomic = (vt: string, afterWrite: () => void) => {
			const seq = ++bulkWriteSeq;
			lastBulkVt = vt;
			const hide = shouldHideDuringBulkWrite(vt.length);
			if (hide) {
				bulkWriteHiding = true;
				syncVisibility();
			}
			term.reset();
			term.write(vt, () => {
				if (stopped || seq !== bulkWriteSeq) return;
				afterWrite();
				if (hide) {
					bulkWriteHiding = false;
					syncVisibility();
				}
			});
		};

		const handleMessage = (said: MuxServerMessage) => {
			if (stopped) return;
			if (said.t === "preview") {
				if (view.status.kind === "live") return;
				host.dataset.preview = "";
				writeBulkAtomic(said.vt, () => {
					term.scrollToBottom();
				});
				return;
			}
			if (said.t === "init") {
				delete host.dataset.preview;
				linesAboveBottom = 0;
				needsRestore = true;
				updateUi({ hasFullHistory: said.partial !== true, loadingHistory: false });
				say({ kind: "live" });
				if (typeof said.cols === "number" && typeof said.rows === "number") {
					lastSent = { cols: said.cols, rows: said.rows };
				}
				// Fit locally; only send a follow-up size RPC if the measured grid actually differs from what Rex formatted.
				if (!view.hidden && isLaidOut(host)) {
					theirs = undefined;
					term.options.fontSize = baseFontSize;
					try {
						fit.fit();
					} catch {
						// Not laid out yet.
					}
					if (said.cols !== term.cols || said.rows !== term.rows) sendSize(false);
				}
				webgl?.clearTextureAtlas();
				writeBulkAtomic(said.vt, () => {
					linesAboveBottom = 0;
					needsRestore = true;
					scheduleRestore();
				});
			} else if (said.t === "sync") {
				// Skip identical sync frames and never disrupt a user who scrolled up or started selecting text.
				if (said.vt !== lastBulkVt && linesAboveBottom === 0 && !term.hasSelection()) {
					// `sync` carries an active-only screen (baseY=0); mark history unloaded so wheeling up re-hydrates scrollback.
					updateUi({ hasFullHistory: false, loadingHistory: false });
					writeBulkAtomic(said.vt, () => {
						term.scrollToBottom();
					});
				}
			} else if (said.t === "history") {
				const shouldScrollUp = pendingScrollUpAfterHistory;
				pendingScrollUpAfterHistory = false;
				updateUi({ hasFullHistory: true, loadingHistory: false });
				stopWheel();
				writeBulkAtomic(said.vt, () => {
					stopWheel();
					if (shouldScrollUp && term.buffer.active.baseY > 0) {
						needsRestore = false;
						const jump = Math.min(6, Math.max(3, Math.floor(term.rows / 6)));
						term.scrollLines(-jump);
						captureScroll();
						// Sync DOM scrollTop once xterm's Viewport updates scrollHeight so the next wheel tick never jumps to 0.
						requestAnimationFrame(() => {
							if (stopped || view.hidden || viewport === null || wheelFrame !== undefined) return;
							const active = term.buffer.active;
							const maxScroll = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
							if (active.baseY > 0 && maxScroll > 0) {
								viewport.scrollTop = Math.round((active.viewportY / active.baseY) * maxScroll);
							}
						});
					} else {
						linesAboveBottom = 0;
						scheduleRestore();
					}
				});
			} else if (said.t === "resize") {
				if (said.cols === term.cols && said.rows === term.rows && theirs === undefined) return;
				lastSent = undefined;
				theirs = { cols: said.cols, rows: said.rows };
				fitTheirs();
			} else if (said.t === "theme") {
				term.options.theme = resolveTheme(said);
				webgl?.clearTextureAtlas();
				term.refresh(0, term.rows - 1);
				syncSurface(host.parentElement);
			} else if (said.t === "exit") {
				say({ kind: "said", text: t("exited", String(said.code ?? "")) });
			} else if (said.t === "error") {
				say({ kind: "said", text: said.gone ? t("gone") : said.message || t("noTerminals") });
			}
		};

		const handleOutput = (bytes: Uint8Array) => {
			if (stopped) return;
			lastBulkVt = undefined;
			term.write(bytes);
		};

		// Global font readiness (bounded to 500ms): 0ms synchronous after the first terminal on the page loaded fonts once.
		const pendingFonts = ensureFontsLoaded();

		let subFrame: number | undefined;
		const startSubscribe = () => {
			if (stopped || subscription !== undefined) return;
			if (isLaidOut(host)) {
				try {
					fit.fit();
				} catch {
					// Will fit when laid out.
				}
			}
			subscription = rexMuxClient.subscribe({
				terminal,
				getSize: measureSize,
				onMessage: handleMessage,
				onOutput: handleOutput,
				onDisconnected: ({ forbidden, error }) => {
					if (stopped) return;
					if (forbidden) return say({ kind: "said", text: t("ownersOnly") });
					if (error !== undefined && view.status.kind !== "live") {
						say({ kind: "said", text: error === "no-fetcher" || error === "failed" ? t("noTerminals") : error });
						return;
					}
					if (view.status.kind === "live") say({ kind: "connecting" });
				},
			});
		};

		// Wait for one-time page fonts (max 500ms) and at most 1 animation frame if not yet laid out so `sub` carries
		// true Cascadia Mono `cols × rows` and never triggers a fallback-font double-resize on first load.
		const launchSubscribe = () => {
			if (stopped) return;
			if (isLaidOut(host)) {
				startSubscribe();
			} else {
				subFrame = requestAnimationFrame(() => {
					subFrame = undefined;
					startSubscribe();
				});
			}
		};

		if (pendingFonts !== undefined) {
			void pendingFonts.then(() => {
				if (stopped) return;
				webgl?.clearTextureAtlas();
				launchSubscribe();
			});
		} else {
			launchSubscribe();
		}

		function show(box: HTMLDivElement) {
			clearTimeout(expiry);
			view.hidden = false;
			const sameParent = host.parentElement === box;
			if (!sameParent) {
				// Hide while reparenting so Chromium's `scrollTop = 0` reset on DOM re-insertion never flashes line 0.
				reparentHiding = true;
				syncVisibility();
				box.append(host);
			}
			syncSurface(box);
			observer.disconnect();
			observer.observe(box);
			say(view.status);
			view.reportUi(view.ui);

			// Reclaim immediately only if another client (Mobile Rex / Rex Desktop) took ownership; let container size
			// changes settle via the debounced ResizeObserver so transient session-switch layouts never trigger resizes.
			if (theirs !== undefined) {
				lastSent = undefined;
				refit(true);
			} else {
				const proposed = measureSize();
				if (proposed !== undefined && (proposed.cols !== term.cols || proposed.rows !== term.rows)) {
					cancelResizeDebounce();
					resizeDebounce = setTimeout(() => {
						resizeDebounce = undefined;
						if (stopped || view.hidden || !isLaidOut(host)) return;
						refit(false);
					}, RESIZE_DEBOUNCE_MS);
				}
			}
			// Restore scroll and refresh the WebGL glyph atlas before revealing a reparented host.
			if (needsRestore && scrollFrame === undefined) scheduleRestore();
			requestAnimationFrame(() => {
				if (stopped || view.hidden) return;
				if (webgl === undefined) attachWebgl();
				refreshAtlas();
				if (needsRestore) {
					if (applyScroll()) needsRestore = false;
				}
				if (reparentHiding) {
					reparentHiding = false;
					syncVisibility();
				}
			});
			// If the shared mux dropped while backgrounded, wake it immediately with 0ms backoff.
			rexMuxClient.wakeNow();
		}

		function hide() {
			if (stopped) return;
			if (!needsRestore) linesAboveBottom = Math.max(0, term.buffer.active.baseY - term.buffer.active.viewportY);
			view.hidden = true;
			needsRestore = true;
			cancelResizeDebounce();
			stopWheel();
			if (scrollFrame !== undefined) {
				cancelAnimationFrame(scrollFrame);
				scrollFrame = undefined;
			}
			view.ui = { ...view.ui, linkHint: "" };
			view.report = () => undefined;
			view.reportUi = () => undefined;
			view.reportFontSize = () => undefined;
			observer.disconnect();
			// Keep `host` attached inside its mounted pane container for zero-churn in-session tab switches!
			// Real component unmount calls `detachIfIn(box)` to release the old container cleanly.
			expiry = setTimeout(dispose, KEEP_MS);
			kept.delete(terminal);
			kept.set(terminal, view);
			let hidden = [...kept.values()].filter((each) => each.hidden).length;
			for (const each of [...kept.values()]) {
				if (hidden > KEEP_MAX && each.hidden) {
					each.dispose();
					hidden -= 1;
				}
			}
		}

		function detachIfIn(container: HTMLDivElement | null) {
			if (!stopped && container !== null && host.parentElement === container) {
				host.remove();
			}
		}

		function dispose() {
			if (stopped) return;
			stopped = true;
			if (kept.get(terminal) === view) kept.delete(terminal);
			clearTimeout(expiry);
			clearTimeout(copiedTimer);
			cancelResizeDebounce();
			if (subFrame !== undefined) cancelAnimationFrame(subFrame);
			stopWheel();
			if (scrollFrame !== undefined) cancelAnimationFrame(scrollFrame);
			observer.disconnect();
			host.removeEventListener("contextmenu", rightClick);
			host.removeEventListener("pointerdown", reclaimOnPointer);
			host.removeEventListener("mousedown", onMouseDownCapture, true);
			host.removeEventListener("click", onClickCapture, true);
			viewport?.removeEventListener("scroll", onViewportScroll);
			window.removeEventListener("focus", restoreOnReturn);
			document.removeEventListener("visibilitychange", restoreOnReturn);
			for (const canvas of host.querySelectorAll("canvas")) {
				try {
					canvas.getContext("webgl2")?.getExtension("WEBGL_lose_context")?.loseContext();
				} catch {
					// Not a WebGL canvas.
				}
			}
			host.remove();
			selectionChanged.dispose();
			linkProvider.dispose();
			scrolled.dispose();
			typed.dispose();
			subscription?.unsubscribe();
			subscription = undefined;
			term.dispose();
		}

		return () => hide();
	}, [ready, terminal, shown]);

	useEffect(() => {
		if (!shown) return;
		const onKeyDown = (event: KeyboardEvent) => {
			const active = kept.get(terminal);
			if (active === undefined || !active.ui.hasSelection) return;
			if (window.getSelection()?.toString()) return;
			if (keyAction(event, true) === "copy") {
				event.preventDefault();
				active.copySelection();
			}
		};
		document.addEventListener("keydown", onKeyDown);
		return () => document.removeEventListener("keydown", onKeyDown);
	}, [terminal, shown]);

	const changeFontSize = (next: number) => {
		const clamped = clampFontSize(next);
		writeFontSize(clamped);
		setFontSizeState(clamped);
		kept.get(terminal)?.setFontSize(clamped);
	};
	const keepSelection = (event: ReactMouseEvent) => {
		event.preventDefault();
	};
	return (
		<div className={styles.rex} data-rex-terminal={terminal}>
			{status.kind === "live" ? null : (
				<p className={styles.rexStatus} data-rex-status={status.kind}>
					{status.kind === "connecting" ? t("connecting") : status.text}
				</p>
			)}
			<div className={styles.rexScreen} ref={box}>
				<div
					className={styles.rexToolbar}
					data-active={ui.hasSelection || ui.copied || ui.loadingHistory ? "true" : "false"}
					data-rex-toolbar=""
				>
					{ui.hasSelection || ui.copied ? (
						<>
							<button
								className={styles.rexToolBtn}
								data-copied={ui.copied ? "true" : "false"}
								data-emphasis={ui.hasSelection && !ui.copied ? "true" : "false"}
								data-rex-action="copy"
								onClick={() => kept.get(terminal)?.copySelection()}
								onMouseDown={keepSelection}
								type="button"
							>
								{ui.copied ? t("copied") : t("copy")}
							</button>
							<span aria-hidden className={styles.rexToolSep} />
						</>
					) : null}
					<button
						className={styles.rexToolBtn}
						data-rex-action="paste"
						onClick={() => kept.get(terminal)?.pasteClipboard()}
						onMouseDown={keepSelection}
						type="button"
					>
						{t("paste")}
					</button>
					<span aria-hidden className={styles.rexToolSep} />
					<button
						aria-label={t("smallerFont")}
						className={styles.rexToolBtn}
						data-rex-action="font-down"
						disabled={fontSize <= MIN_USER_FONT_SIZE}
						onClick={() => changeFontSize(fontSize - 1)}
						onMouseDown={keepSelection}
						title={t("smallerFont")}
						type="button"
					>
						A-
					</button>
					<button
						aria-label={t("resetFont")}
						className={styles.rexToolBtn}
						data-rex-action="font-reset"
						onClick={() => changeFontSize(DEFAULT_FONT_SIZE)}
						onMouseDown={keepSelection}
						title={t("resetFont")}
						type="button"
					>
						{fontSize}
					</button>
					<button
						aria-label={t("largerFont")}
						className={styles.rexToolBtn}
						data-rex-action="font-up"
						disabled={fontSize >= MAX_USER_FONT_SIZE}
						onClick={() => changeFontSize(fontSize + 1)}
						onMouseDown={keepSelection}
						title={t("largerFont")}
						type="button"
					>
						A+
					</button>
					{!ui.hasFullHistory ? (
						<>
							<span aria-hidden className={styles.rexToolSep} />
							<button
								className={styles.rexToolBtn}
								data-rex-action="history"
								disabled={ui.loadingHistory}
								onClick={() => kept.get(terminal)?.loadHistory(true)}
								onMouseDown={keepSelection}
								type="button"
							>
								{ui.loadingHistory ? t("loadingHistory") : t("history")}
							</button>
						</>
					) : null}
					<span aria-hidden className={styles.rexToolSep} />
					<button
						className={styles.rexToolBtn}
						data-rex-action="interrupt"
						onClick={() => kept.get(terminal)?.interrupt()}
						onMouseDown={keepSelection}
						type="button"
					>
						{t("interrupt")}
					</button>
				</div>
				{ui.linkHint !== "" ? (
					<div className={styles.rexLinkHint} data-rex-link-hint="">
						{ui.linkHint}
					</div>
				) : null}
				{ui.scrolledUp ? (
					<button
						className={styles.rexJumpBottom}
						data-rex-action="jump-bottom"
						onClick={() => kept.get(terminal)?.jumpToBottom()}
						onMouseDown={keepSelection}
						type="button"
					>
						{`↓ ${t("jumpBottom")}`}
					</button>
				) : null}
			</div>
		</div>
	);
}
