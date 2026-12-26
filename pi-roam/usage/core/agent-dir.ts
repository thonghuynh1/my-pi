// pi's own folder, as pi finds it (`PI_CODING_AGENT_DIR`, else `~/.pi/agent`): its logins, account lists and the readings
// kept for every pi of this computer.

import { homedir } from "node:os";
import path from "node:path";

export function getAgentDir(): string {
	const named = process.env.PI_CODING_AGENT_DIR;
	if (!named) return path.join(homedir(), ".pi", "agent");
	return named === "~" || named.startsWith("~/") || named.startsWith("~\\") ? path.join(homedir(), named.slice(2)) : named;
}
