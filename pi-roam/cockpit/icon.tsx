// A gauge, drawn as Pi's own icons are.

import type { ComponentProps } from "react";

export function CockpitIcon(props: ComponentProps<"svg">) {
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
			<path d="M3.3 12.5a6 6 0 1 1 9.4 0M8 9l2.6-3" />
		</svg>
	);
}
