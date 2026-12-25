// A Rex terminal on the page: xterm.js fed by the attach socket (`attach.ts`), sized to its box. The size goes to Rex,
// which applies it where no Rex app owns the terminal; the size Rex says back is the one drawn. A dropped socket attaches
// again; a terminal Rex closed, or a caller who isn't an owner, ends it.

import { useAction, useHeld, useMessages } from "@earendil-works/pi-roam/v1/web";
import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import { Terminal } from "@xterm/xterm";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { copyText, keyAction } from "./clipboard.ts";
import { type RexTerminal, RexTerminals } from "./contract.ts";
import { SYMBOLS_FAMILY, SYMBOLS_FONT_PATH } from "./font-path.ts";
import styles from "./launcher.module.css";
import { messages } from "./messages.ts";
import { socketUrl } from "./socket-url.ts";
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
		`${XTERM_CSS} .xterm .xterm-width-cache-measure-container { position: absolute; top: 0; left: -9999em; visibility: hidden; pointer-events: none; } @font-face { font-family: "${SYMBOLS_FAMILY}"; src: url("${SYMBOLS_FONT_PATH}") format("woff2"); font-display: block; unicode-range: U+23FB-23FE, U+2665, U+26A1, U+2B58, U+E000-F8FF, U+F0000-FFFFD; }`,
	);
	document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
}

const FONT_SIZE = 13;
const MIN_FONT_SIZE = 7;

/** One of Rex's theme colors (`RRGGBB` or `#RRGGBB`) as an xterm theme entry; nothing where it isn't one. */
function colorOf(name: "background" | "foreground" | "cursor", value: unknown): Record<string, string> {
	if (typeof value !== "string" || !/^#?[0-9a-fA-F]{6}$/.test(value)) return {};
	return { [name]: value.startsWith("#") ? value : `#${value}` };
}

type Status =
	| { readonly kind: "connecting" }
	| { readonly kind: "live" }
	| { readonly kind: "said"; readonly text: string };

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
	for (const osc of [4, 10, 11, 12, 17, 19, 104]) parser.registerOscHandler(osc, (data) => data.includes("?"));
}

