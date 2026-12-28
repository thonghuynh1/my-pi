// The GitHub modal route (Herdr's Issues dialog): a large modal over any page, its top bar (close, GitHub, where), the
// tabs (Dashboard, Issues, PRs, Reviews) with the repo picker, and the tab's card; an issue or PR open in it shows its
// viewer instead, Back returning to the tab.

import { Modal } from "@earendil-works/elanor-react";
import { useOverlayCommandScope, CommandScopeProvider, type ModalRouteProps } from "@earendil-works/pi-roam/v1/web/kit";
import { Dashboard } from "./dashboard.tsx";
import { Glyph } from "./glyph.tsx";
import styles from "./github.module.css";
import { GitHubProvider, useGitHub } from "./host.tsx";
import { Btn, Empty, Segment } from "./kit.tsx";
import { ListTab } from "./list.tsx";
import { RepoPicker } from "./repo-picker.tsx";
import { ReviewsProvider, ReviewsTab } from "./reviews.tsx";
import type { GitHubRoute, Tab } from "./route.ts";
import { Viewer } from "./viewer.tsx";

export function GitHubModal({ route, close }: ModalRouteProps<GitHubRoute>) {
	const scope = useOverlayCommandScope();
	return (
		<Modal.Root
			onOpenChange={(open) => {
				if (!open) close();
			}}
			open
		>
			<Modal.Portal>
				<Modal.Backdrop variant="blur" />
				<Modal.Viewport>
					<Modal.Popup className={styles.modal} data-github-modal="" ref={scope.ref}>
						<CommandScopeProvider scope={scope}>
							<GitHubProvider close={close} route={route}>
								<ReviewsProvider>
									<Frame />
								</ReviewsProvider>
							</GitHubProvider>
						</CommandScopeProvider>
					</Modal.Popup>
				</Modal.Viewport>
			</Modal.Portal>
		</Modal.Root>
	);
}

const TAB_NAMES: Record<Tab, string> = {
	dashboard: "Dashboard",
	issues: "Issues",
	prs: "PRs",
	reviews: "Reviews",
};
/** The tabs that show one repo: the picker is theirs. */
const REPO_TABS: readonly Tab[] = ["issues", "prs"];

function Frame() {
	const host = useGitHub();
	const { tab, item } = host.route;
	const where = ["GitHub", host.me ? `@${host.me}` : null, REPO_TABS.includes(tab) ? host.repo : null]
		.filter(Boolean)
		.join(" · ");
	return (
		<div className={styles.frame}>
			<div className={styles.topBar}>
				<Modal.Close render={<button aria-label="Close" className={styles.close} type="button" />}>
					<Glyph name="close" size={18} />
				</Modal.Close>
				<span className={styles.mark}>
					<Glyph name="github" size={17} />
				</span>
				<Modal.Title className={styles.where}>{where}</Modal.Title>
				{host.notice && !host.starting ? (
					<button className={styles.starting} onClick={() => host.setNotice(null)} title="Dismiss" type="button">
						{host.notice}
					</button>
				) : null}
				{host.starting ? (
					<div className={styles.starting} data-failed={host.starting.error ? "" : undefined}>
						{host.starting.error ?? `Starting ${host.starting.item.repo}#${host.starting.item.number}…`}
					</div>
				) : null}
			</div>
			{item === undefined ? (
				<>
					<div className={styles.tabs}>
						{(Object.keys(TAB_NAMES) as Tab[]).map((each) => (
							<Segment key={each} on={tab === each} onClick={() => host.setTab(each)}>
								{TAB_NAMES[each]}
							</Segment>
						))}
						{!REPO_TABS.includes(tab) ? null : (
							<>
								<RepoPicker />
								{host.repo ? (
									<Btn
										label="Open on GitHub"
										onClick={() =>
											host.openUrl(
												`https://github.com/${host.repo}/${tab === "prs" ? "pulls" : "issues"}`,
											)
										}
										square
									>
										<Glyph name="external" />
									</Btn>
								) : null}
							</>
						)}
					</div>
					{tab === "dashboard" ? (
						<Dashboard />
					) : tab === "reviews" ? (
						<ReviewsTab />
					) : host.repo === null ? (
						<div className={styles.card}>
							<Empty>Choose a repository: the picker lists your projects' repos first.</Empty>
						</div>
					) : (
						<ListTab key={`${host.repo}|${tab}`} pr={tab === "prs"} repo={host.repo} />
					)}
				</>
			) : (
				<Viewer item={item} key={`${item.repo}#${item.number}`} />
			)}
		</div>
	);
}
