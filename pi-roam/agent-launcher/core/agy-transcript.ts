// Antigravity (`agy`) Stop-hook transcript parser and background-task guard (reusing tstack's verified format).

export interface TranscriptStep {
	readonly index: number;
	readonly type: string;
	readonly content: string;
}

export interface AgyStopExtraction {
	readonly conversationId?: string;
	readonly skipBg: boolean;
	readonly reply: string;
	readonly error: string;
}

const BACKGROUND_TASK_STARTED =
	/Tool is running as a background task with task id: (\S+)(?:[\s\S]*?Task logs are available at: (file:\/\/\S+))?/gu;
const BACKGROUND_TASK_FINISHED = /Task id "([^"]+)" finished/gu;
const TIMER_SETTLED = /^\[[^\]]*\] Timer (?:fired|cancelled)/mu;

function parseJsonObject(text: string): Record<string, unknown> | undefined {
	try {
		const parsed: unknown = JSON.parse(text.replace(/^\uFEFF/, ""));
		return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
			? (parsed as Record<string, unknown>)
			: undefined;
	} catch {
		return undefined;
	}
}

function fileUrlPath(url: string): string {
	const path = decodeURIComponent(new URL(url).pathname);
	return /^\/[A-Za-z]:/u.test(path) ? path.slice(1) : path;
}

export function parseAgyTranscriptSteps(text: string | null): TranscriptStep[] {
	if (text === null) return [];
	const steps: TranscriptStep[] = [];
	for (const line of text.split(/\r?\n/u)) {
		const value = parseJsonObject(line);
		if (value === undefined || typeof value.step_index !== "number" || typeof value.type !== "string") continue;
		steps.push({
			index: value.step_index,
			type: value.type,
			content: typeof value.content === "string" ? value.content : "",
		});
	}
	return steps;
}

export function hasRunningBackgroundTask(
	steps: readonly TranscriptStep[],
	readFile: (path: string) => string | null,
): boolean {
	const running = new Map<string, string | undefined>();
	for (const step of steps) {
		for (const match of step.content.matchAll(BACKGROUND_TASK_STARTED)) {
			const id = match[1];
			if (id !== undefined) running.set(id, match[2]);
		}
		for (const match of step.content.matchAll(BACKGROUND_TASK_FINISHED)) {
			const id = match[1];
			if (id !== undefined) running.delete(id);
		}
	}
	return [...running.values()].some((log) => log === undefined || !TIMER_SETTLED.test(readFile(fileUrlPath(log)) ?? ""));
}

export function lastReply(steps: readonly TranscriptStep[]): string {
	for (let i = steps.length - 1; i >= 0; i -= 1) {
		const step = steps[i];
		if (step === undefined) continue;
		if (step.type === "USER_INPUT") return "";
		if (step.type === "PLANNER_RESPONSE" && step.content.trim() !== "") return step.content;
	}
	return "";
}

export function extractAgyStopReply(stdin: string, readFile: (path: string) => string | null): AgyStopExtraction {
	const payload = parseJsonObject(stdin);
	if (payload === undefined) return { skipBg: false, reply: "", error: "" };
	const conversationId =
		typeof payload.conversationId === "string" && payload.conversationId !== "" ? payload.conversationId : undefined;
	const error = typeof payload.error === "string" ? payload.error.trim() : "";
	const steps =
		typeof payload.transcriptPath === "string" ? parseAgyTranscriptSteps(readFile(payload.transcriptPath)) : [];
	const skipBg = error === "" && hasRunningBackgroundTask(steps, readFile);
	if (skipBg) return { ...(conversationId === undefined ? {} : { conversationId }), skipBg: true, reply: "", error: "" };
	return {
		...(conversationId === undefined ? {} : { conversationId }),
		skipBg: false,
		reply: lastReply(steps),
		error,
	};
}
