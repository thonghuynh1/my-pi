/**
 * Background commands supervised outside the Pi host, with session-scoped recovery: the pi CLI's side. What the jobs and
 * the bg_* tools do is in pi-roam/background-jobs/core/, shared with the Pi Roam plugin; change behaviour and wording there.
 */
import type { ExtensionAPI, ExtensionContext, ExtensionCommandContext, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { Type, type TSchema } from "typebox";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { type BackgroundJob, SessionJobs, type Told } from "../pi-roam/background-jobs/core/jobs.ts";
import { resolveShell } from "../pi-roam/background-jobs/core/shell.ts";
import {
  type Answer, DELIVERY_HEADER, finishedText, inputJob, jobStatus, killJob, listJobs, PROTOCOL, runJob, SLEEP_REFUSED, sleeps, TOOLS,
} from "../pi-roam/background-jobs/core/tools.ts";
import { createManagedExtension, loadCapabilityVisibilitySettings } from "./lib/capability-visibility.ts";
import { durableSessionDirectory, hasRecordedUserMessage } from "./lib/durable-jobs.ts";
import { registerBackgroundCacheWarming, commandExpectsContinuation } from "./lib/background-cache-warming.ts";
import { BACKGROUND_START_CHANNEL, isBackgroundStartRequest, type BackgroundJobState } from "./lib/background-start.ts";

export type { BackgroundJob, JobStatus } from "../pi-roam/background-jobs/core/jobs.ts";
export { resolveShell };
export const piExtension = { id: "background-jobs" };
const SUPERVISOR_PATH = fileURLToPath(new URL("../pi-roam/background-jobs/core/supervisor.mjs", import.meta.url));

export default function backgroundJobsExtension(pi: ExtensionAPI): void {
  const visibility = loadCapabilityVisibilitySettings();
  for (const warning of visibility.warnings) console.warn(`[background-jobs] ${warning.message}`);
  const managed = createManagedExtension(pi, { id: piExtension.id, visibility: visibility.settings });
  const registerTool = <P extends TSchema>(tool: ToolDefinition<P, any> & { defaultVisibility: "agent-visible" }) => managed.registerTool({ ...tool });
  const fallbackSessionId = randomUUID();
  let jobs: SessionJobs | undefined;
  let monitor: NodeJS.Timeout | undefined;
  let active = false;
  let lastContext: ExtensionContext | undefined;
  let isAgentBusy = false;
  let hasUserTurnPending = false;
  let compactionInProgress = false;
  let deliveryInFlight: Told[] | undefined;
  let deliveryAccepted = false;
  let deliveryMessage: string | undefined;
  let deliveryTimer: NodeJS.Timeout | undefined;

  const cacheWarming = registerBackgroundCacheWarming(pi, () => active && !!jobs?.list().some(commandExpectsContinuation));

  function updateStatusWidget(): void {
    if (!lastContext?.hasUI || typeof lastContext.ui?.setWidget !== "function") return;
    const live = jobs?.running() ?? [];
    lastContext.ui.setWidget("bg-jobs-status", live.length ? [`⚡ [bg] ${live.length} running: ${live.map((job) => job.id).join(", ")}`] : undefined);
  }
  function clearDelivery(): void {
    if (deliveryTimer) clearTimeout(deliveryTimer);
    deliveryTimer = undefined;
    deliveryInFlight = undefined;
    deliveryAccepted = false;
    deliveryMessage = undefined;
  }
  function stopMonitoring(): void {
    if (monitor) clearInterval(monitor);
    monitor = undefined;
    clearDelivery();
  }
  function confirmDelivery(): void {
    if (!deliveryMessage || !hasRecordedUserMessage(lastContext, deliveryMessage)) return;
    jobs?.confirm(deliveryInFlight ?? []);
    clearDelivery();
  }
  function flushPendingWakes(): void {
    if (!jobs || !active || isAgentBusy || hasUserTurnPending || compactionInProgress || deliveryInFlight) return;
    const ready = jobs.untold();
    if (!ready.length) return;
    deliveryInFlight = jobs.told(ready);
    deliveryTimer = setTimeout(() => { confirmDelivery(); clearDelivery(); flushPendingWakes(); }, 60_000);
    deliveryTimer.unref();
    deliveryMessage = finishedText(jobs, ready);
    pi.sendUserMessage(deliveryMessage, { deliverAs: "followUp" });
  }
  function reconcile(): void {
    jobs?.reconcile();
    flushPendingWakes();
  }
  /** The jobs of the session `ctx` is in, opened when it is another one. */
  function attach(ctx: ExtensionContext): SessionJobs {
    const directory = durableSessionDirectory(ctx, "background", fallbackSessionId);
    if (jobs?.directory === directory && active) { cacheWarming.bind(ctx); return jobs; }
    cacheWarming.clear();
    stopMonitoring();
    const opened = new SessionJobs({
      directory, supervisor: SUPERVISOR_PATH, changed: updateStatusWidget,
      startFailed: () => {
        if (!active || jobs !== opened) return;
        try { reconcile(); } catch (error) { console.error("[background-jobs] failed to commit spawn failure", error); }
      },
    });
    jobs?.close();
    jobs = opened;
    active = true;
    lastContext = ctx;
    cacheWarming.bind(ctx);
    isAgentBusy = false;
    hasUserTurnPending = false;
    compactionInProgress = false;
    reconcile();
    monitor = setInterval(() => {
      try { reconcile(); } catch (error) { console.error("[background-jobs] reconciliation failed", error); }
    }, 250);
    monitor.unref();
    updateStatusWidget();
    return opened;
  }
  /** `attach`, with what the supervisors wrote taken in. */
  function current(ctx: ExtensionContext): SessionJobs {
    const session = attach(ctx);
    reconcile();
    return session;
  }
  function stateOf(job: BackgroundJob): BackgroundJobState {
    switch (job.status) {
      case "running": return { status: "running" };
      case "completed": case "failed": return { status: job.status, exitCode: job.exitCode ?? null };
      case "killed": case "timed_out": case "interrupted": return { status: job.status, error: job.error };
      default: { const _exhaustive: never = job.status; return _exhaustive; }
    }
  }
  const answered = ({ text, details }: Answer) => ({ content: [{ type: "text" as const, text }], details });

  pi.events?.on(BACKGROUND_START_CHANNEL, (data) => {
    if (!isBackgroundStartRequest(data) || data.handle) return;
    try {
      const session = attach(data.ctx);
      const job = session.start({ requestId: data.requestId, command: data.command, cwd: data.cwd, notifyOnFinish: false });
      data.handle = {
        id: job.id,
        logFilePath: job.logFilePath,
        poll: () => { reconcile(); return stateOf(job); },
        notifyWhenFinished: () => { job.notifyOnFinish = true; session.persist(); reconcile(); },
        kill: () => { if (job.status === "running") session.kill(job); },
      };
    } catch (error) {
      data.error = error instanceof Error ? error.message : String(error);
    }
  });

  pi.on("session_start", async (_event, ctx) => { attach(ctx); });
  pi.on("session_shutdown", async () => {
    active = false;
    stopMonitoring();
    jobs?.close();
    jobs?.persist();
    // Supervisors deliberately outlive Pi. bg_kill /jobs kill stops them.
  });
  pi.on("agent_start", () => { isAgentBusy = true; if (deliveryAccepted) confirmDelivery(); });
  pi.on("turn_start", () => { isAgentBusy = true; });
  pi.on("input", (event) => {
    if (deliveryInFlight && event.source === "extension" && event.text.startsWith(DELIVERY_HEADER)) {
      if (event.streamingBehavior) confirmDelivery();
      else deliveryAccepted = true;
    } else hasUserTurnPending = true;
  });
  pi.on("turn_end", () => confirmDelivery());
  pi.on("agent_settled", () => { isAgentBusy = false; hasUserTurnPending = false; confirmDelivery(); clearDelivery(); flushPendingWakes(); });
  pi.on("session_before_compact", () => { compactionInProgress = true; });
  const onCompactionEnd = () => {
    compactionInProgress = false;
    const timer = setTimeout(flushPendingWakes, 0);
    timer.unref();
  };
  pi.on("session_compact", onCompactionEnd);
  pi.on("session_compact_failed", onCompactionEnd);
  pi.on("before_agent_start", (event) => ({ systemPrompt: `${event.systemPrompt}\n\n${PROTOCOL}` }));
  pi.on("tool_call", async (event) => {
    if (event.toolName !== "bash" || !jobs?.running().length) return;
    if (sleeps((event.input as { command?: string }).command ?? "")) return { block: true, reason: SLEEP_REFUSED };
  });

  registerTool({
    name: TOOLS.run.name, label: TOOLS.run.label, defaultVisibility: "agent-visible",
    description: TOOLS.run.description("On Windows uses cmd.exe, not Git Bash."),
    parameters: Type.Object({
      command: Type.String(), cwd: Type.Optional(Type.String()),
      timeoutSeconds: Type.Optional(Type.Number({ minimum: 0 })),
      notifyOnFinish: Type.Optional(Type.Boolean()),
    }),
    async execute(toolCallId, params, _signal, _onUpdate, ctx) {
      return answered(runJob(attach(ctx), { ...params, requestId: toolCallId, cwd: params.cwd ?? ctx.cwd, shellLabel: resolveShell().label }));
    },
    renderResult(result, _options, _theme) {
      const content = result.content[0];
      return new Text(content?.type === "text" ? content.text : "", 0, 0);
    },
  });
  registerTool({
    name: TOOLS.status.name, label: TOOLS.status.label, description: TOOLS.status.description, defaultVisibility: "agent-visible",
    parameters: Type.Object({ jobId: Type.String(), lines: Type.Optional(Type.Number()) }),
    async execute(_id, params, _signal, _update, ctx) { return answered(jobStatus(current(ctx), params)); },
  });
  registerTool({
    name: TOOLS.list.name, label: TOOLS.list.label, description: TOOLS.list.description, defaultVisibility: "agent-visible",
    parameters: Type.Object({ status: Type.Optional(Type.String()) }),
    async execute(_id, params, _signal, _update, ctx) { return answered(listJobs(current(ctx), params)); },
  });
  registerTool({
    name: TOOLS.kill.name, label: TOOLS.kill.label, description: TOOLS.kill.description, defaultVisibility: "agent-visible",
    parameters: Type.Object({ jobId: Type.String() }),
    async execute(_id, params, _signal, _update, ctx) { return answered(killJob(current(ctx), params)); },
  });
  registerTool({
    name: TOOLS.input.name, label: TOOLS.input.label, description: TOOLS.input.description, defaultVisibility: "agent-visible",
    parameters: Type.Object({ jobId: Type.String(), input: Type.String() }),
    async execute(_id, params, _signal, _update, ctx) { return answered(inputJob(current(ctx), params)); },
  });
  managed.registerCommand("jobs", {
    description: "Manage durable jobs: /jobs [list|kill <id>|tail <id> [lines]|clear]",
    handler: async (args: string, ctx: ExtensionCommandContext) => {
      const session = current(ctx);
      const [action = "list", id, count] = args.trim().split(/\s+/);
      if (action === "clear") {
        ctx.ui.notify(`Cleared ${session.clearFinished()} finished background jobs from registry (logs retained).`, "info");
      } else if (action === "kill") {
        const job = session.get(id);
        if (!job || job.status !== "running") { ctx.ui.notify(`Job '${id}' is not running.`, "warning"); return; }
        session.kill(job);
        ctx.ui.notify(`Termination requested for ${id}.`, "info");
      } else if (action === "tail" || action === "log") {
        const job = session.get(id);
        ctx.ui.notify(job ? `Tail of ${id}:\n${session.tail(job, Number(count ?? 30))}` : `Job '${id}' not found.`, "info");
      } else {
        const all = session.list();
        ctx.ui.notify(all.length ? `Background Jobs:\n${all.map((job) => `${job.id} [${job.status}] - ${job.command}`).join("\n")}` : "No background jobs recorded.", "info");
      }
    },
  });
}
