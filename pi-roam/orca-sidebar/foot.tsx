// The rail's foot: Settings, how many sessions there are and how many need the reader, and the things switch; collapsed,
// a column of icons. It also draws what only it is given or holds once: the Inbox, into the header's place for it, and
// the "Needs you" badge of the rows waiting.

import { Button, IconButton, Sidebar } from "@earendil-works/elanor-react";
import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import {
	ArchiveIcon,
	createPortal,
	DockToRightIcon,
	homePath,
	InboxIcon,
	PiMark,
	SettingsIcon,
	useLinkHref,
	useLinks,
	useMessages,
	usePageSlot,
} from "@earendil-works/pi-roam/v1/web";
import type { RailFootModel } from "@earendil-works/pi-roam/v1/web/coding";
import { useLayoutEffect } from "react";
import { ArchiveOpen } from "./archive.tsx";
import { focusNext } from "./header.tsx";
import { useInboxSlot } from "./inbox-slot.ts";
import { messages } from "./messages.ts";
import { countText, useTally } from "./sessions.ts";
import styles from "./sidebar.module.css";
import { useWaiting } from "./waiting.ts";

/** The foot over the coding app's model. */
export function OrcaFoot({ model }: { readonly model: RailFootModel }) {
	const waiting = useWaiting();
	const collapsed = model.frame.kind === "sidebar" && model.frame.collapsed;
	useNeedsYouBadges(waiting);
	return collapsed ? <Collapsed model={model} /> : <Expanded model={model} waiting={waiting} />;
}

/** The sidebar's or the drawer's foot. */
function Expanded({ model, waiting }: { readonly model: RailFootModel; readonly waiting: readonly WorkspaceId[] }) {
	const { t, locale } = useMessages(messages);
	const links = useLinks();
	const slot = useInboxSlot();
	const tally = useTally();
	const { inbox, settings, things } = model;
	const [first] = waiting;
	const turn = TURN[things.shown];
	return (
		<div className={styles.foot} data-orca-foot="">
			{inbox === undefined || slot === null
				? null
				: createPortal(
						<Button
							aria-label={inbox.label}
							aria-pressed={inbox.pressed}
							hierarchy="tertiary"
							iconStart={<InboxIcon />}
							onClick={inbox.toggle}
						>
							<span className={styles.grow}>{inbox.tip}</span>
							{waiting.length === 0 ? null : (
								<span className={styles.badge}>{waiting.length.toLocaleString(locale)}</span>
							)}
						</Button>,
						slot,
					)}
			{settings === undefined ? null : (
				<Button
					aria-pressed={settings.pressed}
					className={styles.settings}
					hierarchy="tertiary"
					iconStart={<SettingsIcon />}
					onClick={settings.toggle}
				>
					{t("settings")}
				</Button>
			)}
			<span className={styles.count}>
				{tally === undefined ? null : t("sessions", countText(tally, locale), tally.count === 1)}
			</span>
			{first === undefined ? null : (
				<button
					className={styles.needs}
					onClick={() => {
						if (model.frame.kind === "drawer") model.frame.close();
						links.open({ kind: "workspace", workspace: first });
					}}
					type="button"
				>
					{t("needYou", waiting.length.toLocaleString(locale), waiting.length === 1)}
				</button>
			)}
			<IconButton
				aria-label={t(turn.label)}
				className={styles.square}
				data-orca-things={things.shown}
				density="compact"
				hierarchy="tertiary"
				onClick={() => things.show(turn.next)}
				title={t(turn.label)}
			>
				<Layers path={turn.icon} />
			</IconButton>
		</div>
	);
}

