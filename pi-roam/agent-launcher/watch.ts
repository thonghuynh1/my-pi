// The watch over the agents, on the server for its life, so work that ends while no page is open is still told. Every
// second and a half it reconciles undelivered subagent `reply.json` files off disk (independent of Rex availability)
// and reads the screens of the agents' Rex terminals; a terminal Rex no longer has is forgotten. It also holds the
// plugin's link to Rex, ending it with the plugin.

import { randomUUID } from "node:crypto";
import {
	arr,
	bool,
	type Context,
	type Ctx,
	contribute,
	type EpochMs,
	epochNow,
	type FacetHost,
	invalid,
	method,
	obj,
	oneOf,
	type PiRoamPrincipal,
	reportError,
	SessionId,
	str,
	untilAborted,
} from "@earendil-works/pi-roam/v1";
import { matchesHash, ServerRuntime, WorkspaceKindOf } from "@earendil-works/pi-roam/v1/server";
import { SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { dropFiles, hooksFolderOf, pruneFiles } from "./bridge-files.ts";
import { Launched, RexTerminal, RunningAgent } from "./contract.ts";
import { startLooking } from "./core/look-loop.ts";
import { RexSubagentCoordinator, type SubagentEntry } from "./core/subagent-lifecycle.ts";
import { detect } from "./detect.ts";
import { agentLauncherPlugin } from "./plugin.ts";
import { isConversationId, Resumes, resumeLine, resumeLineOf } from "./resume.ts";
import type { RexTerminalHub } from "./rex-hub.ts";
import type { RexLink } from "./rex-link.ts";
import { screens } from "./screens.ts";
import { LaunchedStore } from "./store.ts";
import { toMain } from "./talk.ts";
import { type AgentState, Track } from "./track.ts";

const LOOK_MS = 1500;
/** How many consecutive polls a terminal must be absent from Rex's block list before it is forgotten. */
const MISSING_STEADY = 2;

/** The watch as `RunningAgents` reads it. */
export const AgentWatch = agentLauncherPlugin.local("watch", {
	version: 7,
	params: {},
	members: {
		agents: arr(RunningAgent),
		/** Gives `terminal` the bridge key hashed `hash`. */
		key: method(obj({ terminal: RexTerminal, hash: str() })),
		/** Whether `token` is a terminal's bridge key. */
		holds: method(obj({ token: str() }), obj({ held: bool() })),
		/** The agent holding `token` says it is in `state`; `held`: whether the key is a terminal's. */
		told: method(obj({ token: str(), state: oneOf("working", "needs", "done", "idle") }), obj({ held: bool() })),
		/** The conversation of the agent holding `token` (agy's hooks), kept to resume it after Rex restarts. */
		conversation: method(obj({ token: str(), id: str() }), obj({ held: bool() })),
		/** The agent holding `token`: its terminal, session and name (all empty: no agent the watch follows). */
		whose: method(obj({ token: str() }), obj({ terminal: str(), session: str(), name: str() })),
		/** The agents running in `session`. */
		of: method(obj({ session: str() }), obj({ agents: arr(RunningAgent) })),
		launched: method(Launched),
		/** Registers `terminal` as a rex_agents__start subagent with persisted name & turn counter. */
		registerSubagent: method(obj({ terminal: RexTerminal, name: str() })),
		/** Records `pi_tell_main` delivery for a subagent terminal; returns whether main should be notified (INV-003). */
		markSubagentDelivered: method(obj({ terminal: RexTerminal }), obj({ deliver: bool() })),
		/** Checks whether a follow-up send is allowed and advances turn counter when allowed (INV-004 + F-009). */
		beginSubagentFollowUp: method(obj({ terminal: RexTerminal }), obj({ ok: bool(), why: str(), subagent: bool() })),
		/** Marks a subagent terminal stopped and clears pending reply files (INV-005). */
		stopSubagent: method(obj({ terminal: RexTerminal })),
		/** The command line `terminal`'s agent was started with, as typed (resume.ts). */
		line: method(obj({ terminal: RexTerminal, line: str() })),
		seen: method(obj({ terminal: RexTerminal })),
		/** Binds `terminal`'s agent to `session`, which has to be an existing session. */
		move: method(obj({ terminal: RexTerminal, session: SessionId })),
	},
});

type Watched = {
	/** Its session; changed only by `move`. */
	session: SessionId;
	/** A plain shell: idle, its prompt no end of an agent. */
	readonly shell: boolean;
	track: Track;
	/** The screen looked at last. */
	screen: string;
	since: EpochMs;
	name: string;
	/** Whether the last look left something to settle with no more output. */
	settling: boolean;
	/** Consecutive polls where this terminal was missing from Rex's list (guards against stale snapshots). */
	missing: number;
};

/** Serves the watch on `host`, reading screens through `link`, and holds it for the plugin's life. */
export function serveWatch(host: FacetHost<PiRoamPrincipal>, link: RexLink, hub?: RexTerminalHub): void {
	host.serve(AgentWatch, (_params, self) => {
		const store = self.get(LaunchedStore, {});
		const runtime = self.registry(ServerRuntime);
		const agents = self.writable<RunningAgent[]>([]);
		const watched = new Map<RexTerminal, Watched>();
		const coordinator = new RexSubagentCoordinator();
		/** The bridge key's hash of each terminal that has one. */
		const keys = new Map<RexTerminal, string>();
		/** Each agy's conversation (resume.ts), and the terminals waiting to be resumed since Rex restarted. */
		const conversations = new Map<RexTerminal, string>();
		/** Each agent's command line as typed. */
		const lines = new Map<RexTerminal, string>();
		const persistSubagent = async (entry: SubagentEntry, ctx: Context) => {
			await store.subagent(
				{
					terminal: entry.terminal as RexTerminal,
					name: entry.name,
					turn: entry.turn,
					deliveredTurn: entry.deliveredTurn,
					stopped: entry.stopped,
				},
				ctx,
			);
		};
		const deliverReply = async (session: SessionId, name: string, text: string, ctx: Context) => {
			const message = text.trim() || "(Antigravity finished with no text output.)";
			await runtime.value.host.root(
				async (root) =>
					(await root.get(SessionControl, { session })).send(
						{
							text: toMain(name, message),
							author: { kind: "plugin", plugin: agentLauncherPlugin.name, name },
							requestId: randomUUID(),
						},
						root,
					),
				ctx,
			);
		};
		/** PRG-001: reconcile any undelivered `reply.json` off disk independent of Rex availability. */
		const reconcilePendingReplies = async (ctx: Context) => {
			for (const entry of coordinator.all()) {
				const terminal = entry.terminal as RexTerminal;
				const agent = watched.get(terminal);
				if (agent === undefined) continue;
				try {
					const result = await coordinator.reconcile(terminal, async (name, record) => {
						if (
							record.conversationId &&
							isConversationId(record.conversationId) &&
							conversations.get(terminal) !== record.conversationId
						) {
							conversations.set(terminal, record.conversationId);
							await store.conversation({ terminal, conversation: record.conversationId }, ctx);
						}
						await deliverReply(agent.session, name, record.text, ctx);
					});
					if (result.delivered) await persistSubagent(entry, ctx);
				} catch (error) {
					reportError("agent launcher: a subagent reply could not be delivered yet", error);
				}
			}
		};
		/** The line that brings `terminal`'s agent back in its conversation (or its saved launch line if no turn ran yet);
		 * an Antigravity started before lines were kept gets the one its hooks folder makes. */
		const lineOf = (terminal: RexTerminal): string | undefined => {
			const conversation = conversations.get(terminal);
			const launched = lines.get(terminal);
			if (launched !== undefined) return resumeLineOf(launched, conversation);
			if (conversation !== undefined && watched.get(terminal)?.name.startsWith("Antigravity")) {
				return resumeLine(conversation, hooksFolderOf(terminal));
			}
			return undefined;
		};
		/**
		 * Whether each watched agent's session still exists, read live (`WorkspaceKindOf` is null once a workspace is removed).
		 * A binding is restored from the store as it was saved, so a session removed meanwhile leaves its agent with no row in
		 * the sidebar: it is published unlinked and the page offers to move it. One hold per session, for the watch's life.
		 */
		const kinds = new Map<SessionId, { readonly kind: { readonly value: string | null } }>();
		const linkedOf = (session: SessionId): boolean => {
			const held = kinds.get(session);
			if (held === undefined) return true;
			try {
				return held.kind.value !== null;
			} catch {
				return true;
			}
		};
		const holdKinds = async (ctx: Ctx<PiRoamPrincipal>) => {
			for (const { session } of watched.values()) {
				if (kinds.has(session)) continue;
				try {
					kinds.set(session, await ctx.get(WorkspaceKindOf, { workspace: session }));
				} catch (error) {
					reportError("agent launcher: whether a session still exists could not be read", error);
				}
			}
		};
		const resumes = new Resumes();
		/** When the Rex server last seen started; undefined until read from the store. */
		let rexStarted: string | undefined;
		const holder = (token: string) => [...keys].find(([, hash]) => matchesHash(token, hash))?.[0];
		const add = (session: SessionId, terminal: RexTerminal, shell: boolean, name = "") => {
			if (!watched.has(terminal))
				watched.set(terminal, {
					session,
					shell,
					track: new Track(),
					screen: "",
					since: epochNow(),
					name,
					settling: true,
					missing: 0,
				});
		};
		const tell = () => {
			const now = [...watched].flatMap(([terminal, { session, shell, name, track, since }]): RunningAgent[] =>
				name === ""
					? []
					: [{ session, terminal, name, state: track.state, since, shell, linked: linkedOf(session) }],
			);
			if (JSON.stringify(now) !== JSON.stringify(agents.value)) agents.set(now);
		};
		const forget = async (terminal: RexTerminal, ctx: Context) => {
			watched.delete(terminal);
			keys.delete(terminal);
			conversations.delete(terminal);
			lines.delete(terminal);
			coordinator.forget(terminal);
			resumes.forget(terminal);
			await store.forget({ terminal }, ctx);
			await dropFiles(terminal);
			await screens.drop(terminal).catch(() => undefined);
		};
		const look = async (ctx: Ctx<PiRoamPrincipal>) => {
			// PRG-001: deliver captured replies off disk BEFORE checking Rex, so a Rex outage never strands a finished reply.
			await reconcilePendingReplies(ctx);
			if (watched.size === 0) return tell();
			// Snapshot watched BEFORE listing Rex blocks so a terminal launched while `link.list()` is in flight is
			// never checked against a stale `rows` list and erroneously forgotten.
			const snapshot = [...watched.entries()];
			// Rex away: nothing is known, so nothing is forgotten.
			const rows = await link.list().catch(() => undefined);
			if (rows === undefined) return;
			// Hydrate terminal names from Rex before checking Rex restart so `lineOf()` fallbacks see each terminal's real name.
			for (const [terminal, agent] of snapshot) {
				if (watched.get(terminal) !== agent) continue;
				const row = rows.find((each) => each.terminal === terminal);
				if (row !== undefined && agent.name === "") agent.name = row.name || "Agent";
			}
			// Publish the agents as soon as their names and sessions are known, before the screens are read one by one:
			// right after a restart the sidebar can place them at once; their states follow below.
			await holdKinds(ctx);
			tell();
			// Rex restarted (its start time moved): its terminals' programs started again, agy as the latest conversation
			// or not at all; each managed agent with a resume line is brought back once its shell shows.
			const started = await link.started().catch(() => "");
			if (started !== "" && started !== rexStarted) {
				if (rexStarted !== undefined && rexStarted !== "") {
					const again = snapshot
						.map(([terminal]) => terminal)
						.filter((terminal) => watched.get(terminal)?.shell === false && lineOf(terminal) !== undefined);
					for (const terminal of again) {
						const agent = watched.get(terminal);
						if (agent !== undefined) agent.track = new Track();
					}
					resumes.restarted(again, Date.now());
				}
				rexStarted = started;
				await store.fact({ name: "rex-started", value: started }, ctx);
			}
			// Warm active watched terminals in `hub` (passive read-only streams) so clicking any agent in the sidebar is instant.
			if (hub !== undefined) {
				const watchedRows = snapshot
					.map(([terminal]) => rows.find((each) => each.terminal === terminal))
					.filter((row): row is NonNullable<typeof row> => row !== undefined);
				if (watchedRows.length > 0) hub.warm(watchedRows);
			}
			// Read screens of non-shell agents in parallel (skip plain shells: they never need screen-based state detection).
			const screenEntries = await Promise.all(
				snapshot.map(async ([terminal, agent]) => {
					if (watched.get(terminal) !== agent) return { terminal, agent, row: undefined, screen: undefined };
					const row = rows.find((each) => each.terminal === terminal);
					if (row === undefined || agent.shell) return { terminal, agent, row, screen: undefined };
					const screen = await link.screen(row).catch(() => undefined);
					return { terminal, agent, row, screen };
				}),
			);
			for (const { terminal, agent, row, screen } of screenEntries) {
				if (watched.get(terminal) !== agent) continue;
				if (row === undefined) {
					agent.missing += 1;
					if (agent.missing >= MISSING_STEADY) {
						await forget(terminal, ctx).catch((error: unknown) =>
							reportError("agent launcher: a gone terminal was not forgotten", error),
						);
					}
					continue;
				}
				agent.missing = 0;
				agent.name = agent.name || row.name || "Agent";
				if (agent.shell || screen === undefined) continue;
				if (resumes.has(terminal)) {
					const step = resumes.saw(terminal, detect(screen.title, screen.lines), Date.now());
					if (step === "wait") continue;
					const again = step === "type" ? lineOf(terminal) : undefined;
					if (again !== undefined) {
						await link
							.send(terminal, again)
							.catch((error: unknown) => reportError("agent launcher: an Antigravity was not resumed", error));
						continue;
					}
				}
				const text = screen.lines.join("\n");
				if (text === agent.screen && !agent.settling) continue;
				const moved = text !== agent.screen;
				agent.screen = text;
				const before: AgentState = agent.track.state;
				const said = detect(screen.title, screen.lines);
				if (agent.track.take(said) === "gone") {
					await forget(terminal, ctx).catch((error: unknown) =>
						reportError("agent launcher: a gone terminal was not forgotten", error),
					);
					continue;
				}
				agent.settling = moved || said === "shell" || (said === "idle" && agent.track.state !== "idle");
				if (agent.track.state !== before) agent.since = epochNow();
			}
			tell();
		};
		self.onLive(async (ctx) => {
			for (const { terminal, hash } of (await store.keys.all.page({}, 500, ctx)).items) keys.set(terminal, hash);
			for (const { terminal, conversation } of (await store.conversations.all.page({}, 500, ctx)).items)
				conversations.set(terminal, conversation);
			for (const { terminal, line } of (await store.lines.all.page({}, 500, ctx)).items) lines.set(terminal, line);
			const subagentRows = new Map<
				RexTerminal,
				{ name: string; turn: number; deliveredTurn: number; stopped: boolean }
			>();
			for (const row of (await store.subagents.all.page({}, 500, ctx)).items) {
				subagentRows.set(row.terminal, row);
				coordinator.register({
					terminal: row.terminal,
					name: row.name,
					hooksDir: hooksFolderOf(row.terminal),
					turn: row.turn,
					deliveredTurn: row.deliveredTurn,
					stopped: row.stopped,
					writeTurn: false,
				});
			}
			rexStarted =
				(await store.facts.all.page({}, 50, ctx)).items.find(({ name }) => name === "rex-started")?.value ?? "";
			await screens.prune().catch(() => undefined);
			await pruneFiles(new Set(keys.keys())).catch((error: unknown) =>
				reportError("agent launcher: old bridge keys were not removed", error),
			);
			const shells = new Set((await store.shells.all.page({}, 500, ctx)).items.map(({ terminal }) => terminal));
			for (const { session, terminal } of (await store.launched.all.page({}, 500, ctx)).items)
				add(session, terminal, shells.has(terminal), subagentRows.get(terminal)?.name ?? "");
			const stop = startLooking(
				() => look(ctx),
				LOOK_MS,
				(error: unknown) => reportError("agent launcher: the agents' screens could not be read", error),
			);
			try {
				await untilAborted(ctx);
			} finally {
				stop();
				hub?.dispose();
				link.dispose();
			}
		});
		return {
			agents: self.derive([agents], ([now]) => now),
			launched: async ({ session, terminal, shell, name }, ctx) => {
				await store.keep({ session, terminal, shell }, ctx);
				add(session, terminal, shell, name);
				tell();
				return null;
			},
			registerSubagent: async ({ terminal, name }, ctx) => {
				const entry = coordinator.register({
					terminal,
					name,
					hooksDir: hooksFolderOf(terminal),
					turn: 1,
					deliveredTurn: 0,
				});
				const agent = watched.get(terminal);
				if (agent !== undefined) {
					agent.name = name;
					agent.track.told("working");
					agent.since = epochNow();
					tell();
				}
				await persistSubagent(entry, ctx);
				return null;
			},
			markSubagentDelivered: async ({ terminal }, ctx) => {
				const deliver = coordinator.onEarlyTellMain(terminal);
				const entry = coordinator.get(terminal);
				if (entry !== undefined && deliver) await persistSubagent(entry, ctx);
				return { deliver };
			},
			beginSubagentFollowUp: async ({ terminal }, ctx) => {
				if (!coordinator.has(terminal)) return { ok: true, why: "", subagent: false };
				const agent = watched.get(terminal);
				const state = agent?.track.state ?? "idle";
				const result = coordinator.beginFollowUp(terminal, state);
				if (!result.ok) return { ok: false, why: result.why, subagent: true };
				const entry = coordinator.get(terminal);
				if (entry !== undefined) await persistSubagent(entry, ctx);
				if (agent !== undefined) {
					agent.track.told("working");
					agent.since = epochNow();
					tell();
				}
				return { ok: true, why: "", subagent: true };
			},
			stopSubagent: async ({ terminal }, ctx) => {
				const entry = coordinator.stop(terminal);
				if (entry !== undefined) await persistSubagent(entry, ctx);
				return null;
			},
			line: async ({ terminal, line }, ctx) => {
				lines.set(terminal, line);
				await store.line({ terminal, line }, ctx);
				return null;
			},
			key: async ({ terminal, hash }, ctx) => {
				await store.key({ terminal, hash }, ctx);
				keys.set(terminal, hash);
				return null;
			},
			holds: async ({ token }) => ({ held: holder(token) !== undefined }),
			whose: async ({ token }) => {
				const terminal = holder(token);
				const agent = terminal === undefined ? undefined : watched.get(terminal);
				if (terminal === undefined || agent === undefined) return { terminal: "", session: "", name: "" };
				return { terminal, session: agent.session, name: agent.name };
			},
			of: async ({ session }) => ({
				agents: [...watched].flatMap(([terminal, agent]): RunningAgent[] =>
					agent.session === session && agent.name !== ""
						? [
								{
									session: agent.session,
									terminal,
									name: agent.name,
									state: agent.track.state,
									since: agent.since,
									shell: agent.shell,
									linked: linkedOf(agent.session),
								},
							]
						: [],
				),
			}),
			told: async ({ token, state }, ctx) => {
				const terminal = holder(token);
				if (terminal === undefined) return { held: false };
				const agent = watched.get(terminal);
				if (agent === undefined) return { held: false };
				if (agent.shell) return { held: true };
				const before = agent.track.state;
				agent.track.told(state);
				if (state !== before) {
					agent.since = epochNow();
					tell();
				}
				if (state === "done" && coordinator.has(terminal)) {
					await reconcilePendingReplies(ctx);
				}
				return { held: true };
			},
			conversation: async ({ token, id }, ctx) => {
				const terminal = holder(token);
				if (terminal === undefined || !watched.has(terminal)) return { held: false };
				if (isConversationId(id) && conversations.get(terminal) !== id) {
					conversations.set(terminal, id);
					await store.conversation({ terminal, conversation: id }, ctx);
				}
				return { held: true };
			},
			move: async ({ terminal, session }, ctx) => {
				const agent = watched.get(terminal);
				if (agent === undefined) throw invalid("params", "That agent isn't running any more.");
				const held = await ctx.get(WorkspaceKindOf, { workspace: session });
				if (held.kind.value !== SessionWorkspace.name)
					throw invalid("params", "There is no such session to move the agent to.");
				kinds.set(session, held);
				await store.keep({ session, terminal, shell: agent.shell }, ctx);
				agent.session = session;
				tell();
				return null;
			},
			seen: async ({ terminal }) => {
				const agent = watched.get(terminal);
				if (agent?.track.state === "done") {
					agent.track.seen();
					agent.since = epochNow();
					tell();
				}
				return null;
			},
		};
	});
	contribute(host, agentLauncherPlugin.id("watching"), (self) => void self.get(AgentWatch, {}));
}
