// A Rex terminal on the page: xterm.js fed by the attach socket (`attach.ts`), sized to its box. The size goes to Rex,
// which applies it where no Rex app owns the terminal; the size Rex says back is the one drawn. A dropped socket attaches
// again; a terminal Rex closed, or a caller who isn't an owner, ends it.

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
import { socketUrl } from "./socket-url.ts";
import { DEFAULT_THEME, resolveTheme } from "./theme.ts";
import {
	clampFontSize,
	DEFAULT_FONT_SIZE,
	filterMouseModes,
	isLaidOut,
	MAX_USER_FONT_SIZE,
	MIN_USER_FONT_SIZE,
	restoredScroll,
	shouldSnapToBottom,
	smoothStep,
	wheelPixels,
} from "./viewport.ts";
import { XTERM_CSS } from "./xterm-style.ts";

const NO_READ = [] as const;
const RETRY_MS = 1500;
const CLOSE_GONE = 4000;
const CLOSE_FORBIDDEN = 4003;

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
};

const INITIAL_UI: UiState = { scrolledUp: false, hasSelection: false, copied: false, linkHint: "" };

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
 * How long a hidden view (another project or session shown) keeps its terminal connected, and how many do: showing it
 * again is then instant, where a new view waits for Rex's helper process and the whole screen.
 */
const KEEP_MS = 10 * 60_000;
const KEEP_MAX = 6;

