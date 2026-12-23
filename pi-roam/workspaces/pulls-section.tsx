// The pull requests atop the sidebar, while the page is in a place one comes down to: its workspace, or a project or a
// session in it. Elsewhere it draws nothing.

import { IconButton } from "@earendil-works/elanor-react";
import { idOf, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { ErrorLine, RefreshIcon, useAction, useMessages, useThing, useThings } from "@earendil-works/pi-roam/v1/web";
import { useRoute } from "@earendil-works/pi-roam/v1/web/kit";
import { useEffect, useId, useState } from "react";
import { type Pull, PullRequests, type PullRequestsId, type PullsAnswer } from "./contract.ts";
import { placeOf } from "./here.ts";
import { messages } from "./messages.ts";
import styles from "./workspaces.module.css";

/** How often it asks again while the page is seen. */
const EVERY_MS = 120_000;
const READ = ["owner"] as const;
const FAILURES = { missing: "noGh", "signed-out": "signIn", failed: "githubFailed" } as const;

export function PullsSection() {
	const place = placeOf(useRoute());
	return place === undefined ? null : <PullsAt workspace={place} />;
}

function PullsAt({ workspace }: { readonly workspace: WorkspaceId }) {
	const things = useThings(workspace, { kind: PullRequests });
	// The nearest one: a project's own wins over its workspace's.
	const row = things.kind === "ready" ? things.rows.at(-1) : undefined;
	const thing = row === undefined ? undefined : idOf(PullRequests, row);
	if (thing === undefined) return null;
	return <PullsOf key={thing} thing={thing} workspace={workspace} />;
}

function PullsOf({ workspace, thing }: { readonly workspace: WorkspaceId; readonly thing: PullRequestsId }) {
	const { t } = useMessages(messages);
	const title = useId();
	const hold = useThing(PullRequests, workspace, thing, READ);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const read = held?.can.read;
	const owner = held?.data.owner;
	const { overlap, error, pending } = useAction(held);
	const [answer, setAnswer] = useState<PullsAnswer>();
	// biome-ignore lint/correctness/useExhaustiveDependencies: another owner is another list.
	useEffect(() => {
		if (read === undefined) return;
		let active = true;
		const ask = () => {
			if (document.visibilityState !== "visible") return;
			void overlap((ctx) => read.pulls({ fresh: false }, ctx)).then((reply) => {
				if (active && reply.kind === "done") setAnswer(reply.value);
			});
		};
		queueMicrotask(() => active && ask());
		const timer = setInterval(ask, EVERY_MS);
		document.addEventListener("visibilitychange", ask);
		return () => {
			active = false;
			clearInterval(timer);
			document.removeEventListener("visibilitychange", ask);
		};
	}, [read, owner, overlap]);
	if (read === undefined) return null;
	const refresh = async () => {
		const reply = await overlap((ctx) => read.pulls({ fresh: true }, ctx));
		if (reply.kind === "done") setAnswer(reply.value);
	};
	return (
		<section aria-labelledby={title} className={styles.pulls} data-workspaces-pulls={thing}>
			<div className={styles.head}>
				<h2 className={styles.title} id={title}>
					{t("title")}
				</h2>
				<IconButton
					aria-label={t("refresh")}
					className={styles.refresh}
					density="compact"
					disabled={pending}
					hierarchy="tertiary"
					onClick={refresh}
					title={t("refresh")}
				>
					<RefreshIcon />
				</IconButton>
			</div>
			<ErrorLine text={error} />
			{answer === undefined ? (
				error === undefined ? (
					<p className={styles.note}>{t("loading")}</p>
				) : null
			) : answer.kind === "failed" ? (
				<p className={styles.note}>{t(FAILURES[answer.reason])}</p>
			) : answer.pulls.review.length + answer.pulls.mine.length === 0 ? (
				<p className={styles.note}>{t("none")}</p>
			) : (
				<>
					<Group
						all="https://github.com/pulls/review-requested"
						count={answer.pulls.reviewCount}
						pulls={answer.pulls.review}
						title={t("forReview")}
					/>
					<Group
						all="https://github.com/pulls"
						count={answer.pulls.mineCount}
						pulls={answer.pulls.mine}
						title={t("mine")}
					/>
				</>
			)}
		</section>
	);
}

/** The most rows a group shows: the projects stay in sight. */
const SHOWN = 5;

function Group({
	title,
	pulls,
	count,
	all,
}: {
	readonly title: string;
	readonly pulls: readonly Pull[];
	readonly count: number;
	readonly all: string;
}) {
	const { t } = useMessages(messages);
	if (pulls.length === 0) return null;
	const shown = pulls.slice(0, SHOWN);
	return (
		<>
			<h3 className={styles.group}>
				{title} <span className={styles.count}>{count}</span>
			</h3>
			<ul className={styles.list}>
				{shown.map((pull) => (
					<li key={pull.url}>
						<PullRow pull={pull} />
					</li>
				))}
			</ul>
			{count > shown.length ? (
				<a className={styles.more} href={all} rel="noopener noreferrer" target="_blank">
					{t("more", count - shown.length)}
				</a>
			) : null}
		</>
	);
}

/** A pull request: its title over its repository, number and the one thing most worth knowing. */
function PullRow({ pull }: { readonly pull: Pull }) {
	const { t } = useMessages(messages);
	const state =
		pull.checks === "failed"
			? ({ tone: "bad", text: t("checksFailed") } as const)
			: pull.review === "changes"
				? ({ tone: "bad", text: t("changes") } as const)
				: pull.draft
					? ({ tone: "quiet", text: t("draft") } as const)
					: pull.checks === "pending"
						? ({ tone: "wait", text: t("checksPending") } as const)
						: pull.review === "approved"
							? ({ tone: "good", text: t("approved") } as const)
							: undefined;
	const [, name = pull.repository] = pull.repository.split("/");
	return (
		<a
			className={styles.pull}
			href={pull.url}
			rel="noopener noreferrer"
			target="_blank"
			title={`${pull.title}\n${pull.repository}#${pull.number}`}
		>
			<span className={styles.cut}>{pull.title}</span>
			<span className={styles.under}>
				<span className={styles.cut}>{`${name} #${pull.number}`}</span>
				{state === undefined ? null : (
					<span className={styles.state} data-tone={state.tone}>
						{state.text}
					</span>
				)}
			</span>
		</a>
	);
}
