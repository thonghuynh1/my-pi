// A workspace's own view: the coding app's start composer at it.

import type { WorkspaceViewProps } from "@earendil-works/pi-roam/v1/web";
import { StartComposer } from "@earendil-works/pi-roam/v1/web/coding";
import styles from "./workspaces.module.css";

export function WorkspaceScreen({ workspace }: WorkspaceViewProps) {
	return (
		<div className={styles.screen}>
			<StartComposer place={workspace} />
		</div>
	);
}
