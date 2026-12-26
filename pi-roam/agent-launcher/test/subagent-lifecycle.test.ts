// Rex Antigravity subagent lifecycle: transcript extraction, bg guard, reply.json outbox, shim parity, dedupe, and send/stop guards.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { SHIM_SOURCE } from "../bridge-shim.ts";
import { buildAgyRexCommand } from "../core/agy-args.ts";
import { extractAgyStopReply, hasRunningBackgroundTask, lastReply, parseAgyTranscriptSteps } from "../core/agy-transcript.ts";
import { clearReplyFile, markReplyDelivered, readPendingReply, readTurnFile, writeReplyAtomically, writeTurnFile } from "../core/reply-outbox.ts";
import { RexSubagentCoordinator } from "../core/subagent-lifecycle.ts";
import { resumeLineOf } from "../resume.ts";
import { fromMain, subagentTask } from "../talk.ts";

let dir: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "agent-launcher-subagent-"));
});
afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

it("builds clean base agy Rex commands without -i task so resumeLineOf never replays tasks", () => {
	const base = buildAgyRexCommand({ model: "gemini-4-neon", thinking: "high" });
	assert.equal(base, "agy --dangerously-skip-permissions --model 'Gemini Neon (High)'");
	const resumed = resumeLineOf(`${base} --add-dir '/tmp/hooks'`, "11111111-2222-3333-4444-555555555555");
	assert.equal(
		resumed,
		"agy --dangerously-skip-permissions --model 'Gemini Neon (High)' --add-dir '/tmp/hooks' --conversation 11111111-2222-3333-4444-555555555555",
	);
	assert.match(fromMain("hi"), /pi_tell_main/, "manual tabs retain pi_tell_main hint");
	assert.doesNotMatch(subagentTask("refactor usage-footer.ts"), /pi_tell_main/, "subagent tasks omit pi_tell_main hint");
});

it("INV-002: ignores premature Stop while a background task is running and extracts lastReply once done", () => {
	const transcriptFile = join(dir, "transcript.jsonl");
	const bgRunningLines = [
		JSON.stringify({ step_index: 0, type: "USER_INPUT", content: "run tests" }),
		JSON.stringify({ step_index: 1, type: "TOOL_RESULT", content: "Tool is running as a background task with task id: conv/task-1" }),
		JSON.stringify({ step_index: 2, type: "PLANNER_RESPONSE", content: "Waiting for tests..." }),
	].join("\n");
	writeFileSync(transcriptFile, bgRunningLines, "utf8");
	const read = (p: string) => {
		try {
			return readFileSync(p, "utf8");
		} catch {
			return null;
		}
	};
	const stdin = JSON.stringify({
		conversationId: "11111111-2222-3333-4444-555555555555",
		transcriptPath: transcriptFile,
	});
	const runningRes = extractAgyStopReply(stdin, read);
	assert.equal(runningRes.skipBg, true);
	assert.equal(hasRunningBackgroundTask(parseAgyTranscriptSteps(bgRunningLines), read), true);

	const finishedLines = [
		bgRunningLines,
		JSON.stringify({ step_index: 3, type: "SYSTEM", content: 'Task id "conv/task-1" finished with exit code 0' }),
		JSON.stringify({ step_index: 4, type: "PLANNER_RESPONSE", content: "All 12 tests pass." }),
	].join("\n");
	writeFileSync(transcriptFile, finishedLines, "utf8");
	const doneRes = extractAgyStopReply(stdin, read);
	assert.equal(doneRes.skipBg, false);
	assert.equal(doneRes.reply, "All 12 tests pass.");
	assert.equal(lastReply(parseAgyTranscriptSteps(finishedLines)), "All 12 tests pass.");
});

