// The colors a terminal shown in Pi is drawn in: its own dark ones, or Rex's where Rex's are dark too. A light Rex theme
// (Rex follows Windows' light mode) would leave the agents, which draw for a dark ground, on white or unreadable light
// 256-color highlights (like palette index 236).

export type ThemeColors = {
	readonly background?: string;
	readonly foreground?: string;
	readonly cursor?: string;
	readonly cursorAccent?: string;
	readonly selectionBackground?: string;
	readonly selectionInactiveBackground?: string;
	readonly black?: string;
	readonly red?: string;
	readonly green?: string;
	readonly yellow?: string;
	readonly blue?: string;
	readonly magenta?: string;
	readonly cyan?: string;
	readonly white?: string;
	readonly brightBlack?: string;
	readonly brightRed?: string;
	readonly brightGreen?: string;
	readonly brightYellow?: string;
	readonly brightBlue?: string;
	readonly brightMagenta?: string;
	readonly brightCyan?: string;
	readonly brightWhite?: string;
	readonly extendedAnsi?: string[];
};

export type Colors = ThemeColors;

const ANSI_NAMES = [
	"black",
	"red",
	"green",
	"yellow",
	"blue",
	"magenta",
	"cyan",
	"white",
	"brightBlack",
	"brightRed",
	"brightGreen",
	"brightYellow",
	"brightBlue",
	"brightMagenta",
	"brightCyan",
	"brightWhite",
] as const;

/** Calm dark terminal palette used as the base theme, keeping ANSI hues legible on dark surfaces. */
export const DEFAULT_THEME: ThemeColors = {
	background: "#1a1d24",
	foreground: "#e2e6ef",
	cursor: "#82aaff",
	cursorAccent: "#1a1d24",
	selectionBackground: "rgba(130, 170, 255, 0.28)",
	selectionInactiveBackground: "rgba(130, 170, 255, 0.16)",
	black: "#232731",
	red: "#f7768e",
	green: "#9ece6a",
	yellow: "#e0af68",
	blue: "#7aa2f7",
	magenta: "#bb9af7",
	cyan: "#7dcfff",
	white: "#c0caf5",
	brightBlack: "#5c677d",
	brightRed: "#ff899d",
	brightGreen: "#b5e890",
	brightYellow: "#f0c674",
	brightBlue: "#8db0ff",
	brightMagenta: "#cba6f7",
	brightCyan: "#89ddff",
	brightWhite: "#f1f4fa",
};

/** One of Rex's theme colors (`RRGGBB` or `#RRGGBB`) as `#RRGGBB`; undefined where it isn't one. */
function hexOf(value: unknown): string | undefined {
	if (typeof value !== "string" || !/^#?[0-9a-fA-F]{6}$/.test(value)) return undefined;
	return value.startsWith("#") ? value : `#${value}`;
}

/** Whether `hex` is a dark color: its relative luminance (WCAG) under the middle. */
export function isDark(hex: string): boolean {
	const channel = (at: number) => {
		const c = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
		return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
	};
	return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5) < 0.2;
}

/** Standard xterm 256-color hex for index 16..255, matching `@xterm/xterm`'s `DEFAULT_ANSI_COLORS`. */
function defaultExtendedHex(index: number): string {
	const toHex = (n: number) => n.toString(16).padStart(2, "0");
	if (index >= 232) {
		const c = 8 + (index - 232) * 10;
		return `#${toHex(c)}${toHex(c)}${toHex(c)}`;
	}
	const steps = [0x00, 0x5f, 0x87, 0xaf, 0xd7, 0xff];
	const offset = index - 16;
	const r = steps[Math.floor(offset / 36) % 6] ?? 0;
	const g = steps[Math.floor(offset / 6) % 6] ?? 0;
	const b = steps[offset % 6] ?? 0;
	return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

/** Parses Rex's `"<index>=#RRGGBB"` palette entries into ANSI 0-15 named slots and xterm's `extendedAnsi` (16-255). */
function paletteOf(entries: unknown): Partial<ThemeColors> {
	if (!Array.isArray(entries)) return {};
	const ansi: Record<string, string> = {};
	const extended: (string | undefined)[] = [];
	let maxExtended = -1;
	for (const entry of entries) {
		if (typeof entry !== "string") continue;
		const eq = entry.indexOf("=");
		if (eq <= 0) continue;
		const index = Number(entry.slice(0, eq));
		if (!Number.isInteger(index) || index < 0 || index > 255) continue;
		const hex = hexOf(entry.slice(eq + 1));
		if (hex === undefined) continue;
		if (index < 16) {
			const name = ANSI_NAMES[index];
			if (name !== undefined) ansi[name] = hex;
		} else {
			const slot = index - 16;
			extended[slot] = hex;
			if (slot > maxExtended) maxExtended = slot;
		}
	}
	if (maxExtended < 0) return ansi;
	const extendedAnsi = Array.from({ length: maxExtended + 1 }, (_, i) => extended[i] ?? defaultExtendedHex(i + 16));
	return { ...ansi, extendedAnsi };
}

export type RexThemeMessage = {
	readonly background?: unknown;
	readonly foreground?: unknown;
	readonly cursor?: unknown;
	readonly palette?: unknown;
};

/** What of Rex's theme message to draw in: all of its colors (including 256-color palette) when its ground is dark, none when it is light. */
export function themeOf(said: RexThemeMessage): Colors {
	const background = hexOf(said.background);
	if (background !== undefined && !isDark(background)) return {};
	const colors: Record<string, unknown> = {};
	if (background !== undefined) {
		colors.background = background;
		colors.cursorAccent = background;
	}
	const foreground = hexOf(said.foreground);
	const cursor = hexOf(said.cursor);
	// Without a ground, only light text fits the dark one already there.
	if (foreground !== undefined && (background !== undefined || !isDark(foreground))) colors.foreground = foreground;
	if (cursor !== undefined && (background !== undefined || !isDark(cursor))) colors.cursor = cursor;
	// Only adopt Rex's 256-color palette when Rex explicitly confirmed a dark ground; a light palette inverts grays (e.g. 236 -> white).
	if (background !== undefined) Object.assign(colors, paletteOf(said.palette));
	return colors as Colors;
}

/** Full, self-contained dark xterm theme for a Rex `theme` message (resets cleanly to `DEFAULT_THEME` if Rex switches to light). */
export function resolveTheme(said: RexThemeMessage): ThemeColors {
	return { ...DEFAULT_THEME, ...themeOf(said) };
}
