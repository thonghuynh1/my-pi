// The server's part: the agents installed on its computer, told to people signed in; those running, told to owners; and
// Rex's terminals, where the agents run, with the socket a page shows one through.

import { allow, constant, defineFacet, deny, reportError, untilAborted } from "@earendil-works/pi-roam/v1";
import { admitOwner, hashToken, newToken, ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { AGENTS } from "./agents.ts";
import { attachPath, serveAttach } from "./attach.ts";
import { bridgeUrl, connected, serveBridge } from "./bridge.ts";
import { dropFiles, SHIM, writeAgyHooks, writeConfig, writeHooks, writeKey } from "./bridge-files.ts";
import { screens } from "./screens.ts";
import { Installed, type RexRow, type RexTerminal, RexTerminals, RunningAgents, SessionAgents } from "./contract.ts";
import { fromMain } from "./talk.ts";
import { serveFont } from "./font.ts";
import { endingsOf, installed } from "./installed.ts";
import { detect } from "./detect.ts";
import { RexLink } from "./rex-link.ts";
import { serveStore } from "./store.ts";
import { AgentWatch, serveWatch } from "./watch.ts";

const NOT_PERSON = deny("agent launcher: people only");
const NOT_WORKER = deny("agent launcher: a session's agents only");
const PERSON = allow({});
/** How often the list of Rex's terminals is read while a page follows it. */
const LIST_MS = 2000;

export default defineFacet((host) => {
	const link = new RexLink();
	serveStore(host);
	serveWatch(host, link);
	serveAttach(host, link);
	serveFont(host);
	serveBridge(host);
	host.serve(
		RunningAgents,
		(_params, _principal, _admitted, self) => {
			const watch = self.get(AgentWatch, {});
			return {
				agents: watch.agents,
				launched: (args, ctx) => watch.launched(args, ctx),
				seen: (args, ctx) => watch.seen(args, ctx),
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
					const url = bridgeUrl(runtime.value.listening());
					const shell = command === "";
					// Made once Rex made the terminal, before anything is typed: the terminal followed under its session and
					// name, and an agent's key, so its first call to the bridge finds them.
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
							// Kept to bring it back in its conversation after Rex restarts (resume.ts).
							await watch.line({ terminal, line: typed }, ctx);
							return typed;
						} catch (error) {
							// The agent starts all the same, only not connected to Pi.
							reportError("agent launcher: an agent is not connected to the bridge", error);
							await dropFiles(terminal).catch(() => undefined);
							await screens.drop(terminal).catch(() => undefined);
							return command;
						}
					};
					const terminal = await link.open(name, folder, line, (error) =>
						reportError("agent launcher: an agent's command was not typed", error),
					);
					// Told at once: a tab that waited for the next read could take its terminal for gone.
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
			const ofSession = async (ctx: Parameters<typeof watch.of>[1]) => (await watch.of({ session }, ctx)).agents;
			return {
				list: async (_args, ctx) => ({
					agents: (await ofSession(ctx)).map(({ name, state, shell }) => ({ name, state, shell })),
				}),
				send: async ({ to, text }, ctx) => {
					const agent = (await ofSession(ctx)).find((each) => each.name === to);
					if (agent === undefined) return { sent: false, why: `No agent named ${to} runs in this session.` };
					// A shell would run the message as a command: a plain one, or one an agent left (or never came up in).
					if (agent.shell) return { sent: false, why: `${to} is a plain shell, not an agent.` };
					const row = await link.find(agent.terminal);
					const screen = row === undefined ? undefined : await link.screen(row);
					if (screen === undefined || detect(screen.title, screen.lines) === "shell")
						return { sent: false, why: `${to} is not running: its terminal is at the shell's prompt.` };
					await link.send(agent.terminal, fromMain(text));
					return { sent: true, why: "" };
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
