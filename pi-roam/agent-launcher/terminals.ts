// The terminals plugin's own contract with its page, `Terminals { session }`: it isn't public, so it is written out here
// as Pi Roam 1.10 and 1.11 declare it (plugins/terminals/own.ts). Pi serves it only to a page whose contract is the same
// to the letter: after an update that changes it, the launcher says it can't reach the terminals, until this file is
// brought up to date. No other part of the plugin depends on it.

import {
	bool,
	Caller,
	EpochMs,
	int,
	listOf,
	lit,
	method,
	nul,
	obj,
	oneOf,
	opt,
	plugin,
	Server,
	SessionId,
	str,
	TypedPath,
	union,
} from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { Location } from "@earendil-works/pi-roam/v1/harness";
import { TerminalId } from "@earendil-works/pi-roam/v1/terminals";

const terminalsPlugin = plugin("pi.terminals");

const TERMINAL_SIZE = { cols: int({ min: 1, max: 1000 }), rows: int({ min: 1, max: 1000 }) };
const TerminalSize = obj(TERMINAL_SIZE);

const TerminalRun = union([
	obj({ kind: lit("running") }),
	obj({ kind: lit("ended"), at: EpochMs, exitCode: union([int(), nul()]) }),
]);

const TerminalRow = obj({
	terminal: TerminalId,
	number: int({ min: 1 }),
	name: str(),
	location: Location,
	opener: Caller,
	openedAt: EpochMs,
	run: TerminalRun,
});

const TerminalScreen = obj({
	terminal: TerminalId,
	title: str(),
	reachable: bool(),
	outputAt: EpochMs,
});

const TerminalPlace = obj({ machine: MachineId, folder: opt(TypedPath) });

const ColorScheme = oneOf("light", "dark");

const TerminalName = str({ min: 1, max: 60, pattern: "^[^\\n\\r]+$" });

const Closed = union([obj({ kind: lit("closed") }), obj({ kind: lit("busy"), program: str() })]);

const ResizeBy = union([obj({ kind: lit("drive"), drive: int({ min: 1 }) }), obj({ kind: lit("fit") })]);

const PAGE_COLORS = {
	foreground: int({ min: 0, max: 0xffffff }),
	background: int({ min: 0, max: 0xffffff }),
};

export const Terminals = terminalsPlugin.remote("terminals", {
	version: 1,
	params: { session: SessionId },
	hostAddress: () => Server(),
	// A present caller's admission carries no data.
	admission: obj({}),
	state: {
		terminals: listOf(TerminalRow),
		screens: listOf(TerminalScreen),
	},
	methods: {
		/**
		 * A new terminal, a login shell at `at` (a machine and folder the session may use: where the pane says New opens,
		 * "New terminal on…", "Start again here"), at `size` until a page resizes it; `scheme` (dark when left out)
		 * tells programs that read only their environment (`COLORFGBG`) whether the page is light or dark.
		 */
		open: method(
			obj({
				at: TerminalPlace,
				name: opt(TerminalName),
				size: TerminalSize,
				scheme: opt(ColorScheme),
			}),
			obj({ terminal: TerminalId }),
		),
		/**
		 * Where a browser attaches to `terminal` (the attach socket, `attachPath`): signed in as the calling sign-in
		 * for one use within 60 s, for that terminal only (a socket carries no bearer token).
		 */
		attach: method(obj({ terminal: TerminalId }), obj({ url: str() })),
		/** Closes `terminal`, killing its program; unless `force`, a job in front of its shell answers `busy` first. */
		close: method(obj({ terminal: TerminalId, force: opt(bool()) }), Closed),
		/** Renames `terminal` (`""`: no name). */
		rename: method(obj({ terminal: TerminalId, name: union([TerminalName, lit("")]) })),
		/**
		 * Sizes `terminal`'s program's terminal, every attached page hearing the size: for the driving page (`drive`, the
		 * number its socket was told: nothing once someone else typed since) or a Fit (`fit`, always: a person's, or a page's
		 * before its person's input).
		 */
		resize: method(obj({ terminal: TerminalId, ...TERMINAL_SIZE, by: ResizeBy })),
		/**
		 * Gives `terminal` a page's colours: the server makes the terminal's palette from them (`terminalPalette`, as the
		 * page does), which answers the program's colour queries; its light or dark reaches programs that follow it.
		 */
		theme: method(obj({ terminal: TerminalId, ...PAGE_COLORS })),
	},
});
