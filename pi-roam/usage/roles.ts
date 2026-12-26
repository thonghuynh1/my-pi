// Which account new sessions and subagents use, and moving one of them to another account.

import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import type { ProviderRows } from "@earendil-works/pi-roam/v1/providers";

/**
 * The model a role has once moved to login `login`: its own where that login offers it, else the other role's, else the
 * first it offers; undefined where it offers none. The thinking level stays.
 */
export function movedTo(
	login: string,
	rows: readonly ProviderRows[],
	own: ModelChoice | null,
	other: ModelChoice | null,
): ModelChoice | undefined {
	const row = rows.find(({ provider }) => provider === login);
	const model = [own?.model, other?.model]
		.map((id) => row?.models.find((each) => each.model === id))
		.find((found) => found !== undefined);
	const chosen = model ?? row?.models[0];
	if (row === undefined || chosen === undefined) return undefined;
	return { provider: row.provider, model: chosen.model, thinking: own?.thinking ?? other?.thinking ?? "medium" };
}

/** A model by its name among `rows`, else its id. */
export const modelName = (rows: readonly ProviderRows[], choice: ModelChoice): string =>
	rows.find(({ provider }) => provider === choice.provider)?.models.find(({ model }) => model === choice.model)
		?.name ?? choice.model;

/**
 * Which login the subagents' setting means: the one it names, else, as a spawn takes it, the last by id of its
 * provider's (`../subagent-default/choose.ts`; all are Global's, so none is nearer).
 */
export function loginOf(
	named: { readonly provider: string; readonly login?: string | undefined },
	accounts: readonly { readonly login?: string | undefined; readonly mark: string }[],
): string | undefined {
	const logins = accounts
		.filter(({ mark }) => mark === `pi.providers.${named.provider}`)
		.map(({ login }) => login)
		.filter((login) => login !== undefined);
	return logins.find((login) => login === named.login) ?? logins.toSorted().at(-1);
}