it("SHIM_SOURCE parity: skips reply.json and pi_status(done) on premature bg Stop, then writes reply.json offline using turn.json", () => {
	const fakeHome = join(dir, "home");
	const hooksDir = join(fakeHome, ".pi-agent-launcher", "hooks", "01ab");
	const shimPath = join(dir, "pi-bridge.mjs");
	writeFileSync(shimPath, SHIM_SOURCE, "utf8");
	writeTurnFile(hooksDir, 2);
	assert.equal(readTurnFile(hooksDir), 2);

	const transcriptFile = join(dir, "t.jsonl");
	writeFileSync(
		transcriptFile,
		[
			JSON.stringify({ step_index: 0, type: "USER_INPUT", content: "build" }),
			JSON.stringify({ step_index: 1, type: "TOOL_RESULT", content: "Tool is running as a background task with task id: bg/1" }),
			JSON.stringify({ step_index: 2, type: "PLANNER_RESPONSE", content: "Still running" }),
		].join("\n"),
		"utf8",
	);
	const env = { ...process.env, USERPROFILE: fakeHome, HOME: fakeHome };
	const stdin = JSON.stringify({ conversationId: "11111111-2222-3333-4444-555555555555", transcriptPath: transcriptFile });

	// Premature Stop: must NOT write reply.json and must NOT emit done state in last-hook.json.
	const premature = spawnSync(process.execPath, [shimPath, "hook", "Stop", "block:01ab", "agy"], { input: stdin, encoding: "utf8", env });
	assert.equal(premature.status, 0);
	assert.equal(readPendingReply(hooksDir), undefined, "premature bg Stop must not write reply.json");
	const prematureHook = JSON.parse(readFileSync(join(hooksDir, "last-hook.json"), "utf8"));
	assert.equal(prematureHook.state, null, "premature bg Stop must suppress pi_status(done)");

	// Real Stop (offline, no bridge key): writes reply.json with turn: 2 and delivered: false.
	writeFileSync(
		transcriptFile,
		[
			JSON.stringify({ step_index: 0, type: "USER_INPUT", content: "build" }),
			JSON.stringify({ step_index: 1, type: "PLANNER_RESPONSE", content: "Build succeeded." }),
		].join("\n"),
		"utf8",
	);
	const settled = spawnSync(process.execPath, [shimPath, "hook", "Stop", "block:01ab", "agy"], { input: stdin, encoding: "utf8", env });
	assert.equal(settled.status, 0);
	const pending = readPendingReply(hooksDir);
	assert.ok(pending !== undefined, "real Stop writes reply.json offline");
	assert.equal(pending.turn, 2);
	assert.equal(pending.text, "Build succeeded.");
	assert.equal(pending.delivered, false);
});

it("INV-003, INV-004, INV-005, PRG-001: dedupes pi_tell_main, reconciles off disk while Rex is down, guards send, and suppresses late stop", async () => {
	const hooksDir = join(dir, "hooks-term");
	const delivered: Array<{ name: string; text: string; turn: number }> = [];
	const coord = new RexSubagentCoordinator();
	coord.register({ terminal: "block:01", name: "Antigravity", hooksDir });

	// INV-004: send refused while working or needs.
	assert.equal(coord.canSend("block:01", "working").ok, false);
	assert.equal(coord.canSend("block:01", "needs").ok, false);

	// Stop writes reply.json on disk; even while Rex is down, reconcile delivers once with preserved name.
	writeReplyAtomically(hooksDir, { turn: 1, text: "First reply", delivered: false });
	// INV-004 + F-009: send refused while undelivered reply.json is pending!
	assert.equal(coord.canSend("block:01", "idle").ok, false);

	await coord.reconcile("block:01", async (name, rec) => {
		delivered.push({ name, text: rec.text, turn: rec.turn });
	});
	assert.deepEqual(delivered, [{ name: "Antigravity", text: "First reply", turn: 1 }]);
	assert.equal(readPendingReply(hooksDir), undefined);
	// Second reconcile is a no-op (INV-003).
	await coord.reconcile("block:01", async (name, rec) => {
		delivered.push({ name, text: rec.text, turn: rec.turn });
	});
	assert.equal(delivered.length, 1);

	// Follow-up allowed once idle and deliveredTurn === turn.
	const follow = coord.beginFollowUp("block:01", "idle");
	assert.equal(follow.ok, true);
	assert.equal(readTurnFile(hooksDir), 2);

	// INV-003: pi_tell_main during turn 2 marks turn 2 delivered; subsequent Stop reply.json is deduped.
	assert.equal(coord.onEarlyTellMain("block:01"), true);
	assert.equal(coord.onEarlyTellMain("block:01"), false);
	writeReplyAtomically(hooksDir, { turn: 2, text: "Duplicate stop text", delivered: false });
	await coord.reconcile("block:01", async (name, rec) => {
		delivered.push({ name, text: rec.text, turn: rec.turn });
	});
	assert.equal(delivered.length, 1, "Stop reply for already-told turn must be deduped");

	// INV-005: stop suppresses any late reply and clears disk files.
	coord.stop("block:01");
	markReplyDelivered(hooksDir, 2);
	clearReplyFile(hooksDir);
	writeReplyAtomically(hooksDir, { turn: 3, text: "Late reply after stop", delivered: false });
	await coord.reconcile("block:01", async (name, rec) => {
		delivered.push({ name, text: rec.text, turn: rec.turn });
	});
	assert.equal(delivered.length, 1, "stopped subagent must suppress late reply");
});
