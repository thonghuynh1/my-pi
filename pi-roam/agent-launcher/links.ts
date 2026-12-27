// Detecting and parsing clickable links inside a Rex terminal (both OSC 8 hyperlinks and plain-text URLs / file paths)
// so Ctrl+click (or Cmd+click on macOS) opens URLs in a browser tab and files in Pi Roam's File pane at the right line.

export type LinkTarget =
	| { readonly kind: "url"; readonly url: string }
	| { readonly kind: "file"; readonly path: string; readonly line?: number; readonly column?: number };

export type FoundLink = {
	readonly start: number;
	readonly end: number;
	readonly text: string;
	readonly target: LinkTarget;
};

const KNOWN_EXTENSIONS = new Set([
	"ts",
	"tsx",
	"js",
	"jsx",
	"mjs",
	"cjs",
	"mts",
	"cts",
	"json",
	"jsonc",
	"md",
	"mdx",
	"css",
	"scss",
	"less",
	"html",
	"htm",
	"svg",
	"xml",
	"yaml",
	"yml",
	"toml",
	"ini",
	"cfg",
	"conf",
	"env",
	"txt",
	"log",
	"csv",
	"sql",
	"prisma",
	"graphql",
	"gql",
	"py",
	"pyi",
	"rb",
	"go",
	"rs",
	"java",
	"kt",
	"kts",
	"cs",
	"csproj",
	"sln",
	"fs",
	"vb",
	"c",
	"h",
	"cc",
	"cpp",
	"cxx",
	"hpp",
	"hh",
	"swift",
	"m",
	"mm",
	"zig",
	"lua",
	"php",
	"sh",
	"bash",
	"zsh",
	"fish",
	"ps1",
	"psm1",
	"cmd",
	"bat",
	"vue",
	"svelte",
	"astro",
	"dockerfile",
	"lock",
	"png",
	"jpg",
	"jpeg",
	"gif",
	"webp",
	"bmp",
	"ico",
	"pdf",
	"mp3",
	"wav",
	"mp4",
	"webm",
]);

const HTTP_URL = /^(?:https?:\/\/|mailto:)/i;
const FILE_URI = /^file:\/\//i;
const WINDOWS_ABS = /^[A-Za-z]:[\\/]/;
const POSIX_OR_REL = /^(?:~\/|\.\.?\/|\/)/;

/** Trims trailing sentence punctuation and unbalanced closing brackets from a matched token. */
function trimTrailing(raw: string): string {
	let text = raw;
	while (text.length > 0) {
		const last = text[text.length - 1];
		if (last === "." || last === "," || last === ";" || last === "!" || last === "?" || last === "'" || last === '"' || last === "`") {
			text = text.slice(0, -1);
			continue;
		}
		if (last === ":" && !/^[A-Za-z]:$/.test(text)) {
			text = text.slice(0, -1);
			continue;
		}
		if (last === ")" && count(text, "(") < count(text, ")")) {
			text = text.slice(0, -1);
			continue;
		}
		if (last === "]" && count(text, "[") < count(text, "]")) {
			text = text.slice(0, -1);
			continue;
		}
		if (last === "}" && count(text, "{") < count(text, "}")) {
			text = text.slice(0, -1);
			continue;
		}
		break;
	}
	return text;
}

function count(text: string, char: string): number {
	let total = 0;
	for (let i = 0; i < text.length; i += 1) if (text[i] === char) total += 1;
	return total;
}

