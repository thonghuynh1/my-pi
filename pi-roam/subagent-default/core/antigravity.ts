// Antigravity (`agy`) subagent model catalog and CLI argument builder. Node-only, shared with Pi CLI.

export const ANTIGRAVITY_PROVIDER = "antigravity";

export interface AntigravityModelSpec {
	readonly id: string;
	readonly name: string;
	readonly agyBaseName: string;
	readonly reasoning: true;
	readonly supportsXHigh: boolean;
}

export const ANTIGRAVITY_MODELS: readonly AntigravityModelSpec[] = [
	{ id: "gemini-4-neon", name: "Gemini Neon", agyBaseName: "Gemini Neon", reasoning: true, supportsXHigh: true },
	{ id: "gemini-helium", name: "Gemini Helium", agyBaseName: "Gemini Helium", reasoning: true, supportsXHigh: true },
	{
		id: "gemini-4-carbon",
		name: "Gemini Carbon",
		agyBaseName: "Gemini Carbon",
		reasoning: true,
		supportsXHigh: false,
	},
	{
		id: "gemini-4-hydrogen",
		name: "Gemini Hydrogen",
		agyBaseName: "Gemini Hydrogen",
		reasoning: true,
		supportsXHigh: true,
	},
];

export type AgyEffortLabel = "Low" | "Medium" | "High" | "XHigh";

export function isAntigravityProvider(provider: string | undefined): boolean {
	return provider === ANTIGRAVITY_PROVIDER;
}

export function findAntigravityModel(modelId: string | undefined): AntigravityModelSpec | undefined {
	if (!modelId) return undefined;
	const clean = modelId.trim().toLowerCase();
	return ANTIGRAVITY_MODELS.find(
		(each) => each.id.toLowerCase() === clean || each.agyBaseName.toLowerCase() === clean,
	);
}

/** Normalizes all 7 Pi thinking levels (`off|minimal|low|medium|high|xhigh|max`) to `agy`'s parenthesized model suffix. */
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

/** Formats the exact `--model` value `agy` expects (for example `"Gemini Neon (High)"`). */
export function formatAgyModelArg(model: string, thinking?: string): string {
	const trimmed = model.trim();
	if (/\((Low|Medium|High|XHigh)\)$/i.test(trimmed)) return trimmed;
	const spec = findAntigravityModel(trimmed);
	const base = spec?.agyBaseName ?? trimmed;
	const label = normalizeAgyEffortLabel(thinking, spec?.supportsXHigh ?? true);
	return `${base} (${label})`;
}

/** Uniform launch flags matching `tstack` (`--dangerously-skip-permissions` + `--model "<Name> (<Effort>)"`). */
export function antigravityLaunchArgs(ref: { readonly model: string; readonly thinking?: string }): string[] {
	return ["--dangerously-skip-permissions", "--model", formatAgyModelArg(ref.model, ref.thinking)];
}
