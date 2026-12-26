// The colors a terminal shown in Pi is drawn in: its own dark ones, or Rex's where Rex's are dark too. A light Rex theme
// (Rex follows Windows' light mode) would leave the agents, which draw for a dark ground, on white.

export type Colors = { readonly background?: string; readonly foreground?: string; readonly cursor?: string };

/** Calm dark terminal palette used as the base theme, keeping ANSI hues legible on dark surfaces. */
export const DEFAULT_THEME = {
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
} as const;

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

/** What of Rex's theme message to draw in: all of its colors when its ground is dark, none when it is light. */
export function themeOf(said: {
	readonly background?: unknown;
	readonly foreground?: unknown;
	readonly cursor?: unknown;
}): Colors {
	const background = hexOf(said.background);
	if (background !== undefined && !isDark(background)) return {};
	const colors: { background?: string; foreground?: string; cursor?: string } = {};
	if (background !== undefined) colors.background = background;
	const foreground = hexOf(said.foreground);
	const cursor = hexOf(said.cursor);
	// Without a ground, only light text fits the dark one already there.
	if (foreground !== undefined && (background !== undefined || !isDark(foreground))) colors.foreground = foreground;
	if (cursor !== undefined && (background !== undefined || !isDark(cursor))) colors.cursor = cursor;
	return colors;
}
