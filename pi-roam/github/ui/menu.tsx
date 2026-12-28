// The popup menus of the tabs (Herdr's issues mod's `popup`): a trigger and its items, each a label with an optional
// hint and check mark; a heading item is a small title between groups.

import { Menu } from "@earendil-works/pi-roam/v1/web";
import type { ReactNode } from "react";
import styles from "./github.module.css";

export type MenuItem =
	| { readonly heading: string }
	| {
			readonly label: string;
			readonly hint?: string;
			readonly check?: boolean;
			readonly disabled?: boolean;
			readonly onClick?: () => void;
	  };

/** A menu opened by `trigger` (its content); `title` heads the list. */
export function ActionMenu({
	trigger,
	label,
	items,
	title,
	className,
	align = "start",
}: {
	readonly trigger: ReactNode;
	readonly label: string;
	readonly items: readonly MenuItem[];
	readonly title?: string;
	readonly className?: string;
	readonly align?: "start" | "end" | "center";
}) {
	return (
		<Menu.Root>
			<Menu.Trigger
				render={
					<button
						aria-label={label}
						className={className ?? styles.menuTrigger}
						onClick={(event) => event.stopPropagation()}
						title={label}
						type="button"
					/>
				}
			>
				{trigger}
			</Menu.Trigger>
			<Menu.Portal>
				<Menu.Positioner align={align} sideOffset={4}>
					<Menu.Popup className={styles.menu}>
						{title === undefined ? null : <div className={styles.menuTitle}>{title}</div>}
						{items.map((item, index) =>
							"heading" in item ? (
								// biome-ignore lint/suspicious/noArrayIndexKey: a fixed list per open.
								<div className={styles.menuTitle} key={index}>
									{item.heading}
								</div>
							) : (
								<Menu.Item
									disabled={item.disabled === true || item.onClick === undefined}
									// biome-ignore lint/suspicious/noArrayIndexKey: a fixed list per open.
									key={index}
									onClick={(event) => {
										event.stopPropagation();
										item.onClick?.();
									}}
								>
									<span className={styles.menuCheck}>{item.check ? "✓" : ""}</span>
									<span className={styles.menuText}>
										<span className={styles.menuLabel}>{item.label}</span>
										{item.hint === undefined ? null : <span className={styles.menuHint}>{item.hint}</span>}
									</span>
								</Menu.Item>
							),
						)}
					</Menu.Popup>
				</Menu.Positioner>
			</Menu.Portal>
		</Menu.Root>
	);
}
