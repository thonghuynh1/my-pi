// Which accounts are read, and how: Pi's logins straight from their providers, the others through the command lines of
// this computer, as the pi CLI does.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "./core/agent-dir.ts";
import { recordAgyRead } from "./core/agy-accounts.ts";
import { claudeProfiles, isProfileReady } from "./core/claude-profiles.ts";
import { defaultCodexPaths, loadCodexSlots } from "./core/codex-slots.ts";
import { type Login, loginReader } from "./core/login-readers.ts";
import { type ProviderReader, providerReaders } from "./core/readers.ts";

/** A login of Pi's, with the kind whose mark it shows. */
export type PiLogin = Login & { readonly kind: string };

/** Cursor's key as the pi CLI keeps it, where it is kept as it is. */
function cursorKey(): string | undefined {
	try {
		const auth = JSON.parse(readFileSync(join(getAgentDir(), "auth.json"), "utf8")) as {
			cursor?: { type?: string; key?: string };
		};
		const key = auth.cursor?.type === "api_key" ? auth.cursor.key : undefined;
		return key === undefined || /^[$!]/.test(key) ? undefined : key;
	} catch {
		return undefined;
	}
}

/** The readers for `logins`, and the command lines' for the providers none of them is of. */
export function readersFor(logins: readonly PiLogin[]): ProviderReader[] {
	const has = (provider: Login["provider"]) => logins.some((login) => login.provider === provider);
	return [
		...logins.map((login) => loginReader(login)),
		...providerReaders(
			undefined,
			undefined,
			undefined,
			has("anthropic") ? [] : claudeProfiles().filter((profile) => isProfileReady(profile.configDir)),
			{
				codexSlots: has("openai-codex") ? [] : loadCodexSlots(defaultCodexPaths().configFile),
				agyUsage: (email, value) => recordAgyRead(email, value),
				cursorApiKey: async () => cursorKey(),
			},
		),
	];
}
