// Per-terminal persisted turn counter (`turn.json`) and atomic reply outbox (`reply.json`) in hooks/<id>/.

import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface ReplyRecord {
	readonly turn: number;
	readonly conversationId?: string;
	readonly text: string;
	readonly error?: string;
	readonly delivered: boolean;
}

const TURN_FILE = "turn.json";
const REPLY_FILE = "reply.json";

function atomicWriteJson(filePath: string, data: unknown): void {
	const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
	writeFileSync(tmp, JSON.stringify(data), "utf8");
	renameSync(tmp, filePath);
}

export function writeTurnFile(hooksDir: string, turn: number): void {
	mkdirSync(hooksDir, { recursive: true });
	atomicWriteJson(join(hooksDir, TURN_FILE), { turn });
}

export function readTurnFile(hooksDir: string): number {
	try {
		const parsed = JSON.parse(readFileSync(join(hooksDir, TURN_FILE), "utf8")) as { turn?: unknown };
		return typeof parsed.turn === "number" && Number.isInteger(parsed.turn) && parsed.turn >= 1 ? parsed.turn : 1;
	} catch {
		return 1;
	}
}

export function writeReplyAtomically(hooksDir: string, record: ReplyRecord): void {
	mkdirSync(hooksDir, { recursive: true });
	atomicWriteJson(join(hooksDir, REPLY_FILE), record);
}

export function readPendingReply(hooksDir: string): ReplyRecord | undefined {
	try {
		const parsed = JSON.parse(readFileSync(join(hooksDir, REPLY_FILE), "utf8")) as Partial<ReplyRecord> | null;
		if (
			parsed === null ||
			typeof parsed !== "object" ||
			typeof parsed.turn !== "number" ||
			typeof parsed.text !== "string" ||
			parsed.delivered !== false
		) {
			return undefined;
		}
		return {
			turn: parsed.turn,
			text: parsed.text,
			delivered: false,
			...(typeof parsed.conversationId === "string" ? { conversationId: parsed.conversationId } : {}),
			...(typeof parsed.error === "string" ? { error: parsed.error } : {}),
		};
	} catch {
		return undefined;
	}
}

export function markReplyDelivered(hooksDir: string, turn: number): void {
	const pending = readPendingReply(hooksDir);
	if (pending === undefined || pending.turn > turn) return;
	writeReplyAtomically(hooksDir, { ...pending, delivered: true });
}

export function clearReplyFile(hooksDir: string): void {
	rmSync(join(hooksDir, REPLY_FILE), { force: true });
	rmSync(join(hooksDir, TURN_FILE), { force: true });
}
