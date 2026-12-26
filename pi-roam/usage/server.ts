// The server's part: the usage for the Pi's owners, read while a page shows it.

import { defineFacet, reportError, untilAborted } from "@earendil-works/pi-roam/v1";
import { admitOwner, ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { UsageBoard } from "./board.ts";
import { type Account, Usage } from "./contract.ts";
import { piLogins } from "./logins.ts";

/** How often it looks for an account whose reading is due: each is read every five minutes (`core/shared-cache.ts`). */
const LOOK_MS = 60_000;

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
			const shown = ({ freshness }: Account) => freshness !== "failed";
			return {
				accounts: self.derive([accounts], ([all]) => all.filter(shown)),
				silent: self.derive([accounts], ([all]) => all.filter((each) => !shown(each))),
				reading: self.derive([reading], ([now]) => now),
				refresh: async () => {
					await board?.refresh(true);
					return null;
				},
			};
		},
		{ admit: admitOwner },
	);
});
