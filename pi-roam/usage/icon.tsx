// The pane's icon: two rings, as the card's.

import type { ComponentProps } from "react";

export function UsageIcon(props: ComponentProps<"svg">) {
	return (
		<svg
			aria-hidden="true"
			fill="none"
			height="1em"
			stroke="currentColor"
			strokeLinecap="round"
			strokeWidth="1.5"
			viewBox="0 0 16 16"
			width="1em"
			{...props}
		>
			<path d="M8 1.75a6.25 6.25 0 1 1-5.9 4.2M8 5.25A2.75 2.75 0 1 1 5.25 8" />
		</svg>
	);
}
