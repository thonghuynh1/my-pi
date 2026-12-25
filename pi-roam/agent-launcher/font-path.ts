// Where the server serves the icons' font, for the page's terminals to load.

import { agentLauncherPlugin } from "./plugin.ts";

export const SYMBOLS_FONT_PATH = agentLauncherPlugin.route("font/symbols.woff2");

/** The family the page's terminals name it by. */
export const SYMBOLS_FAMILY = "Rex Symbols Nerd Font Mono";
