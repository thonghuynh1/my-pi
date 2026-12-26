// Every account in full: a card each with its limits, their pace and its money.

import { IconButton } from "@earendil-works/elanor-react";
import {
	ErrorLine,
	ExpandMoreIcon,
	RefreshIcon,
	useAction,
	useHeld,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect, useRef, useState } from "react";
import { type Account, type MeterRow, Usage } from "./contract.ts";
import { measured, money, percent, span, windowOf } from "./format.ts";
import { messages } from "./messages.ts";
import { Mark } from "./ring.tsx";
import styles from "./usage.module.css";

const READ = ["accounts", "silent", "reading"] as const;
const PARAMS = {};

export const useUsage = () => useHeld(Usage, PARAMS, READ);

/** The time now, moving on by itself. */
export function useNow(): number {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), 30_000);
		return () => clearInterval(timer);
	}, []);
	return now;
}

/** `from`: the account to begin at. */
export function UsageDetails({ from }: { readonly from?: string | undefined }) {
	const { t } = useMessages(messages);
	const hold = useUsage();
	const now = useNow();
	const held = hold.kind === "ready" ? hold.held : undefined;
	const action = useAction(held);
	if (hold.kind === "unavailable") return <p className={styles.note}>{t("unavailable")}</p>;
	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
	if (held === undefined) return <p className={styles.note}>{t("reading")}</p>;
	const { accounts, silent, reading } = held.data;
	const busy = reading || action.pending;
	return (
		<div className={styles.details} data-usage-details="">
			<header className={styles.head}>
				<h2>{t("title")}</h2>
				<IconButton
					aria-label={t("refresh")}
					className={styles.refresh}
					data-usage-busy={busy ? "" : undefined}
					density="compact"
					disabled={busy}
					hierarchy="tertiary"
					onClick={() => void action.run((ctx) => held.plain.refresh({}, ctx))}
					title={t(busy ? "reading" : "refresh")}
				>
					<RefreshIcon className={busy ? styles.turning : undefined} />
				</IconButton>
			</header>
			<ErrorLine text={action.error} />
			{accounts.length === 0 ? <p className={styles.note}>{t(busy ? "reading" : "none")}</p> : null}
			{accounts.map((account) => (
				<AccountCard account={account} first={account.id === from} key={account.id} now={now} />
			))}
			{accounts.some(({ meters }) => meters.some((meter) => measured(meter, now).pace !== undefined)) ? (
				<p className={styles.legend}>{t("legend")}</p>
			) : null}
			{silent.length === 0 ? null : <Silent accounts={silent} />}
		</div>
	);
}

function AccountCard({
	account,
	now,
	first,
}: {
	readonly account: Account;
	readonly now: number;
	/** Whether the details begin at it: brought into sight as they open. */
	readonly first: boolean;
}) {
	const { t, locale } = useMessages(messages);
	const { freshness, readAt, problem, balance, spend, credits, plan, resets } = account;
	const card = useRef<HTMLElement>(null);
	useEffect(() => {
		if (first) card.current?.scrollIntoView({ block: "start" });
	}, [first]);
	const groups = [...new Set(account.meters.map(({ group }) => group))];
	const ago = readAt === undefined ? undefined : now - readAt;
	return (
		<article className={styles.card} data-first={first ? "" : undefined} ref={card} data-usage-account={account.name}>
			<header className={styles.account}>
				<span className={styles.logo}>
					<Mark account={account} size="18px" />
				</span>
				<div className={styles.who}>
					<h3>
						{account.name}
						{plan === undefined ? null : <span className={`${styles.chip} ${styles.plan}`}>{plan}</span>}
						{resets === undefined || resets === 0 ? null : (
							<span className={styles.chip}>{t("resets", resets)}</span>
						)}
					</h3>
					<p title={account.pi ? undefined : t("cli")}>
						{freshness === "loading"
							? t("reading")
							: ago === undefined
								? null
								: ago < 60_000
									? t("readNow")
									: t("readAgo", span(ago))}
					</p>
				</div>
				{balance === undefined ? null : (
					<p className={styles.balance}>
						<strong>{money(balance.available, balance.currency, locale)}</strong>
						<span>{t("credit")}</span>
					</p>
				)}
			</header>
			{freshness === "stale" ? (
				<p className={styles.problem}>
					<strong>{t("older")}</strong> {problem}
				</p>
			) : null}
			{groups.map((group) => (
				<section className={styles.group} key={group}>
					{group === "" ? null : <h4>{group}</h4>}
					{account.meters
						.filter((meter) => meter.group === group)
						.map((meter) => (
							<MeterLine key={meter.id} meter={meter} now={now} />
						))}
				</section>
			))}
			{spend === undefined ? null : (
				<Fact
					label={t("spend")}
					value={
						spend.limit === undefined
							? money(spend.used, spend.currency, locale)
							: t(
									"spendOf",
									money(spend.used, spend.currency, locale),
									money(spend.limit, spend.currency, locale),
								)
					}
				/>
			)}
			{balance?.spent === undefined ? null : (
				<Fact label={t("spent")} value={money(balance.spent, balance.currency, locale)} />
			)}
			{credits === undefined ? null : <Fact label={t("credits")} value={credits.toLocaleString(locale)} />}
			{account.resetsAt === undefined || account.resetsAt <= now ? null : (
				<p className={styles.under}>{t("renews", span(account.resetsAt - now))}</p>
			)}
		</article>
	);
}

