// The server's part: the agents installed on its computer, told to people signed in; those running, told to owners; and
// Rex's terminals, where the agents run, with the socket a page shows one through.

import { stat } from "node:fs/promises";
import { allow, constant, defineFacet, deny, reportError, type SessionId, untilAborted } from "@earendil-works/pi-roam/v1";
import { admitOwner, hashToken, newToken, ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { AGENTS, freeName } from "./agents.ts";
import { attachPath, MUX_PATH, serveAttach } from "./attach.ts";
import { bridgeUrl, connected, serveBridge } from "./bridge.ts";
import { dropFiles, SHIM, writeAgyHooks, writeConfig, writeHooks, writeKey } from "./bridge-files.ts";
import { Installed, type RexRow, type RexTerminal, RexTerminals, RunningAgents, SessionAgents } from "./contract.ts";
import { buildAgyRexCommand } from "./core/agy-args.ts";
import { detect } from "./detect.ts";
import { serveFont } from "./font.ts";
import { endingsOf, installed } from "./installed.ts";
import { RexTerminalHub } from "./rex-hub.ts";
import { AGENTS_SESSION, RexLink } from "./rex-link.ts";
import { screens } from "./screens.ts";
import { serveStore } from "./store.ts";
import { fromMain, subagentTask } from "./talk.ts";
import { AgentWatch, serveWatch } from "./watch.ts";

const NOT_PERSON = deny("agent launcher: people only");
const NOT_WORKER = deny("agent launcher: a session's agents only");
const PERSON = allow({});
/** How often the list of Rex's terminals is read while a page follows it. */
const LIST_MS = 2000;
/** How long `SessionAgents.start` waits for `agy` to leave the shell prompt before delivering the initial task. */
const AGY_READY_MS = 25_000;
const AGY_POLL_MS = 350;

export default defineFacet((host) => {
	const link = new RexLink();
	const hub = new RexTerminalHub({ reportError });
	serveStore(host);
	serveWatch(host, link, hub);
	serveAttach(host, link, hub);
	serveFont(host);
	serveBridge(host);

	/** Opens a Rex terminal wired to the Pi bridge, recording its clean base launch command for Rex-restart resume. */
	async function openTerminal(
		{ session, name, folder, command, subagent }: { session: SessionId; name: string; folder: string; command: string; subagent: boolean },
		watch: {
			launched: (args: { session: SessionId; terminal: RexTerminal; shell: boolean; name: string }, ctx: Parameters<typeof untilAborted>[0]) => Promise<unknown>;
			key: (args: { terminal: RexTerminal; hash: string }, ctx: Parameters<typeof untilAborted>[0]) => Promise<unknown>;
			line: (args: { terminal: RexTerminal; line: string }, ctx: Parameters<typeof untilAborted>[0]) => Promise<unknown>;
			registerSubagent: (args: { terminal: RexTerminal; name: string }, ctx: Parameters<typeof untilAborted>[0]) => Promise<unknown>;
		},
		runtime: { readonly value: ServerRuntime },
		ctx: Parameters<typeof untilAborted>[0],
	): Promise<RexTerminal> {
		const url = bridgeUrl(runtime.value.listening());
		const shell = command === "";
		const line = async (opened: string) => {
			const terminal = opened as RexTerminal;
			await watch.launched({ session, terminal, shell, name }, ctx);
			if (url === undefined || shell) return command;
			try {
				const token = newToken();
				await writeKey(terminal, url, token);
				await watch.key({ terminal, hash: hashToken(token) }, ctx);
				const shim = { command: process.execPath, args: [SHIM, terminal] };
				const typed = await connected(command, shim, {
					config: (agent, config) => writeConfig(terminal, agent, config),
					hooks: (agent, events, form) => writeHooks(terminal, agent, events, { direct: form === "direct", shared: form === "shared" }),
					agyHooks: () => writeAgyHooks(terminal),
				});
				if (subagent) await watch.registerSubagent({ terminal, name }, ctx);
				// Clean base command only (never includes initial task) so resumeLineOf never replays tasks on Rex restart.
				await watch.line({ terminal, line: typed }, ctx);
				return typed;
			} catch (error) {
				reportError("agent launcher: an agent is not connected to the bridge", error);
				await dropFiles(terminal).catch(() => undefined);
				await screens.drop(terminal).catch(() => undefined);
				return command;
			}
		};
		return (await link.open(name, folder, line, (error) =>
			reportError("agent launcher: an agent's command was not typed", error),
		)) as RexTerminal;
	}

	/** Waits until `agy` leaves the initial shell prompt, then sends `task` via Rex paste (safe for 8000-char/quoted text). */
	async function sendTaskWhenReady(terminal: RexTerminal, task: string): Promise<void> {
		const deadline = Date.now() + AGY_READY_MS;
		while (Date.now() < deadline) {
			await new Promise((resolve) => setTimeout(resolve, AGY_POLL_MS));
			const row = await link.find(terminal).catch(() => undefined);
			if (row === undefined) return;
			const screen = await link.screen(row).catch(() => undefined);
			if (screen === undefined) continue;
			const found = detect(screen.title, screen.lines);
			if (found !== "shell" && found !== "blank") break;
		}
		await link.send(terminal, subagentTask(task));
	}

	host.serve(
		RunningAgents,
		(_params, _principal, _admitted, self) => {
			const watch = self.get(AgentWatch, {});
			return {
				agents: watch.agents,
				launched: (args, ctx) => watch.launched(args, ctx),
				seen: (args, ctx) => watch.seen(args, ctx),
				move: (args, ctx) => watch.move(args, ctx),
			};
		},
		{ admit: admitOwner },
	);
	host.serve(
		RexTerminals,
		(_params, _principal, _admitted, self) => {
			const signIns = self.get(SignIns, {});
			const watch = self.get(AgentWatch, {});
			const runtime = self.registry(ServerRuntime);
			const rows = self.writable<RexRow[]>([]);
			const problem = self.writable("");
			const read = async () => {
				try {
					const now = (await link.list()) as RexRow[];
					if (JSON.stringify(now) !== JSON.stringify(rows.value)) rows.set(now);
					if (problem.value !== "") problem.set("");
					// Gently pre-warm passive read-only streams for active agent terminals so first switch is instant.
					const agentRows = now.filter((row) => row.place === AGENTS_SESSION);
					if (agentRows.length > 0) hub.warm(agentRows);
				} catch (error) {
					const said = String((error as Error)?.message ?? error);
					if (problem.value !== said) problem.set(said);
				}
			};
			self.onLive(async (ctx) => {
				await read();
				const timer = setInterval(() => void read(), LIST_MS);
				try {
					await untilAborted(ctx);
				} finally {
					clearInterval(timer);
				}
			});
			return {
				terminals: self.derive([rows], ([now]) => now),
				problem: self.derive([problem], ([now]) => now),
				open: async ({ session, name, folder, command }, ctx) => {
					const terminal = await openTerminal({ session, name, folder, command, subagent: false }, watch, runtime, ctx);
					await read();
					return { terminal };
				},
				attach: async ({ terminal }, ctx) => {
					// The calling sign-in: one object serves every sign-in of the person.
					const signedIn = ctx.principal;
					if (signedIn?.kind !== "person" || signedIn.signIn === undefined)
						throw new Error("agent launcher: attaching needs a person's sign-in");
					return signIns.urlToken({ signIn: signedIn.signIn, path: attachPath(terminal) }, ctx);
				},
				mux: async (_args, ctx) => {
					const signedIn = ctx.principal;
					if (signedIn?.kind !== "person" || signedIn.signIn === undefined)
						throw new Error("agent launcher: attaching needs a person's sign-in");
					return signIns.urlToken({ signIn: signedIn.signIn, path: MUX_PATH, lasts: "hour" }, ctx);
				},
				close: async ({ terminal }) => {
					await link.close(terminal);
					return null;
				},
			};
		},
		{ admit: admitOwner },
	);
	host.serve(
		SessionAgents,
		(_params, _principal, { session }, self) => {
			const watch = self.get(AgentWatch, {});
			const runtime = self.registry(ServerRuntime);
			const ofSession = async (ctx: Parameters<typeof watch.of>[1]) => (await watch.of({ session }, ctx)).agents;
			return {
				list: async (_args, ctx) => ({
					agents: (await ofSession(ctx)).map(({ name, state, shell }) => ({ name, state, shell })),
				}),
				start: async ({ name: requestedName, folder, model, thinking, task }, ctx) => {
					const targetFolder = folder?.trim() ?? "";
					if (targetFolder === "") {
						return { started: false, name: "", terminal: "", why: "No folder was provided and this session has no working folder." };
					}
					const info = await stat(targetFolder).catch(() => undefined);
					if (info?.isDirectory() !== true) {
						return { started: false, name: "", terminal: "", why: `Folder does not exist: ${targetFolder}` };
					}
					const taken = (await ofSession(ctx)).map((each) => each.name);
					const baseName = requestedName?.trim() || "Antigravity";
					const name = freeName(baseName, taken);
					let command: string;
					try {
						command = buildAgyRexCommand({ model, thinking });
					} catch (error) {
						return { started: false, name: "", terminal: "", why: String((error as Error).message) };
					}
					try {
						const terminal = await openTerminal({ session, name, folder: targetFolder, command, subagent: true }, watch, runtime, ctx);
						void sendTaskWhenReady(terminal, task).catch((error: unknown) =>
							reportError("agent launcher: subagent initial task could not be sent", error),
						);
						return { started: true, name, terminal, why: "" };
					} catch (error) {
						return { started: false, name: "", terminal: "", why: String((error as Error)?.message ?? error) };
					}
				},
				send: async ({ to, text }, ctx) => {
					const agent = (await ofSession(ctx)).find((each) => each.name === to);
					if (agent === undefined) return { sent: false, why: `No agent named ${to} runs in this session.` };
					// A shell would run the message as a command: a plain one, or one an agent left (or never came up in).
					if (agent.shell) return { sent: false, why: `${to} is a plain shell, not an agent.` };
					const gate = await watch.beginSubagentFollowUp({ terminal: agent.terminal }, ctx);
					if (!gate.ok) return { sent: false, why: gate.why };
					const row = await link.find(agent.terminal);
					const screen = row === undefined ? undefined : await link.screen(row);
					const found = screen === undefined ? undefined : detect(screen.title, screen.lines);
					if (found === undefined || found === "shell" || found === "blank")
						return { sent: false, why: `${to} is not running: its terminal is at the shell's prompt.` };
					await link.send(agent.terminal, gate.subagent ? subagentTask(text) : fromMain(text));
					return { sent: true, why: "" };
				},
				stop: async ({ name }, ctx) => {
					const agent = (await ofSession(ctx)).find((each) => each.name === name);
					if (agent === undefined) return { stopped: false, why: `No agent named ${name} runs in this session.` };
					await watch.stopSubagent({ terminal: agent.terminal }, ctx);
					await link.close(agent.terminal);
					return { stopped: true, why: "" };
				},
			};
		},
		// Held as the session's worker: its session, never one a caller names.
		{ admit: (_params, principal) => constant(principal.kind === "worker" ? allow({ session: principal.session }) : NOT_WORKER) },
	);
	host.serve(
		Installed,
		() => ({
			find: async () => {
				const endings = endingsOf(process.platform, process.env.PATHEXT);
				const programs = await installed(
					AGENTS.map((agent) => agent.program),
					process.env.PATH ?? "",
					endings,
				);
				return { agents: AGENTS.filter((agent) => programs.includes(agent.program)).map((agent) => agent.id) };
			},
		}),
		{ admit: (_params, principal) => constant(principal.kind === "person" ? PERSON : NOT_PERSON) },
	);
});