/** A terminal's view, kept while hidden. */
type Kept = {
	/** Where its status goes: the view showing it; nowhere while hidden. */
	report: (status: Status) => void;
	status: Status;
	reportUi: (ui: UiState) => void;
	ui: UiState;
	reportFontSize: (size: number) => void;
	/** The showing view's way to ask for the socket. */
	attach: () => Promise<{ kind: string; value?: { url: string }; error?: unknown }>;
	/** Opens a Ctrl+clicked URL or file path from the terminal. */
	openLink: (raw: string, clientX: number, clientY: number) => void;
	hidden: boolean;
	show(box: HTMLDivElement): void;
	hide(): void;
	dispose(): void;
	setFontSize(size: number): void;
	jumpToBottom(): void;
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
	const attach = useEffectEvent(() =>
		held === undefined
			? Promise.resolve({ kind: "failed" as const, error: t("noTerminals") })
			: overlap((ctx) => held.plain.attach({ terminal }, ctx)),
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
	// biome-ignore lint/correctness/useExhaustiveDependencies: a new terminal or pane visibility change updates the view; texts are read as they show.
	useEffect(() => {
		const element = box.current;
		if (!ready || !shown || element === null) return;
		const latestSize = readFontSize();
		setFontSizeState(latestSize);
		const known = kept.get(terminal);
		if (known !== undefined) {
			known.attach = attach as Kept["attach"];
			known.openLink = openLink;
			known.report = setStatus;
			known.reportUi = setUi;
			known.reportFontSize = setFontSizeState;
			known.setFontSize(latestSize);
			known.show(element);
			return () => known.hide();
		}
		addStyle();
		// The terminal lives in a host of its own, moved between the views that show it (see Kept).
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
			attach: attach as Kept["attach"],
			openLink,
			hidden: false,
			show,
			hide,
			dispose,
			setFontSize,
			jumpToBottom,
			copySelection,
			pasteClipboard,
			interrupt,
		};
		kept.set(terminal, view);
		setStatus(view.status);
		setUi(view.ui);
		const say = (status: Status) => {
			view.status = status;
			view.report(status);
		};
		const updateUi = (patch: Partial<UiState>) => {
			const next: UiState = { ...view.ui, ...patch };
			if (
				next.scrolledUp === view.ui.scrolledUp &&
				next.hasSelection === view.ui.hasSelection &&
				next.copied === view.ui.copied &&
				next.linkHint === view.ui.linkHint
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
		// Record the link xterm resolved on mouseup (important for OSC 8 hyperlinks whose URI differs from visible text);
		// actual navigation happens in the native `click` handler immediately after so Edge/PWA never blocks popups and
		// live redraws between mousedown/mouseup cannot drop the click.
		const activateLink = (event: MouseEvent, raw: string) => {
			if (!event.ctrlKey && !event.metaKey) return;
			event.preventDefault();
			activatedOnUp = { raw, at: Date.now() };
		};
		// A terminal's own colors, never the page's: Rex sends them only where they aren't its built-in ones, and a light
		// page's text would be dark on the terminal's dark ground.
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
			// Bound wrapped-line scan so huge minified/base64 dumps never stall mousemove.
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
				readonly range: { readonly start: { readonly x: number; readonly y: number }; readonly end: { readonly x: number; readonly y: number } };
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
		// Copy and paste as Windows Terminal does (clipboard.ts).
		let copiedTimer: ReturnType<typeof setTimeout> | undefined;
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
			if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ t: "in", d: "\x03" }));
			term.focus();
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
			// The page's paste event reaches xterm's text field, which types it (bracketed, as the agent asked).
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
		let socket: WebSocket | undefined;
		let connecting = false;
		let stopped = false;
		let retry: ReturnType<typeof setTimeout> | undefined;
		let lastSent: { readonly cols: number; readonly rows: number } | undefined;
		// Drawn on a canvas: xterm's DOM renderer styles its cells and colors with `<style>` elements, which Pi's page
		// drops (its CSP), leaving the text in the page's color. Keep one WebGL addon for the terminal's life (never
		// churn contexts inside hide/show or ResizeObserver, which hits Chromium's 16-context cap and freezes the tab);
		// clear its texture atlas on show/font-change instead so glyphs stay sharp across session switches.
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
		const sendSize = () => {
			if (socket?.readyState !== WebSocket.OPEN) return;
			if (lastSent !== undefined && lastSent.cols === term.cols && lastSent.rows === term.rows) return;
			lastSent = { cols: term.cols, rows: term.rows };
			socket.send(JSON.stringify({ t: "size", cols: term.cols, rows: term.rows }));
		};
		/** The size Rex last said, when it isn't the one asked (a Rex app owns the terminal). */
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
			if (shouldSnapToBottom(viewport.scrollTop, maxScroll, 0, term.buffer.active.viewportY, term.buffer.active.baseY)) {
				term.scrollToBottom();
			}
			captureScroll();
		};
		const scrolled = term.onScroll(captureScroll);
		const reclaimOnPointer = (event: PointerEvent) => {
			stopWheel();
			if (event.ctrlKey || event.metaKey) return;
			// Clicking back into Pi Roam after using the Rex app reclaims ownership and size without needing a keystroke.
			if (theirs !== undefined && !view.hidden) {
				lastSent = undefined;
				refit();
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
			const freshUp = activatedOnUp !== undefined && Date.now() - activatedOnUp.at < 400 ? activatedOnUp.raw : undefined;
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
			if (webgl === undefined) attachWebgl();
			refreshAtlas();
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
			const maxScroll = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
			const active = term.buffer.active;
			if (shouldSnapToBottom(viewport.scrollTop, maxScroll, event.deltaY, active.viewportY, active.baseY)) {
				event.preventDefault();
				snapToBottom();
				return false;
			}
			const rowHeight = viewport.clientHeight / Math.max(1, term.rows);
			const deltaPx = wheelPixels(event.deltaY, event.deltaMode, rowHeight, term.rows);
			// If xterm's scroll-area height lags behind baseY, scroll buffer lines directly so wheel never dead-ends.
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
				wheelCurrent = viewport.scrollTop;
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
			const target = restoredScroll(
				term.buffer.active.baseY,
				linesAboveBottom,
				viewport?.scrollHeight ?? 0,
				viewport?.clientHeight ?? 0,
			);
			if (target.atBottom) {
				term.scrollToBottom();
				if (viewport !== null && viewport.scrollTop < target.scrollTop) viewport.scrollTop = target.scrollTop;
			} else {
				term.scrollToLine(target.line);
				if (viewport !== null) viewport.scrollTop = target.scrollTop;
			}
			term.refresh(0, term.rows - 1);
			updateUi({ scrolledUp: !target.atBottom });
			return true;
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
				// One column spare: a scaled cell rounds up, and the last one would be cut.
				const scale = Math.min(1, (room.cols - 1) / theirs.cols, room.rows / theirs.rows);
				term.options.fontSize = Math.max(MIN_SCALED_FONT_SIZE, Math.floor(baseFontSize * scale * 10) / 10);
			}
			if (term.options.fontSize !== prevSize) webgl?.clearTextureAtlas();
			if (term.cols !== theirs.cols || term.rows !== theirs.rows) term.resize(theirs.cols, theirs.rows);
			if (linesAboveBottom === 0) term.scrollToBottom();
		};
		const refit = () => {
			if (view.hidden || !isLaidOut(host)) return;
			// Asked anew at the usual font: Rex answers with the size that applies.
			theirs = undefined;
			const sizeChanged = term.options.fontSize !== baseFontSize;
			term.options.fontSize = baseFontSize;
			if (sizeChanged) webgl?.clearTextureAtlas();
			try {
				fit.fit();
			} catch {
				// Not laid out yet: the next resize fits it.
			}
			sendSize();
			if (needsRestore) scheduleRestore();
			else if (linesAboveBottom === 0) term.scrollToBottom();
		};
		function setFontSize(size: number): void {
			const clamped = clampFontSize(size);
			if (clamped === baseFontSize) return;
			baseFontSize = clamped;
			webgl?.clearTextureAtlas();
			lastSent = undefined;
			if (!view.hidden) {
				refit();
				term.focus();
			}
		}
		const observer = new ResizeObserver(refit);
		observer.observe(element);
		let expiry: ReturnType<typeof setTimeout> | undefined;
		const typed = term.onData((data) => {
			if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ t: "in", d: data }));
		});
		const connect = async () => {
			if (connecting || stopped) return;
			connecting = true;
			let answer: Awaited<ReturnType<Kept["attach"]>>;
			try {
				answer = await view.attach();
			} finally {
				connecting = false;
			}
			if (stopped) return;
			if (answer.kind !== "done" || answer.value === undefined) {
				say({ kind: "said", text: "error" in answer ? String(answer.error) : t("noTerminals") });
				if (!view.hidden) retry = setTimeout(connect, RETRY_MS * 2);
				return;
			}
			const opened = new WebSocket(socketUrl(answer.value.url, location));
			opened.binaryType = "arraybuffer";
			socket = opened;
			lastSent = undefined;
			// Messages that come before the fonts wait for them: drawn sooner, they'd be measured in a fallback's cells.
			const handle = ({ data }: MessageEvent) => {
				if (stopped) return;
				if (data instanceof ArrayBuffer) {
					term.write(new Uint8Array(data));
					return;
				}
				const said = JSON.parse(String(data)) as {
					t?: string;
					vt?: string;
					cols?: number;
					rows?: number;
					message?: string;
					code?: number;
					foreground?: unknown;
					background?: unknown;
					cursor?: unknown;
					palette?: unknown;
				};
				if (said.t === "preview") {
					// The last screen kept, dimmed until the live one comes (screens.ts on the server).
					if (view.status.kind === "live") return;
					term.reset();
					term.write(said.vt ?? "");
					host.dataset.preview = "";
					return;
				}
				if (said.t === "init") {
					delete host.dataset.preview;
					term.reset();
					linesAboveBottom = 0;
					needsRestore = true;
					say({ kind: "live" });
					refit();
					term.write(said.vt ?? "", () => {
						linesAboveBottom = 0;
						needsRestore = true;
						scheduleRestore();
					});
				} else if (said.t === "resize" && typeof said.cols === "number" && typeof said.rows === "number") {
					if (said.cols !== term.cols || said.rows !== term.rows || theirs !== undefined) {
						lastSent = undefined;
						theirs = { cols: said.cols, rows: said.rows };
						fitTheirs();
					}
				} else if (said.t === "theme") {
					// Rex's full theme (including 256-color palette) only when dark; switches back cleanly to DEFAULT_THEME when light.
					term.options.theme = resolveTheme(said);
					webgl?.clearTextureAtlas();
					term.refresh(0, term.rows - 1);
					syncSurface(host.parentElement);
				} else if (said.t === "exit") say({ kind: "said", text: t("exited", String(said.code ?? "")) });
				else if (said.t === "error") say({ kind: "said", text: said.message ?? t("noTerminals") });
			};
			opened.onmessage = (event) => {
				if (stopped) return;
				if (fontsIn) handle(event);
				else early.push(() => handle(event));
			};
			opened.onclose = ({ code }) => {
				if (stopped || socket !== opened) return;
				// Hidden: nobody to show a new connection to; the next view starts afresh.
				if (view.hidden) return dispose();
				if (code === CLOSE_GONE) return say({ kind: "said", text: t("gone") });
				if (code === CLOSE_FORBIDDEN) return say({ kind: "said", text: t("ownersOnly") });
				say({ kind: "connecting" });
				retry = setTimeout(connect, RETRY_MS);
			};
		};
		// Connected at once, drawn with the fonts in: a fallback's cells would size the terminal wrong. On a fresh page the
		// fonts take about half a second, which the connection (and the kept screen it brings first) needn't wait for.
		let fontsIn = false;
		const early: (() => void)[] = [];
		void connect();
		const icons = document.fonts.load(`13px "${SYMBOLS_FAMILY}"`, "").catch(() => []);
		void Promise.all([icons, document.fonts.ready]).then(() => {
			if (stopped) return;
			fontsIn = true;
			// Glyphs drawn before the fonts came in are drawn again with them.
			webgl?.clearTextureAtlas();
			refit();
			for (const draw of early.splice(0)) draw();
		});
		function show(box: HTMLDivElement) {
			clearTimeout(expiry);
			view.hidden = false;
			lastSent = undefined;
			box.append(host);
			syncSurface(box);
			observer.disconnect();
			observer.observe(box);
			say(view.status);
			view.reportUi(view.ui);
			refit();
			// Clear cached WebGL glyph tiles after re-attaching host to the DOM so switching sessions never shows garbled tiles.
			requestAnimationFrame(() => {
				if (stopped || view.hidden) return;
				if (webgl === undefined) attachWebgl();
				refreshAtlas();
			});
			if (needsRestore && scrollFrame === undefined) scheduleRestore();
			if (socket === undefined && !connecting && retry === undefined) void connect();
		}
		function hide() {
			if (stopped) return;
			if (!needsRestore) linesAboveBottom = Math.max(0, term.buffer.active.baseY - term.buffer.active.viewportY);
			view.hidden = true;
			needsRestore = true;
			clearTimeout(retry);
			retry = undefined;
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
			host.remove();
			expiry = setTimeout(dispose, KEEP_MS);
			// The newest hidden last; past KEEP_MAX the oldest go.
			kept.delete(terminal);
			kept.set(terminal, view);
			let hidden = [...kept.values()].filter((each) => each.hidden).length;
			for (const each of [...kept.values()])
				if (hidden > KEEP_MAX && each.hidden) {
					each.dispose();
					hidden -= 1;
				}
		}
		function dispose() {
			if (stopped) return;
			stopped = true;
			if (kept.get(terminal) === view) kept.delete(terminal);
			clearTimeout(retry);
			clearTimeout(expiry);
			clearTimeout(copiedTimer);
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
			// Release GPU WebGL context immediately when the terminal view is finally destroyed.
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
			socket?.close();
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
					data-active={ui.hasSelection || ui.copied ? "true" : "false"}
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