/** Splits optional `:line`, `:line:col`, `(line,col)`, `(line)`, or `#Lline[Ccol]` from the end of a file path. */
function splitPosition(raw: string): { readonly path: string; readonly line?: number; readonly column?: number } {
	let path = raw;
	let line: number | undefined;
	let column: number | undefined;

	const hash = path.match(/#L(\d+)(?:C(\d+))?(?:-L?\d+(?:C\d+)?)?$/i);
	if (hash !== null) {
		path = path.slice(0, hash.index);
		line = Number(hash[1]);
		if (hash[2] !== undefined) column = Number(hash[2]);
		return { path, ...(line > 0 ? { line } : {}), ...(column !== undefined && column > 0 ? { column } : {}) };
	}

	const parens = path.match(/\((\d+)(?:,(\d+))?\)$/);
	if (parens !== null) {
		path = path.slice(0, parens.index);
		line = Number(parens[1]);
		if (parens[2] !== undefined) column = Number(parens[2]);
		return { path, ...(line > 0 ? { line } : {}), ...(column !== undefined && column > 0 ? { column } : {}) };
	}

	const colon = path.match(/:(\d+)(?::(\d+))?$/);
	if (colon !== null && (colon.index ?? 0) > 2) {
		path = path.slice(0, colon.index);
		line = Number(colon[1]);
		if (colon[2] !== undefined) column = Number(colon[2]);
		return { path, ...(line > 0 ? { line } : {}), ...(column !== undefined && column > 0 ? { column } : {}) };
	}

	return { path };
}

function decodeFileUri(uri: string): { readonly path: string; readonly line?: number; readonly column?: number } | undefined {
	let parsed: URL;
	try {
		parsed = new URL(uri);
	} catch {
		return undefined;
	}
	if (parsed.protocol !== "file:") return undefined;
	let pathname: string;
	try {
		pathname = decodeURIComponent(parsed.pathname);
	} catch {
		pathname = parsed.pathname;
	}
	// file:///F:/MyWork/foo.ts -> F:/MyWork/foo.ts
	if (/^\/[A-Za-z]:[\\/]/.test(pathname)) pathname = pathname.slice(1);
	else if (parsed.hostname !== "" && parsed.hostname !== "localhost") pathname = `//${parsed.hostname}${pathname}`;
	if (pathname === "") return undefined;
	const combined = parsed.hash ? `${pathname}${parsed.hash}` : pathname;
	const pos = splitPosition(combined);
	if (pos.path === "") return undefined;
	return pos;
}

function hasKnownExtension(path: string): boolean {
	const name = path.split(/[\\/]/).at(-1) ?? "";
	const dot = name.lastIndexOf(".");
	if (dot <= 0 || dot === name.length - 1) return false;
	return KNOWN_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}

/** Parses an OSC 8 URI or plain-text token into a safe URL or file target, or undefined if not a link. */
export function parseLinkTarget(raw: string): LinkTarget | undefined {
	const trimmed = trimTrailing(raw.trim().replace(/^["'`<]+/, "").replace(/["'`>]+$/, ""));
	if (trimmed === "") return undefined;
	if (HTTP_URL.test(trimmed)) return { kind: "url", url: trimmed };
	if (FILE_URI.test(trimmed)) {
		const decoded = decodeFileUri(trimmed);
		return decoded === undefined ? undefined : { kind: "file", ...decoded };
	}
	// Block other URI schemes (javascript:, data:, vbscript:, etc.).
	if (/^[A-Za-z][A-Za-z0-9+.-]{1,}:/.test(trimmed) && !WINDOWS_ABS.test(trimmed)) return undefined;

	const pos = splitPosition(trimmed);
	const { path } = pos;
	if (path === "" || path === "/" || path === "." || path === "..") return undefined;

	if (WINDOWS_ABS.test(path)) {
		// Require something beyond bare drive root like `C:\`
		if (path.length <= 3) return undefined;
		return { kind: "file", ...pos };
	}
	if (POSIX_OR_REL.test(path)) {
		// Reject tiny ambiguous tokens like `/a` or `/agents` unless they have an extension, nested slash, or line number.
		const parts = path.split("/").filter(Boolean);
		if (path.startsWith("/") && parts.length < 2 && !hasKnownExtension(path) && pos.line === undefined) return undefined;
		return { kind: "file", ...pos };
	}
	// Relative path with directory separator (e.g. `src/app.tsx`, `.scratch/foo/plan.md`)
	if (path.includes("/") || path.includes("\\")) {
		const normalized = path.replaceAll("\\", "/");
		const parts = normalized.split("/").filter(Boolean);
		if (parts.length < 2) return undefined;
		if (!hasKnownExtension(normalized) && pos.line === undefined && !normalized.startsWith(".")) return undefined;
		return { kind: "file", ...pos };
	}
	// Bare filename with known code/doc extension (e.g. `rex-view.tsx:42`, `plan.spec.json`)
	if (hasKnownExtension(path)) return { kind: "file", ...pos };
	return undefined;
}

const MAX_LINK_LINE = 1200;

const LINE_CANDIDATES = [
	// 1. Explicit URLs and file:// URIs (highest priority so paths inside URLs aren't split).
	/\b(?:https?:\/\/|file:\/\/\/)[^\s"'`<>]+/gi,
	// 2. Windows absolute paths (e.g. F:\MyWork\foo\bar.ts:42:10 or F:/MyWork/foo.md)
	/(?<![A-Za-z0-9_])[A-Za-z]:[\\/][^\s"'`<>|[\]{},;]+/g,
	// 3. Home / relative / POSIX / nested repo paths (e.g. ~/foo.md, ./src/a.ts:12, .scratch/a/b.json, app/lib/x.ts)
	/(?<![A-Za-z0-9_:@/\\])(?:~\/|\.\.?\/|\/|[A-Za-z0-9_.-]+\/)[A-Za-z0-9_.@+~/-]+(?:\(\d+(?:,\d+)?\)|:\d+(?::\d+)?|#L\d+(?:C\d+)?)?/g,
	// 4. Bare filenames with known extensions (e.g. rex-view.tsx:42, package.json, README.md)
	/(?<![A-Za-z0-9_./\\-])[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+){1,8}(?:\(\d+(?:,\d+)?\)|:\d+(?::\d+)?|#L\d+(?:C\d+)?)?/g,
] as const;

/** Finds all non-overlapping URLs and file paths in `text`, in left-to-right order. */
export function findLinksInLine(text: string): readonly FoundLink[] {
	if (text.length === 0 || text.length > MAX_LINK_LINE || text.trim() === "") return [];
	const found: FoundLink[] = [];
	const overlaps = (start: number, end: number) => found.some((each) => start < each.end && end > each.start);

	for (const pattern of LINE_CANDIDATES) {
		pattern.lastIndex = 0;
		for (const match of text.matchAll(pattern)) {
			const start = match.index ?? 0;
			const trimmed = trimTrailing(match[0]);
			if (trimmed === "") continue;
			const end = start + trimmed.length;
			if (overlaps(start, end)) continue;
			const target = parseLinkTarget(trimmed);
			if (target === undefined) continue;
			found.push({ start, end, text: trimmed, target });
		}
	}

	found.sort((a, b) => a.start - b.start);
	return found;
}

/** Short human-readable label for the hover hint pill. */
export function labelForTarget(target: LinkTarget): string {
	if (target.kind === "url") return target.url;
	return target.line === undefined ? target.path : `${target.path}:${target.line}`;
}
