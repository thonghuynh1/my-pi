// Production `RexTerminalHub` wired to `RexControl`, `rexSocket`, and `screens`.

import type { RexTerminal } from "./contract.ts";
import {
	type HubDeps,
	RexTerminalHubCore,
	type TerminalHandle,
	type TerminalSize,
	type TerminalSubscriber,
	type ThemeSnapshot,
} from "./core/rex-hub.ts";
import { RexControl, rexSocket } from "./rex.ts";
import { screens } from "./screens.ts";

export type { TerminalHandle, TerminalSize, TerminalSubscriber, ThemeSnapshot };

export class RexTerminalHub extends RexTerminalHubCore {
	constructor(deps: Partial<HubDeps> = {}) {
		super({
			openControl: deps.openControl ?? ((name) => RexControl.open(name)),
			openDataSocket: deps.openDataSocket ?? (() => rexSocket("/api/data", "rex.data.terminal.v1")),
			saveScreen: deps.saveScreen ?? ((terminal, vt) => screens.save(terminal as RexTerminal, vt)),
			loadScreen: deps.loadScreen ?? ((terminal) => screens.get(terminal as RexTerminal)),
			...(deps.idleTtlMs !== undefined ? { idleTtlMs: deps.idleTtlMs } : {}),
			...(deps.maxWarmChannels !== undefined ? { maxWarmChannels: deps.maxWarmChannels } : {}),
			...(deps.prewarmMax !== undefined ? { prewarmMax: deps.prewarmMax } : {}),
			...(deps.prewarmStaggerMs !== undefined ? { prewarmStaggerMs: deps.prewarmStaggerMs } : {}),
			...(deps.reportError !== undefined ? { reportError: deps.reportError } : {}),
		});
	}
}
