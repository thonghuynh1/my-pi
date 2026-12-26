import {
	type Admission,
	type AdmitSelf,
	allow,
	type Context,
	type Ctx,
	constant,
	deny,
	type FacetHost,
	forbidden,
	invalid,
	type PiRoamPrincipal,
	untilAborted,
	type Watchable,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { callerOfPrincipal, givesTo, Things, WorkspaceKindOf } from "@earendil-works/pi-roam/v1/server";
import {
	checkMachine,
	MachineConnections,
	machineAccess,
	machineAnswer,
	reachMachine,
} from "@earendil-works/pi-roam/v1/server/environments";
import { nearestDefaults } from "@earendil-works/pi-roam/v1/server/sessions";
import { ProjectWorktrees, type WorktreesSnapshot } from "./contract.ts";
import { listLinkedWorktrees, removeLinkedWorktree } from "./worktrees-git.ts";

const POLL_MS = 15_000;

const NOT_A_PERSON: Admission<never> = deny("orca-sidebar: ProjectWorktrees is for people");
const NOT_IN_WORKSPACE: Admission<never> = deny("orca-sidebar: not in workspace");
const CAN_REMOVE: Admission<{ canRemove: boolean }> = allow({ canRemove: true });
const READ_ONLY: Admission<{ canRemove: boolean }> = allow({ canRemove: false });

function admitWorktrees(
	{ workspace }: { readonly workspace: WorkspaceId },
	principal: PiRoamPrincipal,
	self: AdmitSelf,
): Watchable<Admission<{ canRemove: boolean }>> {
	const caller = callerOfPrincipal(principal);
	if (caller.kind !== "person") return constant(NOT_A_PERSON);
	return self.derive([givesTo(self, workspace, caller)], ([given]) => {
		if (!Object.hasOwn(given, workspace)) return NOT_IN_WORKSPACE;
		return given[workspace]!.ticks.includes("move") ? CAN_REMOVE : READ_ONLY;
	});
}

async function every(ms: number, ctx: Context, look: () => Promise<void>): Promise<void> {
	let timer: NodeJS.Timeout | undefined;
	let over = false;
	const next = async () => {
		try {
			await look();
		} catch {
			// Kept running until `ctx` aborts; `loadSnapshot` publishes failures in state.
		} finally {
			if (!over) timer = setTimeout(() => void next(), ms);
		}
	};
	void next();
	try {
		await untilAborted(ctx);
	} finally {
		over = true;
		clearTimeout(timer);
	}
}

/** Serves `ProjectWorktrees` on `host`: lists linked git worktrees and removes them under workspace + machine checks. */
export function serveWorktrees(host: FacetHost<PiRoamPrincipal>): void {
	const removeChains = new Map<WorkspaceId, Promise<void>>();

	const serializeByWorkspace = <T>(workspace: WorkspaceId, fn: () => Promise<T>): Promise<T> => {
		const previous = removeChains.get(workspace) ?? Promise.resolve();
		const current = previous.then(fn, fn);
		const tail = current.then(
			() => {
				if (removeChains.get(workspace) === tail) removeChains.delete(workspace);
			},
			() => {
				if (removeChains.get(workspace) === tail) removeChains.delete(workspace);
			},
		);
		removeChains.set(workspace, tail);
		return current;
	};

	host.serve(
		ProjectWorktrees,
		({ workspace }, principal, admitted, own) => {
			const caller = callerOfPrincipal(principal);
			const things = own.get(Things, {});
			const keep = own.registry(MachineConnections);
			const snapshot = own.writable<WorktreesSnapshot>({ kind: "loading" });
			let latestSeq = 0;

			const publish = (next: WorktreesSnapshot) => {
				if (JSON.stringify(next) !== JSON.stringify(snapshot.value)) snapshot.set(next);
			};

			const loadSnapshot = async (ctx: Ctx<PiRoamPrincipal>): Promise<WorktreesSnapshot> => {
				try {
					const kind = (await ctx.get(WorkspaceKindOf, { workspace })).kind.value;
					if (kind !== Project.name) return { kind: "none" };
					const defaults = await nearestDefaults(workspace, ctx);
					if (defaults.location?.kind !== "folder") return { kind: "none" };
					const { machine, folder } = defaults.location.location;
					const answer = await machineAnswer(things, workspace, machine, caller, ctx);
					const access = machineAccess(caller, answer);
					if (access !== "use" && access !== "read") return { kind: "none" };
					const machineHost = await reachMachine(things, keep.value, workspace, machine, ctx);
					if (machineHost === undefined) return { kind: "none" };
					const listed = await listLinkedWorktrees(machineHost.env, folder, machineHost.platform, ctx);
					switch (listed.kind) {
						case "not-a-repo":
							return { kind: "none" };
						case "ok":
							return { kind: "ready", machine, worktrees: listed.worktrees };
						case "failed":
							return { kind: "failed", message: listed.message };
					}
				} catch (error) {
					if (ctx.abortSignal?.aborted) return snapshot.value;
					const message = error instanceof Error ? error.message : String(error);
					return { kind: "failed", message };
				}
			};

			const refreshNow = async (ctx: Ctx<PiRoamPrincipal>): Promise<void> => {
				const seq = ++latestSeq;
				const next = await loadSnapshot(ctx);
				if (ctx.abortSignal?.aborted || seq < latestSeq) return;
				publish(next);
			};

			own.onLive((ctx) => every(POLL_MS, ctx, () => refreshNow(ctx)));

			return {
				snapshot: own.derive([snapshot], ([now]) => now),
				canRemove: constant(admitted.canRemove),
				refresh: async (_args, ctx) => {
					await refreshNow(ctx);
					return null;
				},
				remove: async ({ path }, ctx) => {
					if (!admitted.canRemove) {
						throw forbidden("You do not have permission to remove worktrees in this project.");
					}
					const kind = (await ctx.get(WorkspaceKindOf, { workspace })).kind.value;
					if (kind !== Project.name) throw invalid("params", "Workspace is not a project.");
					const defaults = await nearestDefaults(workspace, ctx);
					if (defaults.location?.kind !== "folder") throw invalid("params", "Project has no folder location.");
					const { machine, folder } = defaults.location.location;
					const callCaller = callerOfPrincipal(ctx.principal ?? principal);
					const answer = await machineAnswer(things, workspace, machine, callCaller, ctx);
					checkMachine(machine, callCaller, answer);
					const machineHost = await reachMachine(things, keep.value, workspace, machine, ctx);
					if (machineHost === undefined) throw invalid("params", "Project machine is unavailable.");

					return serializeByWorkspace(workspace, async () => {
						try {
							return await removeLinkedWorktree(machineHost.env, folder, path, machineHost.platform, ctx);
						} finally {
							await refreshNow(ctx).catch(() => {});
						}
					});
				},
			};
		},
		{ admit: admitWorktrees },
	);
}
