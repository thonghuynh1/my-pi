import { spawn as nodeSpawn, type ChildProcess } from "node:child_process";
import type { EventEmitter } from "node:events";
import type { Readable } from "node:stream";
import {
	ANTIGRAVITY_PROVIDER,
	formatAgyModelArg,
	isAntigravityProvider,
} from "../../pi-roam/subagent-default/core/antigravity.ts";

export interface AgySpawnedProcess extends EventEmitter {
	readonly stdout: Readable | null;
	readonly stderr: Readable | null;
	kill(signal?: NodeJS.Signals | number): boolean;
}

export type AgySpawnFn = (
	command: string,
	args: readonly string[],
	options: { readonly cwd: string; readonly windowsHide: boolean; readonly stdio: ["ignore", "pipe", "pipe"] },
) => AgySpawnedProcess;

export type AgyStreamEvent =
	| { readonly kind: "init"; readonly conversationId?: string; readonly model?: string }
	| {
			readonly kind: "step";
			readonly conversationId?: string;
			readonly stepType: string;
			readonly state: string;
			readonly textDelta?: string;
			readonly toolName?: string;
	  }
	| {
			readonly kind: "result";
			readonly conversationId?: string;
			readonly status: "SUCCESS" | "ERROR";
			readonly response: string;
			readonly error?: string;
			readonly numTurns: number;
			readonly usage?: {
				readonly inputTokens: number;
				readonly outputTokens: number;
				readonly cacheTokens: number;
				readonly totalTokens: number;
			};
	  };

export interface AgyRunOptions {
	readonly model: string;
	readonly thinking?: string;
	readonly cwd: string;
	readonly prompt: string;
	readonly conversationId?: string;
	readonly signal?: AbortSignal;
	readonly timeoutSeconds?: number;
	readonly onDelta?: (delta: string) => void;
	readonly onTool?: (name: string) => void;
	readonly onToolEnd?: (name: string, isError: boolean) => void;
	readonly spawn?: AgySpawnFn;
}

export interface AgyRunResult {
	readonly status: "completed" | "error";
	readonly output: string;
	readonly error?: string;
	readonly conversationId?: string;
	readonly turns: number;
	readonly toolCalls: Array<{ name: string; args: unknown; isError?: boolean }>;
	readonly usage?: {
		readonly inputTokens: number;
		readonly outputTokens: number;
		readonly cacheTokens: number;
		readonly totalTokens: number;
		readonly costUsd: number;
		readonly modelId?: string;
	};
}

export function isAntigravityModelRef(value: string | undefined): boolean {
	if (!value) return false;
	const trimmed = value.trim();
	const slash = trimmed.indexOf("/");
	return slash > 0 && isAntigravityProvider(trimmed.slice(0, slash));
}

export function parseAntigravityModelRef(value: string): { readonly model: string; readonly thinking?: string } {
	const trimmed = value.trim();
	const withoutProvider = trimmed.startsWith(`${ANTIGRAVITY_PROVIDER}/`)
		? trimmed.slice(ANTIGRAVITY_PROVIDER.length + 1)
		: trimmed;
	const colon = withoutProvider.lastIndexOf(":");
	if (colon > 0) {
		return { model: withoutProvider.slice(0, colon), thinking: withoutProvider.slice(colon + 1) };
	}
	return { model: withoutProvider };
}

/** Uniform `agy -p` print-mode arguments matching `tstack` (`--dangerously-skip-permissions`, `-p <prompt>`). */
export function buildAgyPrintArgs(opts: {
	readonly model: string;
	readonly thinking?: string;
	readonly conversationId?: string;
	readonly prompt: string;
}): string[] {
	const args = [
		"--output-format",
		"stream-json",
		"--dangerously-skip-permissions",
		"--model",
		formatAgyModelArg(opts.model, opts.thinking),
	];
	if (opts.conversationId) {
		args.push("--conversation", opts.conversationId);
	}
	args.push("-p", opts.prompt);
	return args;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;
}

