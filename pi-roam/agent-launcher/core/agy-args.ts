// Self-contained Antigravity (`agy`) launch-argument builder for Rex terminals (no cross-plugin imports).

interface AgyModelEntry {
	readonly id: string;
	readonly agyBaseName: string;
	readonly supportsXHigh: boolean;
}

const AGY_MODELS: readonly AgyModelEntry[] = [
	{ id: "gemini-4-neon", agyBaseName: "Gemini Neon", supportsXHigh: true },
	{ id: "gemini-helium", agyBaseName: "Gemini Helium", supportsXHigh: true },
	{ id: "gemini-4-carbon", agyBaseName: "Gemini Carbon", supportsXHigh: false },
	{ id: "gemini-4-hydrogen", agyBaseName: "Gemini Hydrogen", supportsXHigh: true },
];

export type AgyEffortLabel = "Low" | "Medium" | "High" | "XHigh";

export function normalizeAgyEffortLabel(thinking: string | undefined, supportsXHigh = true): AgyEffortLabel {
	switch (thinking?.trim().toLowerCase()) {
		case "off":
		case "minimal":
		case "low":
			return "Low";
		case "high":
			return "High";
		case "xhigh":
		case "max":
			return supportsXHigh ? "XHigh" : "High";
		default:
			return "Medium";
	}
}

export function formatAgyModelArg(model: string, thinking?: string): string {
	const trimmed = model.trim();
	if (/\((Low|Medium|High|XHigh)\)$/i.test(trimmed)) return trimmed;
	const lower = trimmed.toLowerCase();
	const found = AGY_MODELS.find((each) => each.id.toLowerCase() === lower || each.agyBaseName.toLowerCase() === lower);
	const base = found?.agyBaseName ?? trimmed;
	const effort = normalizeAgyEffortLabel(thinking, found?.supportsXHigh ?? true);
	return `${base} (${effort})`;
}

/**
 * Clean base `agy` Rex launch command (no `-i <task>` so `resumeLineOf` never replays the initial task on Rex restart).
 * Model names are single-quoted so spaces and parentheses work identically in PowerShell and POSIX shells.
 */
export function buildAgyRexCommand(opts: { readonly model?: string; readonly thinking?: string } = {}): string {
	const parts = ["agy", "--dangerously-skip-permissions"];
	if (opts.model !== undefined && opts.model.trim() !== "") {
		const value = formatAgyModelArg(opts.model, opts.thinking);
		if (value.includes("'")) throw new Error(`agent launcher: model name cannot contain single quotes: ${value}`);
		parts.push("--model", `'${value}'`);
	}
	return parts.join(" ");
}
