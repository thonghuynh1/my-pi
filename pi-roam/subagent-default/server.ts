// The server's part: the setting for the Pi's owners, read from and written to the file the pi CLI has it in.

import { defineFacet, untilAborted } from "@earendil-works/pi-roam/v1";
import { admitOwner } from "@earendil-works/pi-roam/v1/server";
import { type Named, SubagentDefault } from "./contract.ts";
import { readSubagentDefault, subagentModelsFile, writeSubagentDefault } from "./core/model-ref.ts";

/** How often the file is read while a page shows it. */
const READ_MS = 2000;

export default defineFacet((host) => {
	host.serve(
		SubagentDefault,
		(_params, _principal, _admitted, self) => {
			const file = subagentModelsFile();
			const now = (): Named => readSubagentDefault(file) ?? null;
			const named = self.writable<Named>(now());
			const read = () => {
				const next = now();
				if (JSON.stringify(next) !== JSON.stringify(named.value)) named.set(next);
			};
			self.onLive(async (ctx) => {
				read();
				const timer = setInterval(read, READ_MS);
				try {
					await untilAborted(ctx);
				} finally {
					clearInterval(timer);
				}
			});
			return {
				named: self.derive([named], ([value]) => value),
				set: async ({ named: next }) => {
					writeSubagentDefault(file, next ?? undefined);
					read();
					return null;
				},
			};
		},
		{ admit: admitOwner },
	);
});