function num(value: unknown): number {
	return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

export function parseAgyStreamLine(line: string): AgyStreamEvent | undefined {
	const trimmed = line.trim();
	if (!trimmed.startsWith("{")) return undefined;
	let parsed: unknown;
	try {
		parsed = JSON.parse(trimmed);
	} catch {
		return undefined;
	}
	const obj = asRecord(parsed);
	if (!obj || typeof obj.event !== "string") return undefined;

	if (obj.event === "init") {
		const init = asRecord(obj.init);
		return {
			kind: "init",
			conversationId: typeof obj.conversation_id === "string" ? obj.conversation_id : undefined,
			model: typeof init?.model === "string" ? init.model : undefined,
		};
	}

	if (obj.event === "step_update") {
		const su = asRecord(obj.step_update);
		if (!su) return undefined;
		return {
			kind: "step",
			conversationId: typeof su.conversation_id === "string" ? su.conversation_id : undefined,
			stepType: typeof su.step_type === "string" ? su.step_type : "",
			state: typeof su.state === "string" ? su.state : "",
			textDelta: typeof su.text_delta === "string" ? su.text_delta : undefined,
			toolName: typeof su.tool_name === "string" ? su.tool_name : undefined,
		};
	}

	if (obj.event === "result") {
		const res = asRecord(obj.result);
		if (!res) return undefined;
		const usageObj = asRecord(res.usage);
		const usage = usageObj
			? {
					inputTokens: num(usageObj.input_tokens),
					outputTokens: num(usageObj.output_tokens),
					cacheTokens: num(usageObj.cache_read_tokens),
					totalTokens: num(usageObj.total_tokens),
				}
			: undefined;
		return {
			kind: "result",
			conversationId: typeof res.conversation_id === "string" && res.conversation_id ? res.conversation_id : undefined,
			status: res.status === "SUCCESS" ? "SUCCESS" : "ERROR",
			response: typeof res.response === "string" ? res.response : "",
			error: typeof res.error === "string" && res.error ? res.error : undefined,
			numTurns: Math.max(0, Math.floor(num(res.num_turns))),
			usage,
		};
	}

	return undefined;
}

const defaultSpawn: AgySpawnFn = (command, args, options): ChildProcess =>
	nodeSpawn(command, [...args], options);

export async function runAgySubagent(opts: AgyRunOptions): Promise<AgyRunResult> {
	const args = buildAgyPrintArgs({
		model: opts.model,
		thinking: opts.thinking,
		conversationId: opts.conversationId,
		prompt: opts.prompt,
	});
	const spawnFn = opts.spawn ?? defaultSpawn;
	const child = spawnFn("agy", args, {
		cwd: opts.cwd,
		windowsHide: true,
		stdio: ["ignore", "pipe", "pipe"],
	});

	let conversationId = opts.conversationId;
	let streamedText = "";
	let finalResponse: string | undefined;
	let resultStatus: "SUCCESS" | "ERROR" | undefined;
	let resultError: string | undefined;
	let turns = 0;
	const toolCalls: Array<{ name: string; args: unknown; isError?: boolean }> = [];
	let usage: AgyRunResult["usage"];
	let stderrText = "";
	let aborted = false;
	let timedOut = false;

	const killChild = () => {
		try {
			child.kill("SIGTERM");
		} catch {
			// already exited
		}
	};

	const onAbort = () => {
		aborted = true;
		killChild();
	};
	opts.signal?.addEventListener("abort", onAbort, { once: true });
	if (opts.signal?.aborted) onAbort();

	let timer: NodeJS.Timeout | undefined;
	if (opts.timeoutSeconds && opts.timeoutSeconds > 0) {
		timer = setTimeout(() => {
			timedOut = true;
			killChild();
		}, opts.timeoutSeconds * 1000);
		timer.unref?.();
	}

	let buffer = "";
	const handleLine = (line: string) => {
		const ev = parseAgyStreamLine(line);
		if (!ev) return;
		if (ev.conversationId) conversationId = ev.conversationId;
		if (ev.kind === "step") {
			if (ev.textDelta) {
				streamedText += ev.textDelta;
				opts.onDelta?.(ev.textDelta);
			}
			if (ev.toolName) {
				if (ev.state === "ACTIVE") {
					toolCalls.push({ name: ev.toolName, args: {} });
					opts.onTool?.(ev.toolName);
				} else if (ev.state === "DONE" || ev.state === "ERROR") {
					opts.onToolEnd?.(ev.toolName, ev.state === "ERROR");
				}
			}
		} else if (ev.kind === "result") {
			resultStatus = ev.status;
			finalResponse = ev.response;
			resultError = ev.error;
			turns = Math.max(turns, ev.numTurns);
			if (ev.usage) {
				usage = {
					...ev.usage,
					costUsd: 0,
					modelId: formatAgyModelArg(opts.model, opts.thinking),
				};
			}
		}
	};

	child.stdout?.setEncoding("utf8");
	child.stdout?.on("data", (chunk: string) => {
		buffer += chunk;
		const lines = buffer.split(/\r?\n/);
		buffer = lines.pop() ?? "";
		for (const line of lines) handleLine(line);
	});
	child.stderr?.setEncoding("utf8");
	child.stderr?.on("data", (chunk: string) => {
		if (stderrText.length < 4000) stderrText += chunk;
	});

	const exitCode = await new Promise<number | null>((resolve) => {
		child.once("error", (err: Error) => {
			resultError = err.message;
			resolve(1);
		});
		child.once("close", (code: number | null) => {
			if (buffer.trim()) handleLine(buffer);
			resolve(code);
		});
	});

	if (timer) clearTimeout(timer);
	opts.signal?.removeEventListener("abort", onAbort);

	const output = (finalResponse ?? streamedText).trim();
	if (aborted) {
		return { status: "error", output, error: "Subagent cancelled.", conversationId, turns: Math.max(turns, 1), toolCalls, usage };
	}
	if (timedOut) {
		return { status: "error", output, error: "Subagent timed out.", conversationId, turns: Math.max(turns, 1), toolCalls, usage };
	}
	if (resultStatus === "ERROR" || (exitCode !== 0 && resultStatus !== "SUCCESS")) {
		const error = resultError || stderrText.trim() || `agy exited with code ${exitCode ?? "unknown"}`;
		return { status: "error", output, error, conversationId, turns, toolCalls, usage };
	}
	return {
		status: "completed",
		output,
		conversationId,
		turns: Math.max(turns, 1),
		toolCalls,
		usage,
	};
}
