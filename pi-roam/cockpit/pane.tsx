// The cockpit beside the chat: the plan worked on at a glance, code-viewer's own cockpit of it below.

import { Button } from "@earendil-works/elanor-react";
import { ErrorLine, plugin, useHeld, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useConversationLocation } from "@earendil-works/pi-roam/v1/web/sessions";
import type { SideCommandsProps, SidePartProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useEffectEvent, useState } from "react";
import styles from "./cockpit.module.css";
import { Cockpit, HasCockpit } from "./contract.ts";
import { Glance } from "./glance.tsx";
import { messages } from "./messages.ts";

export const CockpitPane = plugin("tp.cockpit").sidePart<undefined>("cockpit");

const READ = ["status", "problem", "plans", "url"] as const;
const HAS = ["has"] as const;
/** Narrower than this a view beside the chat would take its place. */
const ROOM = "(min-width: 1000px)";

export function CockpitView({ session, conversation }: SidePartProps<undefined>) {
	const { t } = useMessages(messages);
	const where = useConversationLocation(session, conversation);
	if (where.kind === "failed") return <ErrorLine text={where.error} />;
	if (where.kind !== "ready") return <p className={styles.note}>{t("loading")}</p>;
	const folder = where.chosen?.folder;
	if (folder == null || folder === "") return <p className={styles.note}>{t("noFolder")}</p>;
	return <OfFolder folder={folder} key={folder} />;
}

function OfFolder({ folder }: { readonly folder: string }) {
	const { t } = useMessages(messages);
	const hold = useHeld(Cockpit, { folder }, READ);
	/** The plan picked; none: the one changed last, whichever that is. */
	const [picked, pick] = useState<string>();
	if (hold.kind === "unavailable") return <p className={styles.note}>{t("unavailable")}</p>;
	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
	if (hold.kind !== "ready") return <p className={styles.note}>{t("loading")}</p>;
	const { status, problem, plans, url } = hold.held.data;
	const plan = plans.find(({ id }) => id === picked) ?? plans[0];
	if (status === "none") return <p className={styles.note}>{t("none")}</p>;
	const failed = status === "failed" ? <ErrorLine text={`${t("failed")} ${problem}`} /> : null;
	if (plan === undefined) return failed ?? <p className={styles.note}>{t("loading")}</p>;
	return (
		<div className={styles.pane} data-cockpit={plan.id}>
			{failed}
			<Glance key={plan.id} onPick={pick} plan={plan} plans={plans} />
			{location.hostname === "127.0.0.1" || location.hostname === "localhost" ? (
				<Framed url={`${url}&plan=${encodeURIComponent(plan.id)}`} />
			) : (
				<p className={styles.note}>{t("elsewhere")}</p>
			)}
		</div>
	);
}

/**
 * code-viewer's page. What a page may frame is set as it loads: one loaded before the plugin was there refuses it, and
 * says so here, with the reload that helps, rather than in the browser's words.
 */
function Framed({ url }: { readonly url: string }) {
	const { t } = useMessages(messages);
	const [refused, refuse] = useState(false);
	const { origin } = new URL(url);
	useEffect(() => {
		const heard = (event: SecurityPolicyViolationEvent) => {
			if (event.effectiveDirective === "frame-src" && event.blockedURI.startsWith(origin)) refuse(true);
		};
		document.addEventListener("securitypolicyviolation", heard);
		return () => document.removeEventListener("securitypolicyviolation", heard);
	}, [origin]);
	if (!refused) return <iframe className={styles.frame} src={url} title={t("frame")} />;
	return (
		<div className={styles.refused} data-cockpit-refused="">
			<p>{t("refused")}</p>
			<Button hierarchy="primary" onClick={() => location.reload()}>
				{t("reload")}
			</Button>
		</div>
	);
}

const openedKey = (session: string) => `tp.cockpit.opened:${session}`;

/** Opens the cockpit beside a session's chat, once a session: closed, it stays closed. */
export function OpensItself({ session, conversation, open }: SideCommandsProps<undefined>) {
	const where = useConversationLocation(session, conversation);
	const folder = where.kind === "ready" ? where.chosen?.folder : undefined;
	if (folder == null || folder === "" || localStorage.getItem(openedKey(session)) !== null) return null;
	return <OpensFor folder={folder} onHas={() => open(undefined, { focus: false })} session={session} />;
}

function OpensFor({
	session,
	folder,
	onHas,
}: {
	readonly session: string;
	readonly folder: string;
	readonly onHas: () => void;
}) {
	const hold = useHeld(HasCockpit, { folder }, HAS);
	const has = hold.kind === "ready" && hold.held.data.has;
	const show = useEffectEvent(() => {
		if (!matchMedia(ROOM).matches || localStorage.getItem(openedKey(session)) !== null) return;
		localStorage.setItem(openedKey(session), "1");
		onHas();
	});
	useEffect(() => {
		if (has) show();
	}, [has]);
	return null;
}
