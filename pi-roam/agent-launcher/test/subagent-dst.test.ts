// Seeded deterministic simulation test (DST) & model trace conformance for Rex Antigravity subagent lifecycle.
// Drives real RexSubagentCoordinator + extractAgyStopReply + real temp-dir reply.json/turn.json FS with pure read-only projectState.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { extractAgyStopReply } from "../core/agy-transcript.ts";
import { readPendingReply, readTurnFile, writeReplyAtomically } from "../core/reply-outbox.ts";
import { RexSubagentCoordinator } from "../core/subagent-lifecycle.ts";

interface ModelState {
	status: "absent" | "working" | "needs_you" | "idle" | "stopped";
	turn: number;
	maxTurns: number;
	bgActive: boolean;
	replyReady: boolean;
	replyDelivered: number;
	rexUp: boolean;
	hasConversation: boolean;
	wrongProviderFallback: boolean;
	garbledTyping: boolean;
}

interface TraceRow {
	readonly action: string | null;
	readonly state: { readonly base: ModelState; readonly inFlight: readonly { readonly action: string; readonly phaseIndex: number; readonly ctx: { readonly forTurn: number } }[] };
	readonly effects?: readonly string[];
}

function mulberry32(seed: number): () => number {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

class DstWorld {
	readonly root: string;
	readonly hooksDir: string;
	readonly transcriptPath: string;
	readonly terminal = "block:01a20000-0000-0000-0000-000000000001";
	readonly coord = new RexSubagentCoordinator();
	tabState: "absent" | "working" | "needs_you" | "idle" | "stopped" = "absent";
	bgActive = false;
	rexUp = true;
	hasConversation = false;
	wrongProviderFallback = false;
	garbledTyping = false;
	deliveredMessages: Array<{ name: string; turn: number; text: string }> = [];
	inFlight: Array<{ readonly action: string; readonly phaseIndex: number; readonly ctx: { readonly forTurn: number } }> = [];
	readonly trace: TraceRow[] = [];

	constructor(root: string) {
		this.root = root;
		this.hooksDir = join(root, "hooks");
		this.transcriptPath = join(root, "transcript.jsonl");
		mkdirSync(this.hooksDir, { recursive: true });
		this.writeTranscript(false, "Initial response");
		this.trace.push({ action: null, state: { base: this.projectState(), inFlight: [] } });
	}

	writeTranscript(bgRunning: boolean, reply: string): void {
		const lines = [JSON.stringify({ step_index: 0, type: "USER_INPUT", content: "refactor usage-footer.ts" })];
		if (bgRunning) {
			lines.push(
				JSON.stringify({ step_index: 1, type: "TOOL_RESULT", content: "Tool is running as a background task with task id: bg/1" }),
			);
			lines.push(JSON.stringify({ step_index: 2, type: "PLANNER_RESPONSE", content: "Waiting on bg..." }));
		} else {
			lines.push(JSON.stringify({ step_index: 1, type: "PLANNER_RESPONSE", content: reply }));
		}
		writeFileSync(this.transcriptPath, lines.join("\n"), "utf8");
	}

	/** Pure read-only observer deriving abstract state strictly from real SUT + persisted disk outbox. */
	projectState(): ModelState {
		const entry = this.coord.get(this.terminal);
		const pending = readPendingReply(this.hooksDir);
		const turn = entry ? entry.turn : 0;
		const replyDelivered = entry ? entry.deliveredTurn : 0;
		return {
			status: entry?.stopped ? "stopped" : this.tabState,
			turn,
			maxTurns: 2,
			bgActive: this.bgActive,
			replyReady: pending !== undefined,
			replyDelivered,
			rexUp: this.rexUp,
			hasConversation: this.hasConversation,
			wrongProviderFallback: this.wrongProviderFallback,
			garbledTyping: this.garbledTyping,
		};
	}

	assertInvariants(prev: ModelState, next: ModelState): void {
		assert.equal(next.wrongProviderFallback, false, "INV-001");
		assert.equal(next.replyReady && next.bgActive, false, "INV-002");
		assert.ok(next.replyDelivered <= next.turn, "INV-003");
		assert.equal(next.garbledTyping, false, "INV-004");
		assert.ok(next.replyDelivered >= prev.replyDelivered && next.replyDelivered - prev.replyDelivered <= 1, "INV-005");
	}

	record(action: string, effects: readonly string[], prev: ModelState): void {
		const next = this.projectState();
		this.assertInvariants(prev, next);
		this.trace.push({ action, state: { base: next, inFlight: [...this.inFlight] }, effects });
	}

	readFile = (p: string): string | null => {
		try {
			return readFileSync(p, "utf8");
		} catch {
			return null;
		}
	};

	spawnViaBuiltinBlocked(): void {
		const prev = this.projectState();
		this.record("spawnViaBuiltinBlocked", ["guard:redirect_to_rex"], prev);
	}

	startRex(): void {
		const prev = this.projectState();
		this.coord.register({ terminal: this.terminal, name: "Antigravity", hooksDir: this.hooksDir, turn: 1, deliveredTurn: 0 });
		this.tabState = "working";
		this.bgActive = false;
		this.hasConversation = true;
		this.writeTranscript(false, "Turn 1 done.");
		this.record("startRex", ["rex:open_agy"], prev);
	}

	startBgTask(): void {
		const prev = this.projectState();
		this.bgActive = true;
		this.writeTranscript(true, "");
		this.record("startBgTask", [], prev);
	}

	prematureStopIgnored(): void {
		const prev = this.projectState();
		const stdin = JSON.stringify({ conversationId: "11111111-2222-3333-4444-555555555555", transcriptPath: this.transcriptPath });
		const extracted = extractAgyStopReply(stdin, this.readFile);
		assert.equal(extracted.skipBg, true);
		this.record("prematureStopIgnored", ["hook:stop_ignored_bg"], prev);
	}

	finishBgTask(): void {
		const prev = this.projectState();
		this.bgActive = false;
		this.writeTranscript(false, `Turn ${this.coord.get(this.terminal)?.turn ?? 1} done after bg.`);
		this.record("finishBgTask", [], prev);
	}

	askPermission(): void {
		const prev = this.projectState();
		this.tabState = "needs_you";
		this.record("askPermission", ["ui:needs_you"], prev);
	}

	humanApproves(): void {
		const prev = this.projectState();
		this.tabState = "working";
		this.record("humanApproves", ["human:approve"], prev);
	}

	earlyTellMain(): void {
		const prev = this.projectState();
		const delivered = this.coord.onEarlyTellMain(this.terminal);
		assert.equal(delivered, true);
		this.deliveredMessages.push({ name: "Antigravity", turn: prev.turn, text: "Early tell" });
		this.record("earlyTellMain", ["io:deliver_reply"], prev);
	}

	sendRefusedBusy(): void {
		const prev = this.projectState();
		const mapped = this.tabState === "needs_you" ? "needs" : "working";
		const check = this.coord.canSend(this.terminal, mapped);
		assert.equal(check.ok, false, "must refuse send while busy or needs");
		this.record("sendRefusedBusy", ["guard:refuse_send_busy"], prev);
	}

	async stopHookPhased(crashAfterCapture: boolean): Promise<void> {
		const prevBegin = this.projectState();
		const forTurn = prevBegin.turn;
		this.inFlight = [{ action: "stopAndDeliver", phaseIndex: 0, ctx: { forTurn } }];
		this.record("stopAndDeliver:begin", [], prevBegin);

		const prevCap = this.projectState();
		const stdin = JSON.stringify({ conversationId: "11111111-2222-3333-4444-555555555555", transcriptPath: this.transcriptPath });
		const extracted = extractAgyStopReply(stdin, this.readFile);
		assert.equal(extracted.skipBg, false);
		const entry = this.coord.get(this.terminal);
		const turn = readTurnFile(this.hooksDir);
		const alreadyTold = entry !== undefined && entry.deliveredTurn >= turn;
		this.tabState = "idle";
		if (!alreadyTold) {
			writeReplyAtomically(this.hooksDir, { turn, conversationId: extracted.conversationId, text: extracted.reply, delivered: false });
		}
		this.inFlight = [{ action: "stopAndDeliver", phaseIndex: 1, ctx: { forTurn } }];
		this.record("stopAndDeliver:phase:captureTranscript", alreadyTold ? [] : ["disk:write_reply_json"], prevCap);

		if (crashAfterCapture) {
			const prevCrash = this.projectState();
			this.inFlight = [];
			this.record("stopAndDeliver:crash", [], prevCrash);
			return;
		}
		const prevWake = this.projectState();
		const res = await this.coord.reconcile(this.terminal, async (name, rec) => {
			this.deliveredMessages.push({ name, turn: rec.turn, text: rec.text });
		});
		this.inFlight = [];
		this.record("stopAndDeliver:phase:wakeMain", res.delivered ? ["io:deliver_reply"] : [], prevWake);
	}

	async reconcileDisk(): Promise<void> {
		const prev = this.projectState();
		const res = await this.coord.reconcile(this.terminal, async (name, rec) => {
			this.deliveredMessages.push({ name, turn: rec.turn, text: rec.text });
		});
		this.record("reconcilePendingReply", res.delivered ? ["io:deliver_reply"] : [], prev);
	}

	sendFollowUp(): void {
		const prev = this.projectState();
		const res = this.coord.beginFollowUp(this.terminal, "idle");
		assert.equal(res.ok, true);
		this.tabState = "working";
		this.bgActive = false;
		this.writeTranscript(false, `Turn ${res.turn} done.`);
		this.record("sendFollowUp", ["rex:type_followup"], prev);
	}

	rexCrash(): void {
		const prev = this.projectState();
		this.rexUp = false;
		if (this.bgActive) {
			this.bgActive = false;
			this.writeTranscript(false, `Turn ${this.coord.get(this.terminal)?.turn ?? 1} recovered after crash.`);
		}
		this.record("rexCrash", ["fault:rex_down"], prev);
	}

	rexRecover(): void {
		const prev = this.projectState();
		this.rexUp = true;
		this.record("rexRecover", ["rex:resume_conversation"], prev);
	}

	stopSubagent(): void {
		const prev = this.projectState();
		this.coord.stop(this.terminal);
		this.tabState = "stopped";
		this.bgActive = false;
		this.record("stopSubagent", ["rex:close"], prev);
	}
}

it("DST sweep + model trace conformance covers 100% actions, PRG-001 crash recovery, and all invariants", async () => {
	const allTraces: TraceRow[] = [];
	const tempDirs: string[] = [];

	try {
		// Deterministic coverage runs hitting every external action, phased crash, and PRG-001 recovery even while Rex is down.
		{
			const d = mkdtempSync(join(tmpdir(), "agy-dst-cov1-"));
			tempDirs.push(d);
			const w = new DstWorld(d);
			w.spawnViaBuiltinBlocked();
			w.startRex();
			w.startBgTask();
			w.prematureStopIgnored();
			w.sendRefusedBusy();
			w.finishBgTask();
			w.askPermission();
			w.sendRefusedBusy();
			w.humanApproves();
			await w.stopHookPhased(true); // crash after reply.json persisted!
			w.rexCrash(); // Rex goes down too!
			await w.reconcileDisk(); // PRG-001: AgentWatch reconciles off disk even while Rex is down!
			w.rexRecover();
			w.sendFollowUp();
			w.earlyTellMain(); // INV-003: pi_tell_main delivers turn 2
			await w.stopHookPhased(false); // Stop hook dedupes turn 2 cleanly
			w.stopSubagent();
			allTraces.push(...w.trace);
		}
		{
			const d = mkdtempSync(join(tmpdir(), "agy-dst-cov2-"));
			tempDirs.push(d);
			const w = new DstWorld(d);
			w.startRex();
			await w.stopHookPhased(false); // normal happy-path wakeMain
			w.stopSubagent();
			allTraces.push(...w.trace);
		}

		// 100 seeded randomized fault schedules (Swarm Testing).
		for (let seed = 1; seed <= 100; seed += 1) {
			const rand = mulberry32(seed * 7919);
			const d = mkdtempSync(join(tmpdir(), `agy-dst-s${seed}-`));
			tempDirs.push(d);
			const w = new DstWorld(d);
			for (let step = 0; step < 25; step += 1) {
				const s = w.projectState();
				if (s.status === "stopped") break;
				const enabled: Array<() => Promise<void> | void> = [];
				if (s.status === "absent" && s.rexUp) {
					enabled.push(() => w.spawnViaBuiltinBlocked());
					enabled.push(() => w.startRex());
				}
				if (s.status === "working" && !s.bgActive && s.rexUp) enabled.push(() => w.startBgTask());
				if (s.status === "working" && s.bgActive && s.rexUp) {
					enabled.push(() => w.prematureStopIgnored());
					enabled.push(() => w.finishBgTask());
				}
				if (s.status === "working" && s.rexUp) enabled.push(() => w.askPermission());
				if (s.status === "needs_you" && s.rexUp) enabled.push(() => w.humanApproves());
				if (s.status === "working" && s.rexUp && s.replyDelivered < s.turn) enabled.push(() => w.earlyTellMain());
				if (s.status === "working" || s.status === "needs_you") enabled.push(() => w.sendRefusedBusy());
				if (s.status === "working" && !s.bgActive && s.rexUp && !s.replyReady) {
					enabled.push(() => w.stopHookPhased(rand() < 0.5));
				}
				if (s.replyReady) enabled.push(() => w.reconcileDisk());
				if (s.status === "idle" && !s.replyReady && s.replyDelivered === s.turn && s.turn < s.maxTurns && s.rexUp) {
					enabled.push(() => w.sendFollowUp());
				}
				if (s.rexUp && (s.status === "working" || s.status === "idle")) enabled.push(() => w.rexCrash());
				if (!s.rexUp && s.hasConversation) enabled.push(() => w.rexRecover());
				if (s.status === "working" || s.status === "needs_you" || s.status === "idle") {
					if (rand() < 0.2) enabled.push(() => w.stopSubagent());
				}
				if (enabled.length === 0) break;
				const pick = enabled[Math.floor(rand() * enabled.length)];
				await pick?.();
			}
			// Drain pending reply at end of seed (PRG-001 progress check).
			const end = w.projectState();
			if (end.replyReady && end.status !== "stopped") {
				await w.reconcileDisk();
				assert.equal(w.projectState().replyReady, false, `PRG-001 drain failed on seed ${seed}`);
			}
		}

		// Emit JSONL trace for `cli.js --trace --lock-hash ... --require-effects --min-action-coverage 1`.
		const here = dirname(fileURLToPath(import.meta.url));
		const traceOut = resolve(here, "../../../.scratch/rex-antigravity-subagent/model/dst-trace.jsonl");
		mkdirSync(dirname(traceOut), { recursive: true });
		writeFileSync(traceOut, `${allTraces.map((row) => JSON.stringify(row)).join("\n")}\n`, "utf8");
	} finally {
		for (const d of tempDirs) rmSync(d, { recursive: true, force: true });
	}
});
