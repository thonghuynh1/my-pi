// Spending a Codex reset credit: which one, asked once more, and what came of it. One spending keeps its own request id, so
// trying again after no answer is the same spending, never a second.

import { ConfirmPopover, ErrorLine, type Held, useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useEffectEvent, useState } from "react";
import type { Account, Credit, ResetEnd, Usage } from "./contract.ts";
import { messages } from "./messages.ts";
import styles from "./usage.module.css";

export type UsageHeld = Held<typeof Usage, readonly ["accounts", "silent", "reading"]>;

type Found = { readonly owner: string; readonly credits: readonly Credit[] };
type Spending = { readonly credit: Credit; readonly request: string; readonly end: ResetEnd };

export function ResetCredits({
	account,
	held,
	onClose,
}: {
	readonly account: Account;
	readonly held: UsageHeld;
	readonly onClose: () => void;
}) {
	const { t, locale } = useMessages(messages);
	const { login = "" } = account;
	const action = useAction(held);
	const [found, setFound] = useState<Found>();
	const [spending, setSpending] = useState<Spending>();
	const find = useEffectEvent(async () => {
		const answer = await action.run((ctx) => held.plain.credits({ login }, ctx));
		if (answer.kind === "done") setFound(answer.value);
	});
	useEffect(() => {
		let active = true;
		queueMicrotask(() => active && void find());
		return () => {
			active = false;
		};
	}, []);
	const spend = async (credit: Credit, request: string, ctx: Parameters<UsageHeld["plain"]["reset"]>[1]) => {
		if (found === undefined) return;
		// Told only once it ended: taking the question away would cut the call off. No answer, for whatever reason, may
		// have spent it.
		const end = await held.plain.reset({ login, owner: found.owner, credit: credit.id, request }, ctx).then(
			(answer) => answer.end,
			(): ResetEnd => "unsure",
		);
		setSpending({ credit, request, end });
	};
	const said = { accepted: "spendDone", unsent: "spendUnsent", unsure: "spendUnsure" } as const;
	return (
		<section className={styles.resets} data-usage-resets="">
			{spending !== undefined ? (
				<>
					<p data-end={spending.end}>{t(said[spending.end])}</p>
					{spending.end === "accepted" ? null : (
						<button
							className={styles.role}
							disabled={action.pending}
							onClick={() => void action.run((ctx) => spend(spending.credit, spending.request, ctx))}
							type="button"
						>
							{t("again")}
						</button>
					)}
				</>
			) : found === undefined ? (
				action.error === undefined ? (
					<p>{t("creditsLoading")}</p>
				) : null
			) : found.credits.length === 0 ? (
				<p>{t("creditsNone")}</p>
			) : (
				<ul>
					{found.credits.map((credit) => (
						<li key={credit.id}>
							<span>
								<strong>{credit.title}</strong>
								<small>
									{credit.expiresAt === undefined || Number.isNaN(Date.parse(credit.expiresAt))
										? credit.status
										: t(
												"expires",
												new Date(credit.expiresAt).toLocaleDateString(locale, { dateStyle: "medium" }),
											)}
								</small>
							</span>
							<ConfirmPopover
								act={t("spendAct")}
								data={{ "data-usage-spend": "" }}
								onConfirm={(ctx) => spend(credit, crypto.randomUUID(), ctx)}
								text={t("spendText", credit.title, found.owner.slice(-4))}
								title={t("spendTitle", account.name)}
								trigger={
									<button className={styles.role} type="button">
										{t("spend1")}
									</button>
								}
							/>
						</li>
					))}
				</ul>
			)}
			<ErrorLine text={action.error} />
			<button className={styles.quiet} onClick={onClose} type="button">
				{t("close")}
			</button>
		</section>
	);
}
