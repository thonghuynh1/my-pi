// Antigravity as a subagent provider: model catalog, 7-level normalization, Settings provider identity, and INV-001 redirect guard.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, it } from "node:test";
import { ANTIGRAVITY_THING, nameOf, type Provider } from "../choose.ts";
import {
	ANTIGRAVITY_MODELS,
	ANTIGRAVITY_PROVIDER,
	antigravityLaunchArgs,
	formatAgyModelArg,
	isAntigravityProvider,
	normalizeAgyEffortLabel,
} from "../core/antigravity.ts";
import { antigravityRule } from "../core/rule.ts";
import { withDefault } from "../worker.ts";

const HELD: Provider[] = [{ thing: "near", kind: "pi.providers.openai-codex", name: "My Codex" }];

let folder: string;
before(async () => {
	folder = await mkdtemp(join(tmpdir(), "subagent-default-agy-"));
});
after(() => rm(folder, { recursive: true, force: true }));

async function setting(value: string) {
	const file = join(folder, `${value.replace(/\W/g, "-")}.json`);
	await writeFile(file, JSON.stringify({ subagents: { default: value } }));
	return file;
}

it("exposes all 4 Antigravity models and normalizes all 7 Pi thinking levels", () => {
	assert.equal(ANTIGRAVITY_PROVIDER, "antigravity");
	assert.equal(isAntigravityProvider("antigravity"), true);
	assert.equal(isAntigravityProvider("openai-codex"), false);
	assert.deepEqual(
		ANTIGRAVITY_MODELS.map((m) => m.id),
		["gemini-4-neon", "gemini-helium", "gemini-4-carbon", "gemini-4-hydrogen"],
	);
	assert.equal(normalizeAgyEffortLabel("off", true), "Low");
	assert.equal(normalizeAgyEffortLabel("minimal", true), "Low");
	assert.equal(normalizeAgyEffortLabel("low", true), "Low");
	assert.equal(normalizeAgyEffortLabel("medium", true), "Medium");
	assert.equal(normalizeAgyEffortLabel("high", true), "High");
	assert.equal(normalizeAgyEffortLabel("xhigh", true), "XHigh");
	assert.equal(normalizeAgyEffortLabel("max", true), "XHigh");
	assert.equal(normalizeAgyEffortLabel("xhigh", false), "High");
	assert.equal(normalizeAgyEffortLabel("max", false), "High");
	assert.equal(formatAgyModelArg("gemini-4-neon", "high"), "Gemini Neon (High)");
	assert.equal(formatAgyModelArg("gemini-helium", "minimal"), "Gemini Helium (Low)");
	assert.equal(formatAgyModelArg("gemini-4-carbon", "xhigh"), "Gemini Carbon (High)");
	assert.equal(formatAgyModelArg("gemini-4-hydrogen", "xhigh"), "Gemini Hydrogen (XHigh)");
	assert.deepEqual(antigravityLaunchArgs({ model: "gemini-4-neon", thinking: "high" }), [
		"--dangerously-skip-permissions",
		"--model",
		"Gemini Neon (High)",
	]);
});

it("INV-001: blocks accidental built-in spawn with a redirect to rex_agents__start when default is antigravity/*", async () => {
	const file = await setting("antigravity/gemini-4-neon:high");
	const answer = withDefault({ name: "refactor", task: "refactor usage-footer.ts" }, HELD, file);
	assert.ok(answer !== undefined && "block" in answer, "must block instead of falling back");
	assert.match(answer.block, /rex_agents__start/);
	assert.match(answer.block, /gemini-4-neon/);
	assert.equal(withDefault({ model: null }, HELD, file), undefined, "explicit model: null still allowed");
	assert.equal(
		withDefault({ model: { provider: "near", model: "gpt-6.2-sol", thinking: "medium" } }, HELD, file),
		undefined,
		"explicit non-Antigravity model still allowed",
	);
});

it("maps synthetic Antigravity provider thing cleanly in nameOf and emits routing prompt rule", () => {
	assert.deepEqual(nameOf(ANTIGRAVITY_THING, HELD), { provider: "antigravity" });
	const prompt = antigravityRule({ model: "gemini-4-neon", thinking: "high" });
	assert.match(prompt, /rex_agents__start/);
	assert.match(prompt, /rex_agents__send/);
	assert.match(prompt, /rex_agents__stop/);
	assert.match(prompt, /gemini-4-neon/);
});
