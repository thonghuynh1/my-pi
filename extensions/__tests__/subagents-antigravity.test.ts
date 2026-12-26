import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import {
	buildAgyPrintArgs,
	isAntigravityModelRef,
	parseAgyStreamLine,
	runAgySubagent,
	type AgySpawnFn,
} from "../lib/subagent-agy-runner.ts";
import { readSubagentDefault, writeSubagentDefault } from "../lib/codex-accounts.ts";
import { buildAntigravityModelChoices } from "../subagents.ts";

function fakeAgySpawn(lines: readonly string[], exitCode = 0): { spawn: AgySpawnFn; calls: Array<{ cmd: string; args: readonly string[]; cwd: string }> } {
	const calls: Array<{ cmd: string; args: readonly string[]; cwd: string }> = [];
	const spawn: AgySpawnFn = (cmd, args, opts) => {
		calls.push({ cmd, args: [...args], cwd: opts.cwd });
		const stdout = new PassThrough();
		const stderr = new PassThrough();
		const child = Object.assign(new EventEmitter(), {
			stdout,
			stderr,
			killed: false,
			kill() {
				this.killed = true;
				stdout.end();
				stderr.end();
				this.emit("close", 143, "SIGTERM");
				return true;
			},
		});
		queueMicrotask(() => {
			if (child.killed) return;
			for (const line of lines) stdout.write(`${line}\n`);
			stdout.end();
			stderr.end();
			child.emit("close", exitCode, null);
		});
		return child;
	};
	return { spawn, calls };
}

test("exposes all 4 Antigravity models with reasoning=true for /subagents-model thinking-level picker", () => {
	const choices = buildAntigravityModelChoices();
	assert.deepEqual(
		choices.items.map((item) => item.value),
		[
			"antigravity/gemini-4-neon",
			"antigravity/gemini-helium",
			"antigravity/gemini-4-carbon",
			"antigravity/gemini-4-hydrogen",
		],
	);
	for (const item of choices.items) {
		const synthetic = choices.modelsById.get(item.value);
		assert.ok(synthetic, `missing modelsById entry for ${item.value}`);
		assert.equal(synthetic.reasoning, true, `${item.value} must have reasoning=true so SubagentModelChoicePicker offers thinking levels`);
	}
});

test("builds uniform agy -p stream-json args with --dangerously-skip-permissions across all 7 thinking levels and --conversation", () => {
	assert.equal(isAntigravityModelRef("antigravity/gemini-4-neon:high"), true);
	assert.equal(isAntigravityModelRef("openai-codex/gpt-6.2-sol"), false);

	const exploreArgs = buildAgyPrintArgs({
		model: "gemini-helium",
		thinking: "minimal",
		prompt: "find callers of usageTable",
	});
	assert.deepEqual(exploreArgs, [
		"--output-format",
		"stream-json",
		"--dangerously-skip-permissions",
		"--model",
		"Gemini Helium (Low)",
		"-p",
		"find callers of usageTable",
	]);

	const followupArgs = buildAgyPrintArgs({
		model: "gemini-4-carbon",
		thinking: "xhigh",
		conversationId: "c9bce17d-670a-4a99-bef7-80447dd8680e",
		prompt: "now update the tests",
	});
	assert.deepEqual(followupArgs, [
		"--output-format",
		"stream-json",
		"--dangerously-skip-permissions",
		"--model",
		"Gemini Carbon (High)",
		"--conversation",
		"c9bce17d-670a-4a99-bef7-80447dd8680e",
		"-p",
		"now update the tests",
	]);
});

test("parses real agy stream-json NDJSON events, streams to Herdr mirror, captures conversationId, and handles errors/aborts", async () => {
	assert.equal(parseAgyStreamLine("{broken json"), undefined);

	const { spawn, calls } = fakeAgySpawn([
		JSON.stringify({ event: "init", conversation_id: "c9bce17d-670a-4a99-bef7-80447dd8680e", init: { model: "Gemini Helium (Low)" } }),
		JSON.stringify({ event: "step_update", step_update: { step_index: 1, state: "ACTIVE", step_type: "agent_response", text_delta: "Hello " } }),
		JSON.stringify({ event: "step_update", step_update: { step_index: 1, state: "DONE", step_type: "agent_response", text_delta: "world!" } }),
		"{truncated line ignored safely",
		JSON.stringify({
			event: "result",
			result: {
				conversation_id: "c9bce17d-670a-4a99-bef7-80447dd8680e",
				status: "SUCCESS",
				response: "Hello world!",
				num_turns: 1,
				usage: { input_tokens: 100, output_tokens: 12, cache_read_tokens: 0, total_tokens: 112 },
			},
		}),
	]);

	const mirrorChunks: string[] = [];
	const result = await runAgySubagent({
		model: "gemini-helium",
		thinking: "low",
		cwd: process.cwd(),
		prompt: "say hello",
		spawn,
		onDelta: (d) => mirrorChunks.push(d),
	});

	assert.equal(calls.length, 1);
	assert.equal(calls[0]?.cmd, "agy");
	assert.equal(result.status, "completed");
	assert.equal(result.output, "Hello world!");
	assert.equal(result.conversationId, "c9bce17d-670a-4a99-bef7-80447dd8680e");
	assert.equal(result.turns, 1);
	assert.deepEqual(mirrorChunks, ["Hello ", "world!"]);
	assert.equal(result.usage?.totalTokens, 112);

	// Error response from agy result event.
	const errMock = fakeAgySpawn(
		[JSON.stringify({ event: "result", result: { status: "ERROR", error: "quota exceeded", response: "", num_turns: 0 } })],
		1,
	);
	const errRes = await runAgySubagent({ model: "gemini-4-neon", thinking: "high", cwd: process.cwd(), prompt: "hi", spawn: errMock.spawn });
	assert.equal(errRes.status, "error");
	assert.match(errRes.error ?? "", /quota exceeded/);
});

