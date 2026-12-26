// Pi's own logins at Global whose usage can be read: subscriptions of OpenAI Codex and Anthropic, and Radius's account.

import {
	type Context,
	type Ctx,
	idOf,
	NO_KIND,
	PI_WORKSPACE,
	type PiRoamPrincipal,
	ThingsList,
	type Watchable,
	Workspace,
} from "@earendil-works/pi-roam/v1";
import { builtInKindOf, ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import { RadiusModels } from "@earendil-works/pi-roam/v1/radius";
import type { ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import type { PiLogin } from "./readers-for.ts";

/** What `member` is now. */
async function now<T>(member: Watchable<T>, ctx: Context): Promise<T> {
	const watched = await member.watch(ctx);
	try {
		return watched.value;
	} finally {
		await watched.stop();
	}
}

const SHORT = { "openai-codex": "Codex", anthropic: "Claude", radius: "Radius" } as const;
type Read = keyof typeof SHORT;

/** Pi's logins, read as the server; `ctx` bounds the reads. */
export async function piLogins(runtime: { readonly value: ServerRuntime }, ctx: Context): Promise<PiLogin[]> {
	const asServer = <T>(use: (root: Ctx<PiRoamPrincipal>) => Promise<T>) => runtime.value.host.root(use, ctx);
	const found = await asServer(async (root) => {
		const { workspace } = await now((await root.get(Workspace, { workspace: PI_WORKSPACE })).info, root);
		const things = await root.get(ThingsList, { workspace, kind: NO_KIND, from: "here" });
		const { rows } = await now(things.list, root);
		const logins = await Promise.all(
			rows.map(async (row) => {
				const thing = idOf(ModelProvider, row);
				if (thing === undefined) return undefined;
				const provider: Read | undefined =
					row.kind === RadiusModels.name
						? "radius"
						: (["openai-codex", "anthropic"] as const).find((type) => row.kind === `pi.providers.${type}`);
				if (provider === undefined) return undefined;
				if (provider !== "radius") {
					const ref = await root.get(builtInKindOf(provider)!.contract, { workspace, thing });
					// A key pays by use: it has no allowance to show.
					if ((await now(ref.info, root)).method !== "oauth") return undefined;
				}
				return { thing, provider, kind: row.kind, name: row.name, workspace };
			}),
		);
		return logins.filter((login) => login !== undefined);
	});
	return found.map(({ thing, provider, kind, name, workspace }) => ({
		id: thing,
		provider,
		kind,
		// Its own name only where another login of its provider needs telling apart.
		name: found.filter((each) => each.provider === provider).length > 1 ? name : SHORT[provider],
		token: () =>
			asServer(async (root) => {
				const contract = provider === "radius" ? RadiusModels.contract : builtInKindOf(provider)!.contract;
				const ref = await root.get(contract, { workspace, thing: thing as never });
				// Fresh: Pi renews it where it ran out.
				return (await ref.authorize!({}, root)).auth.apiKey;
			}),
	}));
}
