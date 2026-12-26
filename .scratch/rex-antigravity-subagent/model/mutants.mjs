const withBaseAction = (model, name, patch) => {
  const orig = model.actions[name];
  return {
    ...model,
    actions: {
      ...model.actions,
      [name]: {
        ...orig,
        ...(patch.guard ? { guard: (s) => patch.guard(s.base) } : {}),
        ...(patch.step ? { step: (s) => ({ base: patch.step(s.base), inFlight: s.inFlight }) } : {}),
      },
    },
  };
};

export default [
  {
    label: "allow built-in spawn to silently fall back to wrong provider",
    expect: "INV-001",
    mutate: (model) =>
      withBaseAction(model, "spawnViaBuiltinBlocked", {
        step: (b) => ({ ...b, wrongProviderFallback: true }),
      }),
  },
  {
    label: "skip bgActive guard during captureTranscript",
    expect: "INV-002",
    mutate: (model) =>
      withBaseAction(model, "stopAndDeliver:phase:captureTranscript", {
        step: (b) => (b.status === "working" ? { ...b, status: "idle", replyReady: true } : b),
      }),
  },
  {
    label: "allow pi_tell_main to double-deliver the same turn",
    expect: "INV-003",
    mutate: (model) =>
      withBaseAction(model, "earlyTellMain", {
        guard: (b) => b.status === "working" && b.rexUp,
        step: (b) => ({ ...b, replyDelivered: b.replyDelivered + 1, replyReady: false }),
      }),
  },
  {
    label: "allow rex_agents__send to type into Rex while working or needs_you",
    expect: "INV-004",
    mutate: (model) =>
      withBaseAction(model, "sendRefusedBusy", {
        step: (b) => ({ ...b, garbledTyping: true }),
      }),
  },
  {
    label: "decrement replyDelivered on stop",
    expect: "INV-005",
    mutate: (model) =>
      withBaseAction(model, "stopSubagent", {
        step: (b) => ({
          ...b,
          status: "stopped",
          bgActive: false,
          replyReady: false,
          replyDelivered: Math.max(0, b.replyDelivered - 1),
        }),
      }),
  },
  {
    label: "disable AgentWatch disk reconciler so crashed Stop reply stays orphaned",
    expect: "PRG-001",
    mutate: (model) =>
      withBaseAction(model, "reconcilePendingReply", {
        guard: () => false,
      }),
  },
];
