// An account at a glance: its provider's mark in a ring per limit, the shorter window's outside.

import type { KindName } from "@earendil-works/pi-roam/v1";
import { ProviderMark } from "@earendil-works/pi-roam/v1/web/providers";
import type { Account, MeterRow } from "./contract.ts";
import { measured, windowOf } from "./format.ts";
import styles from "./usage.module.css";

const SIZE = 32;
const RADII = [14.5, 10.75] as const;

/** The limits an account's ring shows: its five hours and its week, or what it has instead; the fullest of each. */
export function ringMeters(meters: readonly MeterRow[]): readonly MeterRow[] {
	const fullest = (of: readonly MeterRow[]) => of.toSorted((a, b) => b.used - a.used)[0];
	const own = [
		fullest(meters.filter((meter) => windowOf(meter) === "5h")),
		fullest(meters.filter((meter) => windowOf(meter) === "week")),
	].filter((meter) => meter !== undefined);
	return own.length > 0 ? own : meters.slice(0, 1);
}

export function AccountRing({ account, now }: { readonly account: Account; readonly now: number }) {
	const meters = ringMeters(account.meters);
	return (
		<span
			className={styles.ring}
			data-bare={meters.length === 0 ? "" : undefined}
			data-stale={account.freshness === "stale" ? "" : undefined}
		>
			<svg aria-hidden="true" height={SIZE} viewBox={`0 0 ${SIZE} ${SIZE}`} width={SIZE}>
				{meters.map((meter, at) => (
					<Arc
						key={meter.id}
						level={measured(meter, now).level}
						radius={RADII[at] ?? RADII[1]}
						used={meter.used}
					/>
				))}
			</svg>
			<Mark account={account} size={meters.length > 1 ? "12px" : "15px"} />
		</span>
	);
}

/** One limit alone, for the button that opens the card. */
export function GaugeRing({ used, level }: { readonly used: number; readonly level: string }) {
	return (
		<svg aria-hidden="true" className={styles.gauge} height={18} viewBox={`0 0 ${SIZE} ${SIZE}`} width={18}>
			<Arc level={level} radius={12.5} used={used} />
			<circle cx={SIZE / 2} cy={SIZE / 2} data-level={level} r={4} />
		</svg>
	);
}

function Arc({ radius, used, level }: { readonly radius: number; readonly used: number; readonly level: string }) {
	const share = Math.max(0, Math.min(100, used));
	return (
		<>
			<circle className={styles.track} cx={SIZE / 2} cy={SIZE / 2} r={radius} />
			<circle
				className={styles.arc}
				cx={SIZE / 2}
				cy={SIZE / 2}
				data-level={level}
				// A sliver of use still shows.
				pathLength={100}
				r={radius}
				strokeDasharray={`${share === 0 ? 0 : Math.max(share, 2)} 100`}
				transform={`rotate(-90 ${SIZE / 2} ${SIZE / 2})`}
			/>
		</>
	);
}

/** The provider's logo, or the account's first letter. */
export function Mark({ account, size }: { readonly account: Account; readonly size: string }) {
	if (account.mark === "")
		return (
			<span aria-hidden="true" className={styles.letter}>
				{account.name.slice(0, 1)}
			</span>
		);
	// Cast: a kind's name as the server gave it.
	return <ProviderMark kind={account.mark as KindName} name={account.name} size={size} />;
}
