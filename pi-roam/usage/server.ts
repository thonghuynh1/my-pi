// The server's part: the usage for the Pi's owners, read while a page shows it.

import { type Context, defineFacet, invalid, reportError, untilAborted } from "@earendil-works/pi-roam/v1";
import { admitOwner, ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { UsageBoard } from "./board.ts";
import { type Account, Usage } from "./contract.ts";
import { openAgyWindow } from "./core/agy-sign-in.ts";
import { createCodexResetAccess } from "./core/codex-reset.ts";
import { piLogins } from "./logins.ts";

/** How often it looks for an account whose reading is due: each is read every five minutes (`core/shared-cache.ts`). */
const LOOK_MS = 60_000;

const signalOf = (ctx: Context): AbortSignal => ctx.abortSignal ?? new AbortController().signal;

export default defineFacet((host) => {
	host.serve(
		Usage,
		(_params, _principal, _admitted, self) => {
			const runtime = self.registry(ServerRuntime);
			const accounts = self.writable<readonly Account[]>([]);
			const reading = self.writable(false);
			let board: UsageBoard | undefined;
			self.onLive(async (ctx) => {
				const own = new UsageBoard({
					logins: () => piLogins(runtime, ctx),
					changed: () => {
						const next = own.accounts();
						if (JSON.stringify(next) !== JSON.stringify(accounts.value)) accounts.set(next);
						if (reading.value !== own.reading) reading.set(own.reading);
					},
				});
				board = own;
				const look = () =>
					void own.refresh().catch((error: unknown) => {
						if (ctx.abortSignal?.aborted !== true) reportError("usage: the accounts could not be read", error);
					});
				look();
				const timer = setInterval(look, LOOK_MS);
				try {
					await untilAborted(ctx);
				} finally {
					clearInterval(timer);
					own.close();
					if (board === own) board = undefined;
				}
			});
			/** The reset credits of Pi's Codex login `id`. */
			const resetsOf = (id: string) => {
				const login = board?.login(id);
				if (login?.provider !== "openai-codex") throw invalid("args", "usage: that is no Codex login of Pi's");
				return createCodexResetAccess(() => login.token());
			};
			const shown = ({ freshness }: Account) => freshness !== "failed";
			return {
				accounts: self.derive([accounts], ([all]) => all.filter(shown)),
				silent: self.derive([accounts], ([all]) => all.filter((each) => !shown(each))),
				reading: self.derive([reading], ([now]) => now),
				refresh: async () => {
					await board?.refresh(true);
					return null;
				},
				credits: async ({ login }, ctx) => {
					const { accountId, credits } = await resetsOf(login).inventory(signalOf(ctx));
					return {
						owner: accountId,
						credits: credits.map(({ id, title, resetType, status, expiresAt }) => ({
							id,
							title,
							resetType,
							status,
							...(expiresAt === undefined ? {} : { expiresAt }),
						})),
					};
				},
				reset: async ({ login, owner, credit, request }) => {
					// Not the page's to cut off: once sent, it is spent whether or not anyone waits for the answer.
					const { kind } = await resetsOf(login).consume(
						{
							account: { target: { id: "codex", name: "Codex" }, accountId: owner },
							credit: { id: credit, title: "", resetType: "", status: "" },
							requestId: request,
						},
						new AbortController().signal,
					);
					if (kind !== "not-sent") await board?.readAnew(login).catch(() => undefined);
					return { end: kind === "accepted" ? "accepted" : kind === "not-sent" ? "unsent" : "unsure" } as const;
				},
				signInAgy: async () => {
					try {
						openAgyWindow();
					} catch (error) {
						throw invalid("args", error instanceof Error ? error.message : String(error));
					}
					return null;
				},
			};
		},
		{ admit: admitOwner },
	);
});
