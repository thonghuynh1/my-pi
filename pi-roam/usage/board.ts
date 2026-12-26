// The accounts and their readings, kept while a page shows them: Pi's own logins, and the command lines' of this computer
// for the providers Pi has no login of. The reading, its timing and the cache shared with the pi CLI are core/'s.

import type { Account } from "./contract.ts";
import { type AgyAccounts, agyAccountsSnapshot, withAgyAccountStates } from "./core/agy-accounts.ts";
import type { ProviderId } from "./core/model.ts";
import { ProviderUsageMonitor } from "./core/monitor.ts";
import type { ProviderReader } from "./core/readers.ts";
import { accountView } from "./core/view.ts";
import { type PiLogin, readersFor } from "./readers-for.ts";

/** Asked again by hand sooner than this, an account answers what it did. */
const AGAIN_MS = 60_000;

/** The marks and names of the accounts read through a command line, by the start of their id. */
const SHOWN: readonly (readonly [string, string, string])[] = [
	["codex", "pi.providers.openai-codex", "Codex"],
	["claude-", "pi.providers.anthropic", "Claude"],
	["antigravity", "pi.providers.google", "Antigravity"],
	["copilot", "pi.providers.github-copilot", "Copilot"],
	["cursor", "", "Cursor"],
	["muse", "pi.providers.meta", "Muse"],
];

export type BoardOptions = {
	/** Pi's logins now. */
	readonly logins: () => Promise<readonly PiLogin[]>;
	readonly changed: () => void;
	readonly readers?: (logins: readonly PiLogin[]) => ProviderReader[];
	/** The monitor over the readers; the tests' own keeps off this computer's cache. */
	readonly monitor?: (readers: ProviderReader[]) => ProviderUsageMonitor;
};

export class UsageBoard {
	readonly #options: BoardOptions;
	#logins: readonly PiLogin[] = [];
	#known = "";
	#monitor: ProviderUsageMonitor | undefined;
	#reading = false;
	/** Why each account's last reading failed, in its reader's words: the shared cache keeps only that it did. */
	readonly #why = new Map<ProviderId, string>();

	constructor(options: BoardOptions) {
		this.#options = options;
	}

	get reading(): boolean {
		return this.#reading;
	}

	/** Finds Pi's logins and reads every account that is due; `again`, also those read a while ago. */
	async refresh(again = false): Promise<void> {
		if (this.#reading) return;
		this.#reading = true;
		this.#options.changed();
		try {
			await this.#find();
			const monitor = this.#monitor!;
			await monitor.refresh();
			if (again) {
				const due = monitor
					.snapshot()
					.filter(
						({ lastAttempt = 0, error }) => Date.now() - lastAttempt > AGAIN_MS && !/limit/.test(error ?? ""),
					);
				await Promise.all(due.map(({ id }) => monitor.invalidateAndRefresh(id).catch(() => undefined)));
			}
		} finally {
			this.#reading = false;
			this.#options.changed();
		}
	}

	async #find(): Promise<void> {
		const logins = await this.#options.logins();
		const known = JSON.stringify(logins.map(({ id, name, provider }) => [id, name, provider]));
		this.#logins = logins;
		if (this.#monitor !== undefined && known === this.#known) return;
		this.#known = known;
		this.#monitor?.stop();
		const readers = (this.#options.readers ?? readersFor)(logins).map((reader): ProviderReader => {
			const { id } = reader;
			return {
				...reader,
				read: async (signal) => {
					try {
						const value = await reader.read(signal);
						this.#why.delete(id);
						return value;
					} catch (error) {
						this.#why.set(id, error instanceof Error ? error.message : String(error));
						throw error;
					}
				},
			};
		});
		this.#monitor = this.#options.monitor?.(readers) ?? new ProviderUsageMonitor(readers);
		this.#monitor.subscribe(this.#options.changed);
	}

	/** Every account in order: Pi's logins first. */
	accounts(): Account[] {
		const states = withAgyAccountStates(this.#monitor?.snapshot() ?? [], agyAccountsSnapshot(), Date.now());
		const agy = agyAccountsSnapshot();
		return states.map((state) => {
			const login = this.#logins.find(({ id }) => state.id === `pi-${id}`);
			const problem = state.error === undefined ? undefined : (this.#why.get(state.id) ?? state.error);
			const told = problem === undefined ? state : { ...state, error: problem };
			if (login !== undefined)
				return { ...accountView(told, login.name), mark: login.kind, pi: true, login: login.id };
			const [, mark, name] = SHOWN.find(([start]) => state.id.startsWith(start)) ?? ["", "", state.name];
			// One of several of its provider: its number.
			const several = states.filter(
				({ id }) => id !== state.id && id.replace(/-?\d*$/, "") === state.id.replace(/-?\d*$/, ""),
			);
			const number = /(\d+)$/.exec(state.name)?.[1];
			const shown = several.length > 0 && number !== undefined ? `${name} ${number}` : name;
			const own = agyOf(state.id, agy);
			return { ...accountView(told, shown), mark, pi: false, ...(own === undefined ? {} : { agy: own }) };
		});
	}

	/** Pi's login `id`, as found last. */
	login(id: string): PiLogin | undefined {
		return this.#logins.find((login) => login.id === id);
	}

	/** Reads the account of Pi's login `id` anew at once, whenever it was read: something of it changed. */
	async readAnew(id: string): Promise<void> {
		await this.#monitor?.invalidateAndRefresh(`pi-${id}`);
	}

	close(): void {
		this.#monitor?.stop();
	}
}

/** Whose Antigravity account `id` is (`withAgyAccountStates`: numbered as kept, a lone one not). */
function agyOf(id: string, { accounts, active }: AgyAccounts): Account["agy"] {
	const number = /^antigravity(?:-(\d+))?$/.exec(id);
	const account = number === null ? undefined : accounts[Number(number[1] ?? 1) - 1];
	return account === undefined ? undefined : { email: account.email, active: account.email === active };
}