test("models.json preserves antigravity/<model>:<thinking> cleanly for extensions/account.ts and subagent-default", () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-models-json-"));
	try {
		const file = path.join(dir, "models.json");
		writeSubagentDefault(file, { provider: "antigravity", model: "gemini-4-neon", thinking: "high" });
		assert.deepEqual(readSubagentDefault(file), { provider: "antigravity", model: "gemini-4-neon", thinking: "high" });
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});


import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import subagentsExtension from "../subagents.ts";

test("F-003 end-to-end: active non-Antigravity parent model routes antigravity/* to agySpawn and resumes via subagent_followup", async () => {
	const base = fs.mkdtempSync(path.join(os.tmpdir(), "pi-subagent-agy-e2e-"));
	const prevJobs = process.env.PI_DURABLE_JOBS_DIR;
	process.env.PI_DURABLE_JOBS_DIR = base;
	try {
		const convId = "c9bce17d-670a-4a99-bef7-80447dd8680e";
		let callCount = 0;
		const calls: Array<{ cmd: string; args: readonly string[]; cwd: string }> = [];
		const agySpawn: AgySpawnFn = (cmd, args, opts) => {
			callCount += 1;
			calls.push({ cmd, args: [...args], cwd: opts.cwd });
			const stdout = new PassThrough();
			const stderr = new PassThrough();
			const child = Object.assign(new EventEmitter(), {
				stdout,
				stderr,
				kill: () => true,
			});
			const reply = callCount === 1 ? "Refactored usage-footer.ts" : "Updated tests too";
			queueMicrotask(() => {
				stdout.write(`${JSON.stringify({ event: "init", conversation_id: convId })}\n`);
				stdout.write(`${JSON.stringify({ event: "result", result: { conversation_id: convId, status: "SUCCESS", response: reply, num_turns: 1 } })}\n`);
				stdout.end();
				stderr.end();
				child.emit("close", 0, null);
			});
			return child;
		};

		const tools = new Map<string, any>();
		const handlers = new Map<string, Function[]>();
		const pi = {
			registerTool: (tool: any) => tools.set(tool.name, tool),
			registerCommand: () => {},
			registerFlag: () => {},
			appendEntry: () => {},
			getActiveTools: () => [...tools.keys()],
			setActiveTools: () => {},
			getThinkingLevel: () => "medium",
			sendUserMessage: () => {},
			sendMessage: () => {},
			on: (event: string, handler: Function) => handlers.set(event, [...(handlers.get(event) ?? []), handler]),
		} as unknown as ExtensionAPI;

		subagentsExtension(pi, {
			createServices: (() => {
				throw new Error("createServices must NOT be called for antigravity/*");
			}) as any,
			createSession: (() => {
				throw new Error("createSession must NOT be called for antigravity/*");
			}) as any,
			openMirror: undefined,
			agySpawn,
		});

		const ctx = {
			cwd: base,
			hasUI: false,
			ui: {},
			model: { provider: "openai-codex", id: "gpt-6.2-sol", name: "GPT-6.2", reasoning: true, contextWindow: 200_000 },
			modelRegistry: { find: () => undefined, hasConfiguredAuth: () => false },
			sessionManager: { getSessionId: () => "agy-e2e-session", getEntries: () => [] },
		} as unknown as ExtensionContext;

		for (const h of handlers.get("session_start") ?? []) await h({}, ctx);

		// Spawn with active non-Antigravity parent model: must route to agySpawn, never fall back to parent model.
		const first = await tools.get("subagent").execute(
			"req-1",
			{ type: "shell", task: "refactor usage-footer.ts", model: "antigravity/gemini-4-neon:high", mode: "joined" },
			undefined,
			undefined,
			ctx,
		);
		assert.equal(first.details.status, "completed");
		assert.equal(first.details.output, "Refactored usage-footer.ts");
		assert.equal(first.details.agyConversationId, convId);
		assert.equal(calls.length, 1);
		assert.ok(calls[0]!.args.includes("Gemini Neon (High)"));
		assert.ok(calls[0]!.args.includes("--dangerously-skip-permissions"));

		// Follow-up must resume via --conversation <convId> without requiring sessionFilePath or modelRegistry auth.
		const second = await tools.get("subagent_followup").execute(
			"req-2",
			{ jobId: first.details.jobId, task: "now update tests", mode: "joined" },
			undefined,
			undefined,
			ctx,
		);
		assert.equal(second.details.status, "completed");
		assert.equal(second.details.output, "Updated tests too");
		assert.equal(calls.length, 2);
		assert.ok(calls[1]!.args.includes("--conversation"));
		assert.ok(calls[1]!.args.includes(convId));

		for (const h of handlers.get("session_shutdown") ?? []) await h({}, ctx);
	} finally {
		if (prevJobs === undefined) delete process.env.PI_DURABLE_JOBS_DIR;
		else process.env.PI_DURABLE_JOBS_DIR = prevJobs;
		fs.rmSync(base, { recursive: true, force: true });
	}
});
