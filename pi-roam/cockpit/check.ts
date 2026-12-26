// Whether a grill's live cockpit keeps up with its ledger: hackathon-grill-me's `flow-cli check-cockpit`, run as is.

import { execFile } from "node:child_process";
import { access, stat } from "node:fs/promises";
import { join, sep } from "node:path";

/** flow-cli checkouts looked at, `COCKPIT_FLOW_CLI` before them. */
const FLOW_CLIS = [
	"F:/MyWork/PrecioHackathon/hackathon-grill-me/dist/formal/flow-cli.js",
	"C:/Hackathon/hackathon-grill-me/dist/formal/flow-cli.js",
];
const RUN_MS = 15_000;

export type CockpitCheck = { readonly checked: boolean; readonly ok: boolean; readonly problems: string[] };
/** Ids shown of a long list in a finding; the rest only counted. */
const IDS_SHOWN = 6;

/** A finding's long list of decision ids, cut to its first few and how many more. */
export function shorten(message: string): string {
	return message.replace(/\b(D\d+(?:, D\d+)+)\b/g, (list) => {
		const ids = list.split(", ");
		return ids.length <= IDS_SHOWN ? list : `${ids.slice(0, IDS_SHOWN).join(", ")} +${ids.length - IDS_SHOWN} more`;
	});
}

export const NOT_CHECKED: CockpitCheck = { checked: false, ok: true, problems: [] };

/** The feature folder (`.scratch/<feature>`) a plan's folder is in, and the ticket to check: its slice, else `auto`. */
export function scopeOf(folder: string): { scratch: string; ticket: string } | undefined {
	const parts = folder.split(/[\\/]/);
	const at = parts.lastIndexOf(".scratch");
	if (at < 0 || at + 1 >= parts.length) return undefined;
	const scratch = parts.slice(0, at + 2).join(sep);
	const slice = parts[at + 2] === "slices" ? parts[at + 3] : undefined;
	return { scratch, ticket: slice ?? "auto" };
}

const there = (path: string) =>
	access(path).then(
		() => true,
		() => false,
	);

async function flowCli(): Promise<string | undefined> {
	const own = process.env.COCKPIT_FLOW_CLI;
	for (const cli of own === undefined ? FLOW_CLIS : [own]) if (await there(cli)) return cli;
	return undefined;
}

type Finding = { readonly code: string; readonly level: string; readonly message: string };
type Result = {
	readonly ok: boolean;
	readonly required: boolean;
	readonly skipped: string | null;
	readonly findings: readonly Finding[];
};

/** By ledger and spec times: a check runs again only once one of them changed. */
const seen = new Map<string, { readonly key: string; readonly check: CockpitCheck }>();

/** The check of the plan in `folder`; not checked where there is no flow-cli, no ledger or nothing to check. */
export async function checkCockpit(folder: string): Promise<CockpitCheck> {
	const scope = scopeOf(folder);
	const cli = await flowCli();
	if (scope === undefined || cli === undefined) return NOT_CHECKED;
	const ledger = await stat(join(scope.scratch, "ledger.md")).catch(() => undefined);
	if (ledger === undefined) return NOT_CHECKED;
	const spec = join(folder, "plan.spec.json");
	const key = `${ledger.mtimeMs}:${(await stat(spec).catch(() => undefined))?.mtimeMs ?? 0}`;
	const last = seen.get(folder);
	if (last?.key === key) return last.check;
	const result = await new Promise<Result | undefined>((done) => {
		execFile(
			process.execPath,
			[cli, "check-cockpit", scope.scratch, "--ticket", scope.ticket, "--spec", spec, "--json"],
			{ timeout: RUN_MS, windowsHide: true },
			(_error, stdout) => {
				try {
					done(JSON.parse(stdout) as Result);
				} catch {
					done(undefined);
				}
			},
		);
	});
	const check: CockpitCheck =
		result === undefined || !result.required || result.skipped !== null
			? NOT_CHECKED
			: {
					checked: true,
					ok: result.ok,
					problems: result.findings
						.filter(({ level }) => level === "error")
						.map(({ code, message }) => `${code} ${shorten(message)}`),
				};
	seen.set(folder, { key, check });
	return check;
}
