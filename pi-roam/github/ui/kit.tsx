// The small pieces every tab draws with (Herdr's issues mod's helpers): status pills, id badges, label chips, avatars,
// segment chips and the table's cells. Colours are GitHub's own for states, the theme's for everything else.

import type { ReactNode } from "react";
import { Glyph, type GlyphName } from "./glyph.tsx";
import styles from "./github.module.css";

export const GITHUB_COLORS = {
	open: "#3fb950",
	done: "#a371f7",
	skipped: "#8b949e",
	fail: "#f85149",
	pending: "#d29922",
	orange: "#db6d28",
	link: "#4493f8",
} as const;

export type Status = { readonly label: string; readonly color: string; readonly glyph: GlyphName };

/** An issue's or PR's state as the list shows it. */
export function statusOf(
	item: { readonly state?: string; readonly stateReason?: string | null; readonly isDraft?: boolean },
	pr: boolean,
): Status {
	if (pr) {
		if (item.state === "MERGED") return { label: "Merged", color: GITHUB_COLORS.done, glyph: "merge" };
		if (item.state === "CLOSED") return { label: "Closed", color: GITHUB_COLORS.skipped, glyph: "pull-closed" };
		if (item.isDraft) return { label: "Draft", color: GITHUB_COLORS.skipped, glyph: "draft" };
		return { label: "Open", color: GITHUB_COLORS.open, glyph: "pull" };
	}
	if (item.state === "OPEN") return { label: "Open", color: GITHUB_COLORS.open, glyph: "issue" };
	if (item.stateReason === "NOT_PLANNED") return { label: "Closed", color: GITHUB_COLORS.skipped, glyph: "skipped" };
	return { label: "Closed", color: GITHUB_COLORS.done, glyph: "done" };
}

/** A state pill; a button with a chevron when `onClick`. */
export function Pill({ status, onClick }: { readonly status: Status; readonly onClick?: () => void }) {
	const style = { color: status.color, borderColor: `${status.color}99`, background: `${status.color}1a` };
	const inner = (
		<>
			<Glyph name={status.glyph} size={12} />
			<span>{status.label}</span>
			{onClick === undefined ? null : <Glyph name="chevron" size={11} />}
		</>
	);
	return onClick === undefined ? (
		<span className={styles.pill} style={style}>
			{inner}
		</span>
	) : (
		<button
			className={styles.pill}
			onClick={(event) => {
				event.stopPropagation();
				onClick();
			}}
			style={style}
			type="button"
		>
			{inner}
		</button>
	);
}

/** `#12` in a bordered badge with its kind's glyph. */
export function IdBadge({ number, glyph }: { readonly number: number; readonly glyph: GlyphName }) {
	return (
		<span className={styles.idBadge}>
			<Glyph name={glyph} size={13} />#{number}
		</span>
	);
}

/** A GitHub label in its colour. */
export function LabelChip({ label }: { readonly label: { readonly name: string; readonly color?: string } }) {
	const color = label.color ? `#${label.color.replace(/^#/, "")}` : GITHUB_COLORS.skipped;
	return (
		<span className={styles.label} style={{ color, borderColor: `${color}80`, background: `${color}22` }}>
			{label.name}
		</span>
	);
}

/** A person's GitHub picture, their initial while it can't load. */
export function Avatar({ login, size = 22, url }: { readonly login: string; readonly size?: number; readonly url?: string }) {
	const name = login.replace(/^app\//, "");
	return (
		<span className={styles.avatar} style={{ inlineSize: size, blockSize: size }} title={name}>
			<span aria-hidden="true">{name.slice(0, 1).toUpperCase()}</span>
			<img
				alt=""
				loading="lazy"
				onError={(event) => {
					event.currentTarget.style.display = "none";
				}}
				src={url ?? `https://github.com/${encodeURIComponent(name.replace(/\[bot\]$/, ""))}.png?size=${size * 2}`}
			/>
		</span>
	);
}

/** A segment chip (Dashboard, Issues, Open, Assigned to me…). */
export function Segment({
	on,
	onClick,
	children,
}: {
	readonly on: boolean;
	readonly onClick: () => void;
	readonly children: ReactNode;
}) {
	return (
		<button aria-pressed={on} className={styles.segment} data-on={on ? "" : undefined} onClick={onClick} type="button">
			{children}
		</button>
	);
}

/** A bordered button: text and glyphs, `square` for a glyph alone, `solid` for the main action. */
export function Btn({
	onClick,
	children,
	label,
	square = false,
	solid = false,
	disabled = false,
}: {
	readonly onClick: () => void;
	readonly children: ReactNode;
	readonly label?: string;
	readonly square?: boolean;
	readonly solid?: boolean;
	readonly disabled?: boolean;
}) {
	return (
		<button
			aria-label={label}
			className={styles.btn}
			data-solid={solid ? "" : undefined}
			data-square={square ? "" : undefined}
			disabled={disabled}
			onClick={(event) => {
				event.stopPropagation();
				onClick();
			}}
			title={label}
			type="button"
		>
			{children}
		</button>
	);
}

/** The spinner a loading control shows. */
export function Spinner({ size = 16 }: { readonly size?: number }) {
	return <span aria-hidden="true" className={styles.spinner} style={{ inlineSize: size, blockSize: size }} />;
}

/** A quiet centred line in an empty list. */
export function Empty({ children }: { readonly children: ReactNode }) {
	return <div className={styles.empty}>{children}</div>;
}

/** An error line. */
export function ErrorText({ children }: { readonly children: ReactNode }) {
	return children ? <div className={styles.error}>{children}</div> : null;
}

/** Copies `text` to the clipboard. */
export function copy(text: string): void {
	void navigator.clipboard?.writeText(text).catch(() => {});
}
