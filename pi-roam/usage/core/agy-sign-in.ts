// Antigravity's sign-in is its own command line's: pi opens it in a window of this computer and never sees the login.

import { spawn } from "node:child_process";
import { resolveLaunch } from "./readers.ts";

/** What to do in the window, for `email` or another account. */
export const agySteps = (email?: string): string =>
  `In agy, type /logout, then /login, and sign in as ${email ?? "the other Google account"}.`;

/** Opens agy in a window of its own; throws where it can't. */
export function openAgyWindow(): void {
  if (process.platform !== "win32") throw new Error("Run agy in a terminal");
  const { file } = resolveLaunch({ command: "agy", args: [] });
  spawn(process.env.ComSpec ?? "cmd.exe", ["/d", "/c", "start", "agy sign-in", file], { detached: true, stdio: "ignore" }).unref();
}
