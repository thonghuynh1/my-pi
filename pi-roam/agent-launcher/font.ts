// The icons' font for the page's terminals (`/x/tp.agent-launcher/font/symbols.woff2`): Symbols Nerd Font Mono, shipped
// in the plugin, so programs' icons draw without a font installed on the computer showing the page.

import { contribute, type FacetHost, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { Http } from "@earendil-works/pi-roam/v1/server";
import { SYMBOLS_FONT_PATH } from "./font-path.ts";
import { SYMBOLS_WOFF2 } from "./fonts/symbols-font.ts";
import { agentLauncherPlugin } from "./plugin.ts";

/** Serves the font on `host`. */
export function serveFont(host: FacetHost<PiRoamPrincipal>): void {
	const font = Buffer.from(SYMBOLS_WOFF2, "base64");
	contribute(host, agentLauncherPlugin.id("font"), (self) => {
		self.contribute(Http, {
			routes: {
				// Public: the page's CSS loads it with no sign-in (Pi's sign-in rides on its scripts' requests, not on a
				// cookie), and it is a published font, nothing of the Pi's.
				[`GET ${SYMBOLS_FONT_PATH}`]: {
					public: true,
					handler: async () => ({
						kind: "bytes",
						mime: "font/woff2",
						size: font.length,
						read: async (offset, length) => font.subarray(offset, offset + length),
						headers: { "cache-control": "public, max-age=604800" },
					}),
				},
			},
		});
	});
}
