// Numbers and times as the usage says them.

import type { Account, MeterRow } from "./contract.ts";
import { type Level, levelOf, type Pace, paceOf } from "./core/pace.ts";

export const percent = (value: number): string => (value > 0 && value < 1 ? "<1%" : `${Math.round(value)}%`);

export const money = (amount: number, currency: string, locale: string | undefined): string => {
	const whole = Math.abs(amount) >= 1000;
	return new Intl.NumberFormat(locale, {
		style: "currency",
		currency,
		currencyDisplay: "narrowSymbol",
		minimumFractionDigits: whole ? 0 : 2,
		maximumFractionDigits: whole ? 0 : 2,
	}).format(amount);
};

/** A span of time in its two largest units: `3d 11h`, `2h 59m`, `4m`. */
export function span(ms: number): string {
	const minutes = Math.max(1, Math.round(ms / 60_000));
	const [days, hours, rest] = [Math.floor(minutes / 1440), Math.floor((minutes % 1440) / 60), minutes % 60];
	if (days > 0) return hours === 0 ? `${days}d` : `${days}d ${hours}h`;
	if (hours > 0) return rest === 0 ? `${hours}h` : `${hours}h ${rest}m`;
	return `${rest}m`;
}

/** A meter with its pace at `now`, and how much it asks for attention. */
export function measured(meter: MeterRow, now: number): { pace: Pace | undefined; level: Level } {
	const pace = paceOf(meter.used, meter.resetsAt, meter.seconds, now);
	return { pace, level: levelOf(meter.used, pace) };
}

/** What a meter limits: its window, by its id (`<group>:<window>`). */
export const windowOf = (meter: MeterRow): string => meter.id.slice(meter.id.lastIndexOf(":") + 1);

/** Whether an account is in use: something of it used or spent, or credit left. The card leaves the others out. */
export const inUse = ({ meters, balance, spend, credits = 0 }: Account): boolean =>
	meters.some(({ used }) => used > 0) ||
	(balance !== undefined && (balance.available > 0 || (balance.spent ?? 0) > 0)) ||
	(spend?.used ?? 0) > 0 ||
	credits > 0;
