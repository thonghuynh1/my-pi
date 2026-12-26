// The row in Settings, This Pi: the default subagent model, picked from the models new sessions here are offered.

import { PI_WORKSPACE, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import {
	ErrorLine,
	RowNote,
	SmartToyIcon,
	useAction,
	useHeld,
	useMessages,
	useThings,
	useWorkspace,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { ModelPicker, useSessionModels } from "@earendil-works/pi-roam/v1/web/providers";
import { useMemo } from "react";
import { nameOf, type Provider, providerOf, thinkingOf } from "./choose.ts";
import { type Named, SubagentDefault } from "./contract.ts";
import { messages } from "./messages.ts";

const INFO = ["info"] as const;
const READ = ["named"] as const;
const PARAMS = {};

export function SettingRow() {
	const pi = useWorkspace(PI_WORKSPACE, INFO);
	return pi.kind === "ready" ? <Row pi={pi.held.data.info.workspace} /> : null;
}

function Row({ pi }: { readonly pi: WorkspaceId }) {
	const { t } = useMessages(messages);
	const hold = useHeld(SubagentDefault, PARAMS, READ);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const action = useAction(held);
	const offered = useSessionModels(pi, "new");
	const things = useThings(pi, { kind: ModelProvider });
	const rows = things.kind === "ready" ? things.rows : undefined;
	const providers = useMemo(
		() =>
			rows
				?.map(({ thing, kind, name }): Provider => ({ thing, kind, name }))
				// As a session holds them, so what shows is what a spawn takes: by id, none here nearer than another.
				.toSorted((a, b) => (a.thing < b.thing ? -1 : 1)),
		[rows],
	);
	const models = useMemo(
		() =>
			offered.kind !== "ready" || providers === undefined
				? undefined
				: // One the setting can't name would be saved as another.
					offered.rows.filter(({ provider }) => nameOf(provider, providers) !== undefined),
		[offered, providers],
	);
	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
	if (held === undefined || providers === undefined) return null;
	const { named } = held.data;
	const value = named === null ? null : shown(named, providers);
	const offers = models?.some(
		(row) => row.provider === value?.provider && row.models.some(({ model }) => model === value.model),
	);
	const gone = value === null || models === undefined || offers === true ? undefined : t("gone", value.model);
	const save = (next: Named) => void action.overlap((ctx) => held.plain.set({ named: next }, ctx));
	return (
		<>
			<ValueRow
				control={
					<ModelPicker
						models={models}
						onChange={({ provider, model, thinking }) => {
							const name = nameOf(provider, providers);
							if (name !== undefined) save({ ...name, model, thinking });
						}}
						onNone={() => save(null)}
						value={value}
						variant="ghost"
					/>
				}
				Icon={SmartToyIcon}
				data={{ "data-subagent-default": "" }}
				label={t("label")}
			/>
			<RowNote>{t(value === null ? "noteNone" : "note")}</RowNote>
			<ErrorLine text={action.error ?? gone} />
		</>
	);
}

/** The setting as the picker shows it; a provider no longer here by its name, which the picker says is not offered. */
function shown(named: NonNullable<Named>, providers: readonly Provider[]): ModelChoice {
	const provider = providerOf(named.provider, providers, named.login)?.thing ?? named.provider;
	// Casts: a thing's id, or a name standing for none; a model as the file names it.
	return {
		provider: provider as ModelChoice["provider"],
		model: named.model as ModelChoice["model"],
		thinking: thinkingOf(named.thinking),
	};
}