export function RexTerminalView({ terminal }: { readonly terminal: RexTerminal }) {
	const { t } = useMessages(messages);
	const hold = useHeld(RexTerminals, {}, NO_READ);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const { overlap } = useAction(held);
	const box = useRef<HTMLDivElement>(null);
	const [status, setStatus] = useState<Status>({ kind: "connecting" });
	const attach = useEffectEvent(() =>
		held === undefined
			? Promise.resolve({ kind: "failed" as const, error: t("noTerminals") })
			: overlap((ctx) => held.plain.attach({ terminal }, ctx)),
	);
	const ready = held !== undefined;
	// biome-ignore lint/correctness/useExhaustiveDependencies: a new terminal is a new view; texts are read as they show.
	useEffect(() => {
		const element = box.current;
		if (!ready || element === null) return;
		addStyle();
		// A terminal's own colors, never the page's: Rex sends them only where they aren't its built-in ones, and a light
		// page's text would be dark on the terminal's dark ground.
		const term = new Terminal({
			cursorBlink: true,
			fontFamily: FONTS,
			fontSize: FONT_SIZE,
			scrollback: 10_000,
			theme: { background: "#2e3440", foreground: "#d8dee9", cursor: "#d8dee9" },
		});
		answerNothing(term);
		// Copy and paste as Windows Terminal does (clipboard.ts).
		const copySelection = () => {
			const text = term.getSelection();
			if (text === "") return;
			void copyText(text);
			term.clearSelection();
		};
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
			if (term.hasSelection()) return copySelection();
			navigator.clipboard
				?.readText()
				.then((text) => {
					if (text !== "") term.paste(text);
				})
				.catch(() => {});
		};
		element.addEventListener("contextmenu", rightClick);
		const fit = new FitAddon();
		term.loadAddon(fit);
		term.open(element);
		// Drawn on a canvas: xterm's DOM renderer styles its cells and colors with `<style>` elements, which Pi's page
		// drops (its CSP), leaving the text in the page's color. Without WebGL the DOM renderer is what remains.
		let webgl: WebglAddon | undefined;
		try {
			const addon = new WebglAddon();
			addon.onContextLoss(() => {
				addon.dispose();
				if (webgl === addon) webgl = undefined;
			});
			term.loadAddon(addon);
			webgl = addon;
		} catch {
			webgl = undefined;
		}
		let socket: WebSocket | undefined;
		let stopped = false;
		let retry: ReturnType<typeof setTimeout> | undefined;
		const sendSize = () => {
			if (socket?.readyState === WebSocket.OPEN)
				socket.send(JSON.stringify({ t: "size", cols: term.cols, rows: term.rows }));
		};
		/** The size Rex last said, when it isn't the one asked (a Rex app owns the terminal). */
		let theirs: { readonly cols: number; readonly rows: number } | undefined;
		/** Draws Rex's size inside the box: the font as large as fits, at most the usual. */
		const fitTheirs = () => {
			if (theirs === undefined) return;
			term.options.fontSize = FONT_SIZE;
			const room = fit.proposeDimensions();
			if (room !== undefined && room.cols > 0 && room.rows > 0) {
				// One column spare: a scaled cell rounds up, and the last one would be cut.
				const scale = Math.min(1, (room.cols - 1) / theirs.cols, room.rows / theirs.rows);
				term.options.fontSize = Math.max(MIN_FONT_SIZE, Math.floor(FONT_SIZE * scale * 10) / 10);
			}
			if (term.cols !== theirs.cols || term.rows !== theirs.rows) term.resize(theirs.cols, theirs.rows);
		};
		const refit = () => {
			// Asked anew at the usual font: Rex answers with the size that applies.
			theirs = undefined;
			term.options.fontSize = FONT_SIZE;
			try {
				fit.fit();
			} catch {
				// Not laid out yet: the next resize fits it.
			}
			sendSize();
		};
		const observer = new ResizeObserver(refit);
		observer.observe(element);
		const typed = term.onData((data) => {
			if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ t: "in", d: data }));
		});
		const connect = async () => {
			const answer = await attach();
			if (stopped) return;
			if (answer.kind !== "done") {
				setStatus({ kind: "said", text: "error" in answer ? String(answer.error) : t("noTerminals") });
				retry = setTimeout(connect, RETRY_MS * 2);
				return;
			}
			const opened = new WebSocket(socketUrl(answer.value.url, location));
			opened.binaryType = "arraybuffer";
			socket = opened;
			opened.onmessage = ({ data }) => {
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
				};
				if (said.t === "init") {
					term.reset();
					term.write(said.vt ?? "");
					setStatus({ kind: "live" });
					refit();
				} else if (said.t === "resize" && typeof said.cols === "number" && typeof said.rows === "number") {
					if (said.cols !== term.cols || said.rows !== term.rows || theirs !== undefined) {
						theirs = { cols: said.cols, rows: said.rows };
						fitTheirs();
					}
				} else if (said.t === "theme") {
					term.options.theme = {
						...term.options.theme,
						...colorOf("background", said.background),
						...colorOf("foreground", said.foreground),
						...colorOf("cursor", said.cursor),
					};
				} else if (said.t === "exit") setStatus({ kind: "said", text: t("exited", String(said.code ?? "")) });
				else if (said.t === "error") setStatus({ kind: "said", text: said.message ?? t("noTerminals") });
			};
			opened.onclose = ({ code }) => {
				if (stopped || socket !== opened) return;
				if (code === CLOSE_GONE) return setStatus({ kind: "said", text: t("gone") });
				if (code === CLOSE_FORBIDDEN) return setStatus({ kind: "said", text: t("ownersOnly") });
				setStatus({ kind: "connecting" });
				retry = setTimeout(connect, RETRY_MS);
			};
		};
		// Measured with the fonts in: a fallback's cells would size the terminal wrong.
		const icons = document.fonts.load(`13px "${SYMBOLS_FAMILY}"`, "").catch(() => []);
		void Promise.all([icons, document.fonts.ready]).then(() => {
			if (stopped) return;
			// Glyphs drawn before the fonts came in are drawn again with them.
			webgl?.clearTextureAtlas();
			refit();
			void connect();
		});
		return () => {
			stopped = true;
			clearTimeout(retry);
			observer.disconnect();
			element.removeEventListener("contextmenu", rightClick);
			typed.dispose();
			socket?.close();
			term.dispose();
		};
	}, [ready, terminal]);
	return (
		<div className={styles.rex} data-rex-terminal={terminal}>
			{status.kind === "live" ? null : (
				<p className={styles.rexStatus} data-rex-status={status.kind}>
					{status.kind === "connecting" ? t("connecting") : status.text}
				</p>
			)}
			<div className={styles.rexScreen} ref={box} />
		</div>
	);
}
