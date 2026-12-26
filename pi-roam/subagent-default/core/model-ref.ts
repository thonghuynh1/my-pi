// The default subagent model, one setting for the pi CLI and Pi Roam: `subagents.default` in
// `~/.pi/agent/agents/models.json`, as `provider/model:thinking`. Nothing here knows either of them.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface ModelRef {
	provider: string;
	model: string;
	thinking?: string;
}

/** The model named; undefined for none (`inherit`: the main agent's). */
export function parseModelRef(value: string | undefined): ModelRef | undefined {
	const trimmed = value?.trim();
	if (!trimmed || trimmed === "inherit") return undefined;
	const slash = trimmed.indexOf("/");
	if (slash <= 0) return undefined;
	const provider = trimmed.slice(0, slash);
	const rest = trimmed.slice(slash + 1);
	const colon = rest.lastIndexOf(":");
	return colon > 0
		? { provider, model: rest.slice(0, colon), thinking: rest.slice(colon + 1) }
		: { provider, model: rest };
}

export function formatModelRef(ref: ModelRef): string {
	return `${ref.provider}/${ref.model}${ref.thinking ? `:${ref.thinking}` : ""}`;
}

/** Where the setting is (`PI_CODING_AGENT_DIR` moves pi's folder, as for the CLI). */
export function subagentModelsFile(): string {
	return join(process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent"), "agents", "models.json");
}

/** The setting in `file` now; undefined where there is none to read. */
export function readSubagentDefault(file: string): ModelRef | undefined {
	try {
		const parsed = JSON.parse(readFileSync(file, "utf8")) as { subagents?: { default?: unknown } } | null;
		const value = parsed?.subagents?.default;
		return typeof value === "string" ? parseModelRef(value) : undefined;
	} catch {
		return undefined;
	}
}

/** Writes the setting to `file`, everything else there kept; undefined: the main agent's model. */
export function writeSubagentDefault(file: string, ref: ModelRef | undefined): void {
	let config: Record<string, unknown> = {};
	try {
		config = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
	} catch (error) {
		// Only a missing file starts anew: one that can't be read is a person's, never written over.
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
	const subagents = {
		...(config.subagents as object | undefined),
		default: ref === undefined ? "inherit" : formatModelRef(ref),
	};
	mkdirSync(dirname(file), { recursive: true });
	const next = `${file}.${process.pid}.tmp`;
	writeFileSync(next, `${JSON.stringify({ ...config, subagents }, null, 2)}\n`, "utf8");
	renameSync(next, file);
}
