// The usage in the coding app's sidebar: a small ring in its foot, showing the fullest limit, opens and closes a card
// above it with a row per account; a press on the card shows the details, from the account pressed.

import { createPortal, Popover, useMessages, usePopup } from "@earendil-works/pi-roam/v1/web";
import { Fragment, type MouseEvent, useEffect, useState } from "react";
import type { Account, MeterRow } from "./contract.ts";
import { UsageDetails, useAddAccount, useNow, useUsage } from "./details.tsx";
import { inUse, measured, money, percent, windowOf } from "./format.ts";
import { messages } from "./messages.ts";
import { AccountRing, GaugeRing, ringMeters } from "./ring.tsx";
import styles from "./usage.module.css";

/** The coding app's own foot, or the Orca sidebar's in its place. */
const FEET = "[data-orca-foot], [data-coding-rail-foot]";

/** Whether the card is open, kept in this browser. */
const OPEN_KEY = "tp.usage.open";

/** Where the card goes (`host`, before the foot) and its button (`toggle`, in the foot). */
type Place = { readonly host: HTMLElement; readonly toggle: HTMLElement; readonly collapsed: boolean };

/** A place of the card's own before each foot on the page (the sidebar's, the phone drawer's). */
function useFeet(): readonly Place[] {
	const [places, setPlaces] = useState<readonly Place[]>([]);
	useEffect(() => {
		const hosts = new Map<Element, { readonly host: HTMLElement; readonly toggle: HTMLElement }>();
		const made = (name: string) => {
			const element = document.createElement("div");
			element.dataset[name] = "";
			return element;
		};
		let frame = 0;
		const look = () => {
			frame = 0;
			const feet = [...document.querySelectorAll(FEET)];
			for (const [foot, { host, toggle }] of hosts) {
				if (feet.includes(foot)) continue;
				host.remove();
				toggle.remove();
				hosts.delete(foot);
			}
			const now = feet.map((foot): Place => {
				let own = hosts.get(foot);
				if (own === undefined) {
					own = { host: made("usageDock"), toggle: made("usageToggle") };
					hosts.set(foot, own);
				}
				const collapsed = foot.closest("[data-coding-sidebar][data-collapsed]") !== null;
				if (own.host.nextElementSibling !== foot) foot.before(own.host);
				// At the row's end; first in the collapsed sidebar's column, under the card.
				if (collapsed && foot.firstElementChild !== own.toggle) foot.prepend(own.toggle);
				if (!collapsed && foot.lastElementChild !== own.toggle) foot.append(own.toggle);
				return { ...own, collapsed };
			});
			setPlaces((before) =>
				before.length === now.length &&
				now.every(({ host, collapsed }, at) => host === before[at]?.host && collapsed === before[at]?.collapsed)
					? before
					: now,
			);
		};
		look();
		const observer = new MutationObserver(() => {
			if (frame === 0) frame = requestAnimationFrame(look);
		});
		observer.observe(document.body, {
			subtree: true,
			childList: true,
			attributes: true,
			attributeFilter: ["data-collapsed"],
		});
		return () => {
			observer.disconnect();
			cancelAnimationFrame(frame);
			for (const { host, toggle } of hosts.values()) {
				host.remove();
				toggle.remove();
			}
		};
	}, []);
	return places;
}

export function UsageDock() {
	const places = useFeet();
	const hold = useUsage();
	const now = useNow();
	const [open, setOpen] = useState(() => localStorage.getItem(OPEN_KEY) === "1");
	const accounts = hold.kind === "ready" ? hold.held.data.accounts : [];
	// No owner, or nothing to show: the sidebar as it was.
	if (accounts.length === 0) return null;
	const turn = () => {
		localStorage.setItem(OPEN_KEY, open ? "0" : "1");
		setOpen(!open);
	};
	return places.map(({ host, toggle, collapsed }, at) => (
		<Fragment key={String(at)}>
			{createPortal(<Toggle accounts={accounts} now={now} onTurn={turn} open={open} />, toggle)}
			{open ? createPortal(<Dock accounts={accounts.filter(inUse)} collapsed={collapsed} now={now} />, host) : null}
		</Fragment>
	));
}

