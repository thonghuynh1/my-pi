// The header's own parts, contributed beside the coding app's New and Search: the brand line (a link home, Collapse),
// the Inbox's place and the Archive.

import { Sidebar } from "@earendil-works/elanor-react";
import {
	DockToRightIcon,
	homePath,
	PiMark,
	useLinkHref,
	useMessages,
	useNarrowViewport,
} from "@earendil-works/pi-roam/v1/web";
import { placeInbox } from "./inbox-slot.ts";
import { messages } from "./messages.ts";
import styles from "./sidebar.module.css";

/** The brand line, drawn first by its CSS order; a phone's drawer has no Collapse. */
export function Brand() {
	const { t } = useMessages(messages);
	const href = useLinkHref();
	const narrow = useNarrowViewport();
	return (
		<div className={styles.brand}>
			<a aria-label={t("home")} className={styles.brandLink} href={href(homePath([]))}>
				<PiMark size={18} />
				<span>{t("brand")}</span>
			</a>
			{narrow ? null : (
				<Sidebar.Trigger
					aria-expanded
					aria-label={t("collapse")}
					// biome-ignore lint/a11y/useValidAriaValues: leaves out Elanor's toggle state; aria-expanded says it.
					aria-pressed={undefined}
					className={styles.square}
					data-orca-collapse=""
					onClick={() => focusNext("[data-orca-expand]")}
					title={t("collapse")}
				>
					<DockToRightIcon aria-hidden="true" />
				</Sidebar.Trigger>
			)}
		</div>
	);
}

/** Where the foot draws the Inbox. */
export function InboxPlace() {
	return <div className={styles.inboxPlace} ref={placeInbox} />;
}

/** The sidebar draws its other form after the press: the control that undoes it takes the focus. */
export function focusNext(selector: string): void {
	requestAnimationFrame(() => document.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true }));
}
