export default {
  name: "rex-antigravity-subagent",
  description: "Bounded lifecycle model of an Antigravity subagent routed via Rex (D1, D2, D4 Option A) with reply.json outbox, AgentWatch reconciler, pi_tell_main dedupe, follow-up guard, and Rex restart",
  bounds: { maxStates: 5000, maxDepth: 22, maxGraphStates: 200 },
  maxConcurrent: 2,

  init: () => ({
    status: "absent", // "absent" | "working" | "needs_you" | "idle" | "stopped"
    turn: 0,
    maxTurns: 2,
    bgActive: false,
    replyReady: false, // persisted reply.json on disk with delivered=false
    replyDelivered: 0, // highest turn delivered to main agent
    rexUp: true,
    hasConversation: false,
    wrongProviderFallback: false,
    garbledTyping: false,
  }),

  actions: {
    spawnViaBuiltinBlocked: {
      label: "accidental built-in spawn blocked with redirect to rex_agents__start",
      cite: "pi-roam/subagent-default/worker.ts:44",
      guard: (s) => s.status === "absent" && !s.wrongProviderFallback,
      step: (s) => ({ ...s }),
      effects: () => ["guard:redirect_to_rex"],
    },
    startRex: {
      label: "main agent starts Antigravity subagent in Rex terminal",
      cite: "pi-roam/agent-launcher/server.ts:104",
      guard: (s) => s.status === "absent" && s.rexUp,
      step: (s) => ({
        ...s,
        status: "working",
        turn: 1,
        bgActive: false,
        replyReady: false,
        hasConversation: true,
      }),
      effects: () => ["rex:open_agy"],
    },
    startBgTask: {
      label: "agy starts a background command during turn",
      guard: (s) => s.status === "working" && !s.bgActive && s.rexUp,
      step: (s) => ({ ...s, bgActive: true }),
      effects: () => [],
    },
    prematureStopIgnored: {
      label: "agy Stop hook ignored while background task is still running",
      cite: "F:/MyWork/tstack/app/modules/worker-runner/lib/adapters.ts:154",
      guard: (s) => s.status === "working" && s.bgActive && s.rexUp,
      step: (s) => ({ ...s }),
      effects: () => ["hook:stop_ignored_bg"],
    },
    finishBgTask: {
      label: "agy background command completes",
      guard: (s) => s.status === "working" && s.bgActive && s.rexUp,
      step: (s) => ({ ...s, bgActive: false }),
      effects: () => [],
    },
    askPermission: {
      label: "agy pauses waiting for human permission approval",
      guard: (s) => s.status === "working" && s.rexUp,
      step: (s) => ({ ...s, status: "needs_you" }),
      effects: () => ["ui:needs_you"],
    },
    humanApproves: {
      label: "human approves permission in Rex terminal",
      guard: (s) => s.status === "needs_you" && s.rexUp,
      step: (s) => ({ ...s, status: "working" }),
      effects: () => ["human:approve"],
    },
    earlyTellMain: {
      label: "agy calls pi_tell_main during turn; server delivers once and marks turn delivered",
      cite: "pi-roam/agent-launcher/bridge.ts:86",
      guard: (s) => s.status === "working" && s.rexUp && s.replyDelivered < s.turn,
      step: (s) => ({ ...s, replyDelivered: s.turn, replyReady: false }),
      effects: () => ["io:deliver_reply"],
    },
    reconcilePendingReply: {
      label: "AgentWatch 1.5s loop reconciles undelivered reply.json on disk (even while Rex is down)",
      cite: "pi-roam/agent-launcher/watch.ts:35",
      internal: true,
      guard: (s) => s.replyReady && s.status !== "stopped",
      step: (s) =>
        s.replyDelivered < s.turn
          ? { ...s, replyReady: false, replyDelivered: s.turn }
          : { ...s, replyReady: false },
      effects: (prev, next) => (next.replyDelivered > prev.replyDelivered ? ["io:deliver_reply"] : []),
    },
    sendFollowUp: {
      label: "main agent sends follow-up when tab is idle and current turn delivered",
      cite: "pi-roam/agent-launcher/server.ts:130",
      guard: (s) =>
        s.status === "idle" && !s.replyReady && s.replyDelivered === s.turn && s.turn < s.maxTurns && s.rexUp,
      step: (s) => ({ ...s, status: "working", turn: s.turn + 1, bgActive: false }),
      effects: () => ["rex:type_followup"],
    },
    sendRefusedBusy: {
      label: "rex_agents__send refuses cleanly while working or needs_you",
      guard: (s) => s.status === "working" || s.status === "needs_you",
      step: (s) => ({ ...s }),
      effects: () => ["guard:refuse_send_busy"],
    },
    rexCrash: {
      label: "Rex server restarts unexpectedly",
      guard: (s) => s.rexUp && (s.status === "working" || s.status === "idle"),
      step: (s) => ({ ...s, rexUp: false, bgActive: false }),
      effects: () => ["fault:rex_down"],
    },
    rexRecover: {
      label: "Rex comes back and launcher resumes agy conversation",
      cite: "pi-roam/agent-launcher/resume.ts:1",
      guard: (s) => !s.rexUp && s.hasConversation && s.status !== "stopped",
      step: (s) => ({ ...s, rexUp: true }),
      effects: () => ["rex:resume_conversation"],
    },
    stopSubagent: {
      label: "main agent stops the Rex subagent and drops any late reply",
      guard: (s) => s.status === "working" || s.status === "needs_you" || s.status === "idle",
      step: (s) => ({ ...s, status: "stopped", bgActive: false, replyReady: false }),
      effects: () => ["rex:close"],
    },
  },

  phasedActions: {
    stopAndDeliver: {
      label: "agy Stop hook writes reply.json from transcriptPath and pings bridge",
      guard: (s) => s.status === "working" && !s.bgActive && s.rexUp && !s.replyReady,
      readDecide: (s) => ({ forTurn: s.turn }),
      allowCrash: true,
      phases: [
        {
          name: "captureTranscript",
          apply: (s, ctx) => {
            if (s.status !== "working" || s.bgActive || s.turn !== ctx.forTurn) return s;
            // If pi_tell_main already delivered this turn, just settle idle without re-queuing.
            if (s.replyDelivered >= ctx.forTurn) return { ...s, status: "idle", replyReady: false };
            return { ...s, status: "idle", replyReady: true };
          },
          effects: (prev, next) => (!prev.replyReady && next.replyReady ? ["disk:write_reply_json"] : []),
        },
        {
          name: "wakeMain",
          apply: (s, ctx) =>
            s.replyReady && s.status !== "stopped" && s.replyDelivered < ctx.forTurn
              ? { ...s, replyReady: false, replyDelivered: ctx.forTurn }
              : { ...s, replyReady: false },
          effects: (prev, next) => (next.replyDelivered > prev.replyDelivered ? ["io:deliver_reply"] : []),
        },
      ],
    },
  },

  invariants: {
    "INV-001": {
      rule: "When Antigravity is the chosen subagent provider, Pi Roam never silently falls back to another provider",
      harm: "Work silently burns quota on the wrong model/account without telling the user",
      check: (s) => !s.wrongProviderFallback,
    },
    "INV-002": {
      rule: "A turn reply is never captured or delivered while an agy background command is still running",
      harm: "Main agent receives a premature incomplete reply before background commands finish",
      check: (s) => !(s.replyReady && s.bgActive),
    },
    "INV-003": {
      rule: "Each completed turn delivers at most one reply to the main agent (deduped across Stop hook and pi_tell_main)",
      harm: "Duplicate wakes from Stop hook + pi_tell_main cause redundant or conflicting main-agent turns",
      check: (s) => s.replyDelivered <= s.turn,
    },
    "INV-004": {
      rule: "Follow-up text is never typed into a Rex terminal while agy is working or waiting on human approval",
      harm: "Follow-up prompt corrupts an active turn or accidentally answers a permission dialog",
      check: (s) => !s.garbledTyping,
    },
  },

  stepProperties: {
    "INV-005": {
      rule: "Delivered turn count is monotonically non-decreasing and increments by at most 1 per step",
      harm: "A state overwrite loses delivery history or skips a turn",
      check: (prev, next) => next.replyDelivered >= prev.replyDelivered && next.replyDelivered - prev.replyDelivered <= 1,
    },
  },

  progress: {
    "PRG-001": {
      rule: "A captured reply.json for a non-stopped subagent is eventually delivered once Rex/Pi is up",
      harm: "Captured reply is orphaned on disk and main agent waits forever",
      pending: (s) => s.replyReady && s.status !== "stopped",
      done: (s) => !s.replyReady || s.status === "stopped",
      fairness: { weak: ["reconcilePendingReply", "rexRecover"] },
    },
  },

  terminal: (s) =>
    (s.status === "idle" && !s.replyReady && s.replyDelivered === s.turn && s.rexUp) ||
    s.status === "stopped",

  stateLabel: (s) => `${s.status} (t=${s.turn}, bg=${s.bgActive}, ready=${s.replyReady}, deliv=${s.replyDelivered}, rex=${s.rexUp})`,
};