/** The button in the foot: the fullest limit of all as a ring. */
function Toggle({
	accounts,
	now,
	open,
	onTurn,
}: {
	readonly accounts: readonly Account[];
	readonly now: number;
	readonly open: boolean;
	readonly onTurn: () => void;
}) {
	const { t } = useMessages(messages);
	const fullest = accounts
		.flatMap((account) => account.meters.map((meter) => ({ account, meter })))
		.toSorted((a, b) => b.meter.used - a.meter.used)[0];
	const label = t(open ? "hideCard" : "showCard");
	return (
		<button
			aria-expanded={open}
			aria-label={label}
			className={styles.toggle}
			data-usage-turn=""
			onClick={onTurn}
			title={
				fullest === undefined
					? label
					: `${label} · ${fullest.account.name} ${t("used", percent(fullest.meter.used))}`
			}
			type="button"
		>
			<GaugeRing
				level={fullest === undefined ? "ok" : measured(fullest.meter, now).level}
				used={fullest?.meter.used ?? 0}
			/>
		</button>
	);
}

function Dock({
	accounts,
	collapsed,
	now,
}: {
	readonly accounts: readonly Account[];
	readonly collapsed: boolean;
	readonly now: number;
}) {
	const { t } = useMessages(messages);
	const popup = usePopup();
	/** The account pressed, which the details begin at. */
	const [from, setFrom] = useState<string>();
	const { add, adding } = useAddAccount();
	const addAccount = () => {
		popup.onOpenChange(false);
		add();
	};
	const press = (event: MouseEvent<HTMLElement>) => {
		const row = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-usage-id]") : null;
		setFrom(row?.dataset.usageId);
	};
	return (
		<>
			<Popover.Root popup={popup}>
				<Popover.Trigger
					aria-label={t("open")}
					className={styles.dock}
					data-collapsed={collapsed ? "" : undefined}
					data-usage-card=""
					onClickCapture={press}
				>
					{collapsed ? null : (
						<span aria-hidden="true" className={styles.columns}>
							<span>{t("title")}</span>
							<span>{t("short5h")}</span>
							<span>{t("shortWeek")}</span>
						</span>
					)}
					{accounts.length === 0 && !collapsed ? <span className={styles.idle}>{t("idle")}</span> : null}
					{accounts.map((account) => (
						<Row account={account} collapsed={collapsed} key={account.id} now={now} />
					))}
				</Popover.Trigger>
				<Popover.Portal>
					<Popover.Positioner align="end" side="right" sideOffset={10}>
						<Popover.Popup aria-label={t("open")} className={styles.popup}>
							<UsageDetails from={from} onAdd={addAccount} />
						</Popover.Popup>
					</Popover.Positioner>
				</Popover.Portal>
			</Popover.Root>
			{adding}
		</>
	);
}

const COLUMNS = ["5h", "week"] as const;
const SHORT = { "5h": "short5h", week: "shortWeek", month: "shortMonth" } as const;

function Row({
	account,
	collapsed,
	now,
}: {
	readonly account: Account;
	readonly collapsed: boolean;
	readonly now: number;
}) {
	const { t, locale } = useMessages(messages);
	const { balance, spend, credits } = account;
	const meters = ringMeters(account.meters);
	const nameOf = (meter: MeterRow) => {
		const key = SHORT[windowOf(meter) as keyof typeof SHORT];
		return key === undefined ? meter.label : t(key);
	};
	// An account without the two windows says what it has across both columns.
	const inColumns = meters.some((meter) => COLUMNS.some((id) => id === windowOf(meter)));
	const amount =
		balance !== undefined
			? t("left", money(balance.available, balance.currency, locale))
			: meters[0] !== undefined
				? `${nameOf(meters[0])} ${percent(meters[0].used)}`
				: spend !== undefined
					? money(spend.used, spend.currency, locale)
					: credits !== undefined
						? t("creditsUsed", credits.toLocaleString(locale))
						: "";
	const words = meters.map((meter) => `${nameOf(meter)} ${t("used", percent(meter.used))}`);
	const said = `${account.name}: ${(words.length > 0 ? words : [amount]).join(", ")}`;
	return (
		<span className={styles.row} data-usage-id={account.id} data-usage-row={account.name} title={said}>
			<AccountRing account={account} now={now} />
			{collapsed ? null : (
				<>
					<span className={styles.name}>{account.name}</span>
					{inColumns ? (
						COLUMNS.map((id) => {
							const meter = meters.find((each) => windowOf(each) === id);
							return meter === undefined ? (
								<span className={styles.figure} data-none="" key={id}>
									–
								</span>
							) : (
								<span className={styles.figure} data-level={measured(meter, now).level} key={id}>
									{percent(meter.used)}
								</span>
							);
						})
					) : (
						<span className={styles.amount}>{amount}</span>
					)}
				</>
			)}
		</span>
	);
}