function Fact({ label, value }: { readonly label: string; readonly value: string }) {
	return (
		<p className={styles.fact}>
			<span>{label}</span>
			<strong>{value}</strong>
		</p>
	);
}

const NAMES = { "5h": "fiveHours", week: "week", month: "month" } as const;

function MeterLine({ meter, now }: { readonly meter: MeterRow; readonly now: number }) {
	const { t } = useMessages(messages);
	const { pace, level } = measured(meter, now);
	const { used, resetsAt } = meter;
	const name = meter.label || t(NAMES[windowOf(meter) as keyof typeof NAMES] ?? "limit");
	const forecast =
		used >= 100
			? t("reached")
			: pace === undefined
				? undefined
				: pace.runsOutAt === undefined || level === "ok"
					? t("lasts")
					: t("runsOut", span(pace.runsOutAt - now));
	return (
		<div className={styles.meter} data-level={level}>
			<p className={styles.line}>
				<span>{name}</span>
				<strong>{t("used", percent(used))}</strong>
			</p>
			{/* biome-ignore lint/a11y/useSemanticElements: a <meter> draws its own bar, with no place for the time's mark. */}
			<div
				aria-label={name}
				aria-valuemax={100}
				aria-valuemin={0}
				aria-valuenow={Math.round(Math.min(100, used))}
				className={styles.bar}
				role="meter"
			>
				<span
					className={styles.fill}
					style={{ inlineSize: `${Math.max(used > 0 ? 1.5 : 0, Math.min(100, used))}%` }}
				/>
				{pace === undefined ? null : (
					<span
						className={styles.tick}
						style={{ insetInlineStart: `${pace.elapsed}%` }}
						title={t("elapsed", percent(pace.elapsed))}
					/>
				)}
			</div>
			<p className={styles.under}>
				<span>
					{resetsAt === undefined ? null : resetsAt <= now ? t("resetNow") : t("resetsIn", span(resetsAt - now))}
				</span>
				{forecast === undefined ? null : <span className={styles.forecast}>{forecast}</span>}
			</p>
		</div>
	);
}

/** The accounts never read, folded: each with why. */
function Silent({ accounts }: { readonly accounts: readonly Account[] }) {
	const { t } = useMessages(messages);
	return (
		<details className={styles.silent}>
			<summary>
				<ExpandMoreIcon className={styles.fold} />
				{t("silent", accounts.length)}
			</summary>
			<ul>
				{accounts.map((account) => (
					<li key={account.id}>
						<Mark account={account} size="14px" />
						<strong>{account.name}</strong>
						<span>{account.problem}</span>
					</li>
				))}
			</ul>
		</details>
	);
}
