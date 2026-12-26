// Which provider the setting names, and when a spawn is left alone.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, it } from "node:test";
import { nameOf, type Provider } from "../choose.ts";
import { readSubagentDefault, writeSubagentDefault } from "../core/model-ref.ts";
import { withDefault } from "../worker.ts";

const HELD: Provider[] = [
	{ thing: "far", kind: "pi.providers.openai-codex", name: "Codex" },
	{ thing: "near", kind: "pi.providers.openai-codex", name: "My Codex" },
	{ thing: "local", kind: "pi.providers.compatible", name: "llama-cpp" },
];
let folder: string;
before(async () => {
	folder = await mkdtemp(join(tmpdir(), "subagent-default-"));
});
after(() => rm(folder, { recursive: true, force: true }));
async function setting(value: string) {
	const file = join(folder, `${value.replace(/\W/g, "-")}.json`);
	await writeFile(file, JSON.stringify({ subagents: { default: value } }));
	return file;
}

it("gives a spawn that names no model the default, on the nearest login", async () => {
	const file = await setting("openai-codex/gpt-6.2-sol:medium");
	assert.deepEqual(withDefault({ name: "a", task: "b" }, HELD, file), {
		arguments: { name: "a", task: "b", model: { provider: "near", model: "gpt-6.2-sol", thinking: "medium" } },
	});
});

it("finds a compatible endpoint by its name", async () => {
	const file = await setting("llama-cpp/small.gguf");
	assert.deepEqual(withDefault({}, HELD, file), {
		arguments: { model: { provider: "local", model: "small.gguf", thinking: "medium" } },
	});
});

it("leaves a named model, the agent's own (null) and no setting alone", async () => {
	const file = await setting("openai-codex/gpt-6.2-sol");
	assert.equal(withDefault({ model: null }, HELD, file), undefined);
	assert.equal(withDefault({ model: { provider: "x", model: "y", thinking: "low" } }, HELD, file), undefined);
	assert.equal(withDefault({}, HELD, await setting("inherit")), undefined);
	assert.equal(withDefault({}, HELD, join(folder, "missing.json")), undefined);
});

it("says so where the session has no such provider, instead of another model", async () => {
	const answer = withDefault({}, HELD, await setting("anthropic/claude"));
	assert.ok(answer !== undefined && "block" in answer);
	assert.match(answer.block, /anthropic\/claude is not available[\s\S]*model: null/);
});

it("names only a provider the setting finds again", () => {
	assert.equal(nameOf("near", HELD), "openai-codex");
	assert.equal(nameOf("local", HELD), "llama-cpp");
	assert.equal(nameOf("far", HELD), undefined, "a nearer login of the same provider takes its name");
	const others = [
		{ thing: "radius", kind: "pi.radius.models", name: "Radius" },
		{ thing: "odd", kind: "pi.providers.compatible", name: "compatible" },
	];
	assert.equal(nameOf("radius", others), undefined);
	assert.equal(nameOf("odd", others), "compatible");
});

it("writes the setting, keeping what else the file holds, and never over a file it can't read", async () => {
	const file = join(folder, "new", "models.json");
	writeSubagentDefault(file, { provider: "a", model: "b", thinking: "high" });
	assert.deepEqual(readSubagentDefault(file), { provider: "a", model: "b", thinking: "high" });
	await writeFile(file, JSON.stringify({ agents: { x: "y" }, subagents: { default: "a/b", maxTurns: 3 } }));
	writeSubagentDefault(file, undefined);
	assert.deepEqual(JSON.parse(await readFile(file, "utf8")), {
		agents: { x: "y" },
		subagents: { default: "inherit", maxTurns: 3 },
	});
	await writeFile(file, "{ broken");
	assert.throws(() => writeSubagentDefault(file, undefined));
	assert.equal(await readFile(file, "utf8"), "{ broken");
});
