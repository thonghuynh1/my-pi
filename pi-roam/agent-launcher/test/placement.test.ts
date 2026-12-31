// Where the sidebar puts an agent: under its session's row, in the top section while that row is out of sight, and
// always in the top section, marked unlinked, when its session is gone (its row can never come).
import assert from "node:assert/strict";
import { it } from "node:test";
import type { EpochMs, SessionId } from "@earendil-works/pi-roam/v1";
import type { RexTerminal, RunningAgent } from "../contract.ts";
import { hiddenAgents, unlinkedAgents } from "../core/placement.ts";

const agent = (terminal: string, session: string, state: RunningAgent["state"], linked = true): RunningAgent => ({
	session: session as SessionId,
	terminal: `block:${terminal}` as RexTerminal,
	name: terminal,
	state,
	since: 0 as EpochMs,
	shell: false,
	linked,
});

it("keeps agents of a placed session out of the top section", () => {
	const placed = new Set(["s1" as SessionId]);
	assert.deepEqual(hiddenAgents([agent("a", "s1", "working")], placed), []);
});

it("lists a busy agent whose row is out of sight, but not an idle one", () => {
	const none = new Set<SessionId>();
	const shown = hiddenAgents([agent("a", "s1", "working"), agent("b", "s1", "idle")], none).map((each) => each.name);
	assert.deepEqual(shown, ["a"]);
});

it("always lists an agent whose session is gone, idle too, as unlinked", () => {
	const orphan = agent("a", "gone", "idle", false);
	assert.deepEqual(hiddenAgents([orphan], new Set()), [orphan]);
	// Even if a row with that id were somehow placed, a gone session is not a home for it.
	assert.deepEqual(hiddenAgents([orphan], new Set(["gone" as SessionId])), [orphan]);
	assert.deepEqual(unlinkedAgents([orphan, agent("b", "s1", "working")]), [orphan]);
});
