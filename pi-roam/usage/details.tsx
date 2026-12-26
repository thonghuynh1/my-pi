// Every account in full: a card each with its limits, their pace and its money.

import { Button, IconButton } from "@earendil-works/elanor-react";
import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import { ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import {
	AddIcon,
	AddThing,
	ErrorLine,
	ExpandMoreIcon,
	RefreshIcon,
	useAction,
	useHeld,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { AccountRoles, type Roles, useGlobal, useRoles } from "./account-roles.tsx";
import { type Account, type MeterRow, Usage } from "./contract.ts";
import { measured, money, percent, span, windowOf } from "./format.ts";
import { messages } from "./messages.ts";
import { ResetCredits, type UsageHeld } from "./reset.tsx";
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
export function UsageDetails({
	from,
	onAdd,
}: {
	readonly from?: string | undefined;
	/** Opens Pi's sign-in to another model provider (`useAddAccount`). */
	readonly onAdd: () => void;
}) {
	const { t } = useMessages(messages);
	const hold = useUsage();
	const now = useNow();
	const held = hold.kind === "ready" ? hold.held : undefined;
	const action = useAction(held);
	const pi = useGlobal();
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
			{pi === undefined ? null : <AccountCards accounts={accounts} from={from} held={held} now={now} pi={pi} />}
			{accounts.some(({ meters }) => meters.some((meter) => measured(meter, now).pace !== undefined)) ? (
				<p className={styles.legend}>{t("legend")}</p>
			) : null}
			<Button className={styles.add} density="compact" hierarchy="tertiary" iconStart={<AddIcon />} onClick={onAdd}>
				{t("addAccount")}
			</Button>
			{silent.length === 0 ? null : <Silent accounts={silent} />}
		</div>
	);
}

/** The cards, over the two roles held once for them all. */
function AccountCards({
	accounts,
	from,
	held,
	now,
	pi,
}: {
	readonly accounts: readonly Account[];
	readonly from: string | undefined;
	readonly held: UsageHeld;
	readonly now: number;
	readonly pi: WorkspaceId;
}) {
	const roles = useRoles(pi, accounts);
	return (
		<>
			{accounts.map((account) => (
				<AccountCard
					account={account}
					first={account.id === from}
					held={held}
					key={account.id}
					now={now}
					roles={roles}
				/>
			))}
			<ErrorLine text={roles.error} />
		</>
	);
}

function AccountCard({
	account,
	now,
	first,
	held,
	roles,
}: {
	readonly account: Account;
	readonly now: number;
	readonly held: UsageHeld;
	readonly roles: Roles;
	/** Whether the details begin at it: brought into sight as they open. */
	readonly first: boolean;
}) {
	const { t, locale } = useMessages(messages);
	const { freshness, readAt, problem, balance, spend, credits, plan, resets } = account;
	const [resetting, setResetting] = useState(false);
	const { agy } = account;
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
						{agy?.active === true ? <span className={styles.chip}>{t("signedIn")}</span> : null}
					</h3>
					{agy === undefined ? null : <p className={styles.email}>{agy.email}</p>}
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
			{/* An account its command line is not signed in to is always read a while ago: said by its time alone. */}
			{freshness === "stale" && agy?.active !== false ? (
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
			{resetting ? (
				<ResetCredits account={account} held={held} onClose={() => setResetting(false)} />
			) : account.login !== undefined && resets !== undefined && resets > 0 ? (
				<button className={styles.role} data-usage-reset="" onClick={() => setResetting(true)} type="button">
					{t("useReset")}
				</button>
			) : null}
			<AccountRoles account={account} roles={roles} />
			{agy === undefined ? null : <AgySignIn active={agy.active} email={agy.email} held={held} />}
		</article>
	);
}

/** Antigravity's sign-in, its command line's own: opened for this account, or for another where it is in this one. */
function AgySignIn({
	email,
	active,
	held,
}: {
	readonly email: string;
	readonly active: boolean;
	readonly held: UsageHeld;
}) {
	const { t } = useMessages(messages);
	const action = useAction(held);
	const [opened, setOpened] = useState(false);
	const open = async () => {
		const answer = await action.run((ctx) => held.plain.signInAgy({}, ctx));
		setOpened(answer.kind === "done");
	};
	return (
		<>
			<button
				className={styles.role}
				data-usage-agy=""
				disabled={action.pending}
				onClick={() => void open()}
				type="button"
			>
				{t(active ? "agyOther" : "agySwitch")}
			</button>
			{opened ? <p className={styles.steps}>{t("agySteps", active ? t("agyAnother") : email)}</p> : null}
			<ErrorLine text={action.error} />
		</>
	);
}

/** Pi's sign-in to another model provider: opening it, and its sheet for the caller to draw outside what may close. */
export function useAddAccount(): { readonly add: () => void; readonly adding: ReactNode } {
	const pi = useGlobal();
	const [adding, setAdding] = useState(false);
	const close = () => setAdding(false);
	return {
		add: () => setAdding(true),
		adding:
			adding && pi !== undefined ? (
				<AddThing kind={ModelProvider} onAdded={close} onClose={close} workspace={pi} />
			) : null,
	};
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
