// The button under a session's chat field: which agent to start there.

import { Button } from "@earendil-works/elanor-react";
import { TerminalIcon, useMessages } from "@earendil-works/pi-roam/v1/web";
import type { ComposerButtonProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { showSheet } from "./asked.ts";
import styles from "./launcher.module.css";
import { messages } from "./messages.ts";

/** The button; nothing outside a session, where there is no folder yet. */
export function ComposerButton({ where }: ComposerButtonProps) {
	const { t } = useMessages(messages);
	const { session } = where;
	if (session === undefined) return null;
	return (
		<Button
			className={styles.button}
			data-agent-launcher=""
			density="compact"
			hierarchy="tertiary"
			iconStart={<TerminalIcon />}
			onClick={() => showSheet({ kind: "session", session })}
		>
			{t("button")}
		</Button>
	);
}