/** The collapsed sidebar's column, under the coding app's New and Search. */
function Collapsed({ model: { inbox, settings } }: { readonly model: RailFootModel }) {
	const { t } = useMessages(messages);
	const href = useLinkHref();
	const [, setArchive] = usePageSlot(ArchiveOpen);
	return (
		<div className={styles.column} data-orca-foot="collapsed">
			{inbox === undefined ? null : (
				<IconButton
					aria-label={inbox.label}
					aria-pressed={inbox.pressed}
					className={styles.square}
					density="compact"
					hierarchy="tertiary"
					onClick={inbox.toggle}
					title={inbox.tip}
				>
					<InboxIcon />
					{inbox.waiting ? <span aria-hidden="true" className={styles.dot} /> : null}
				</IconButton>
			)}
			<Sidebar.Trigger
				aria-expanded={false}
				aria-label={t("archive")}
				// biome-ignore lint/a11y/useValidAriaValues: leaves out Elanor's toggle state; aria-expanded says it.
				aria-pressed={undefined}
				className={styles.square}
				data-orca-archive-icon=""
				onClick={() => {
					setArchive(true);
					focusNext("[data-orca-archive]");
				}}
				title={t("archive")}
			>
				<ArchiveIcon aria-hidden="true" />
			</Sidebar.Trigger>
			{settings === undefined ? null : (
				<IconButton
					aria-label={t("settings")}
					aria-pressed={settings.pressed}
					className={styles.square}
					density="compact"
					hierarchy="tertiary"
					onClick={settings.toggle}
					title={t("settings")}
				>
					<SettingsIcon />
				</IconButton>
			)}
			<Sidebar.Trigger
				aria-expanded={false}
				aria-label={t("expand")}
				// biome-ignore lint/a11y/useValidAriaValues: leaves out Elanor's toggle state; aria-expanded says it.
				aria-pressed={undefined}
				className={styles.square}
				data-orca-expand=""
				onClick={() => focusNext("[data-orca-collapse]")}
				title={t("expand")}
			>
				<DockToRightIcon aria-hidden="true" />
			</Sidebar.Trigger>
			<a aria-label={t("home")} className={styles.square} href={href(homePath([]))} title={t("home")}>
				<PiMark size={18} />
			</a>
		</div>
	);
}

/** An id as the store makes them: only such a one goes into a selector. */
const ID = /^[0-9a-z-]+$/i;

/**
 * The "Needs you" badge after each waiting session's name. The coding app's row takes its mark from the session plugin
 * alone, with no place for a second one, so the badge's words are a rule on the row's own id (sidebar.module.css draws
 * them). A stylesheet of the document's: the page's policy allows no inline `<style>`.
 */
function useNeedsYouBadges(waiting: readonly WorkspaceId[]): void {
	const { t } = useMessages(messages);
	const words = JSON.stringify(t("needsYouMark"));
	useLayoutEffect(() => {
		const rows = waiting.filter((id) => ID.test(id)).map((id) => `[data-coding-row="${id}"]`);
		if (rows.length === 0) return;
		const sheet = new CSSStyleSheet();
		sheet.replaceSync(`[data-coding-rail] :is(${rows.join(",")}) { --orca-needs: ${words}; }`);
		document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
		return () => {
			document.adoptedStyleSheets = document.adoptedStyleSheets.filter((each) => each !== sheet);
		};
	}, [waiting, words]);
}

/** Material's layers, one more for each step of what the rail shows, as the coding app draws them. */
function Layers({ path }: { readonly path: string }) {
	return (
		<svg aria-hidden="true" fill="currentColor" focusable="false" height={20} viewBox="0 -960 960 960" width={20}>
			<path d={path} />
		</svg>
	);
}

/** The things switch's turn from each state: its label says what a press does, its icon what the rail shows. */
const TURN = {
	none: {
		next: "content",
		label: "showContent",
		icon: "M480 -216L144 -480L480 -744L816 -480ZM480 -308L698.9 -480L480 -652L261.1 -480Z",
	},
	content: {
		next: "all",
		label: "showAllThings",
		icon: "M480 -312L144 -576L480 -840L816 -576ZM480 -404L698.9 -576L480 -748L261.1 -576ZM480 -120L144 -384L202 -430L480 -211.6L758 -430L816 -384Z",
	},
	all: {
		next: "none",
		label: "hideThings",
		icon: "M480 -394L180 -630L480 -866L780 -630ZM480 -486L663.1 -630L480 -774L296.9 -630ZM480 -244L180 -480L238 -526L480 -335.6L722 -526L780 -480ZM480 -94L180 -330L238 -376L480 -185.6L722 -376L780 -330Z",
	},
} as const;
