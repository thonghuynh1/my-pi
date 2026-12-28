// The GitHub line in the sidebar's header, right under the Inbox: opens the GitHub modal over the page, with how many
// PRs on your radar have feedback you haven't seen. A button like the header's other lines, so the sidebar's look
// (the Orca sidebar's or the stock one) styles it the same.

import { Button } from "@earendil-works/elanor-react";
import { openModalRoute } from "@earendil-works/pi-roam/v1/web/kit";
import { Glyph } from "./glyph.tsx";
import styles from "./github.module.css";
import { useGitHubCount } from "./host.tsx";
import { GitHubModalRoute } from "./route.ts";

export function GitHubButton() {
	const count = useGitHubCount();
	return (
		<Button
			className={styles.railButton}
			data-github-open=""
			hierarchy="tertiary"
			iconStart={<Glyph name="github" size={20} />}
			onClick={() => openModalRoute(GitHubModalRoute, ["dashboard"])}
		>
			<span className={styles.railLine}>
				<span className={styles.buttonLabel}>GitHub</span>
				{count ? (
					<span
						className={styles.buttonCount}
						title={`${count} PR${count === 1 ? "" : "s"} with feedback you haven't seen`}
					>
						{count}
					</span>
				) : null}
			</span>
		</Button>
	);
}
