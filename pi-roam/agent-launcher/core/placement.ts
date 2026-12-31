// Where the sidebar puts an agent. Under its session's row while that row is in sight (rail-agents.tsx places it); in
// the top section while it is busy and its row is out of sight (a folded project, a session not loaded yet); and always
// in the top section, marked unlinked, when its session is gone: no row will ever come for it, idle or not.
import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { RunningAgent } from "../contract.ts";

/** The agents the top section lists, given the sessions whose rows hold their agents now. */
export function hiddenAgents(agents: readonly RunningAgent[], placed: ReadonlySet<SessionId>): RunningAgent[] {
	return agents.filter((agent) => !agent.linked || (agent.state !== "idle" && !placed.has(agent.session)));
}

/** The agents whose session is gone. */
export function unlinkedAgents(agents: readonly RunningAgent[]): RunningAgent[] {
	return agents.filter((agent) => !agent.linked);
}
