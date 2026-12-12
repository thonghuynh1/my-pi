import assert from "node:assert/strict";
import { test } from "node:test";
import { inheritExtensionProviders, withMetaToolAliases } from "../subagents.ts";

test("subagent runtimes inherit the parent's extension providers", () => {
  const native = { id: "codex-2" };
  const parent = {
    getRegisteredProviderIds: () => ["claude-bridge", "claude-bridge-2", "codex-2", "broken"],
    getRegisteredNativeProvider: (id: string) => (id === "codex-2" ? native : undefined),
    getRegisteredProviderConfig: (id: string) => (id.startsWith("claude") ? { api: id } : id === "broken" ? { api: "x" } : undefined),
  };
  const seen: unknown[] = [];
  const child = {
    registerProvider: (id: string, config: unknown) => {
      if (id === "broken") throw new Error("bad");
      seen.push([id, config]);
    },
    registerNativeProvider: (provider: unknown) => seen.push(provider),
  };
  const warn = console.warn;
  console.warn = () => {};
  try {
    inheritExtensionProviders(parent as never, child as never);
  } finally {
    console.warn = warn;
  }
  assert.deepEqual(seen, [["claude-bridge", { api: "claude-bridge" }], ["claude-bridge-2", { api: "claude-bridge-2" }], native]);
  assert.doesNotThrow(() => inheritExtensionProviders(parent as never, undefined));
  assert.doesNotThrow(() => inheritExtensionProviders({} as never, child as never));
});

test("Meta wire aliases prepend subagent tool renames without overriding user entries", () => {
  const ours = "subagent_wait=await_child_job,subagent_status=child_job_snapshot,subagent_cancel=cancel_child_job";
  assert.equal(withMetaToolAliases(undefined), ours);
  assert.equal(withMetaToolAliases(""), ours);
  assert.equal(withMetaToolAliases("  "), ours);
  assert.equal(withMetaToolAliases("subagent_wait=foo"), `${ours},subagent_wait=foo`);
  const once = withMetaToolAliases("subagent_wait=foo");
  assert.equal(withMetaToolAliases(once), once);
});
