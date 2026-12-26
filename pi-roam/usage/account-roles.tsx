// Under an account of Pi's: whether new sessions and subagents use it, each a press to move it here.

import { idOf, PI_WORKSPACE, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import type { ProviderRows } from "@earendil-works/pi-roam/v1/providers";
import { SessionDefaultsKind } from "@earendil-works/pi-roam/v1/sessions";
import {
	CheckIcon,
	useAction,
	useHeld,
	useMessages,
	useThing,
	useThings,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { useSessionModels } from "@earendil-works/pi-roam/v1/web/providers";
import type { ReactNode } from "react";
import { type Account, SubagentDefault } from "./contract.ts";
import { messages } from "./messages.ts";
import { loginOf, modelName, movedTo } from "./roles.ts";
import styles from "./usage.module.css";

const INFO = ["info"] as const;
const DEFAULTS = ["defaults"] as const;
const NAMED = ["named"] as const;
const PARAMS = {};

/** A role: the model it runs on now, and moving it; undefined where the reader may not or it isn't there. */
type Role = { readonly now: ModelChoice | null; readonly move: ((to: ModelChoice) => void) | undefined };
export type Roles = {
	readonly rows: readonly ProviderRows[];
	readonly sessions: Role | undefined;
	readonly subagents: Role | undefined;
	readonly error: string | undefined;
};

/** Global's id; undefined while it is read. */
export function useGlobal(): WorkspaceId | undefined {
	const pi = useWorkspace(PI_WORKSPACE, INFO);
	return pi.kind === "ready" ? pi.held.data.info.workspace : undefined;
}

/** The two roles, held once for every card. */
export function useRoles(pi: WorkspaceId, accounts: readonly Account[]): Roles {
	const offered = useSessionModels(pi, "new");
	const listed = useThings(pi, { kind: SessionDefaultsKind, from: "here" });
	const row = listed.kind === "ready" ? listed.rows[0] : undefined;
	const thing = useThing(
		SessionDefaultsKind,
		pi,
		row === undefined ? undefined : idOf(SessionDefaultsKind, row),
		DEFAULTS,
	);
	const defaults = thing.kind === "ready" ? thing.held : undefined;
	const saving = useAction(defaults);
	const hold = useHeld(SubagentDefault, PARAMS, NAMED);
	const subagent = hold.kind === "ready" ? hold.held : undefined;
	const setting = useAction(subagent);
	const edit = defaults?.can.edit;
	const named = subagent?.data.named;
	const login = named == null ? undefined : loginOf(named, accounts);
	return {
		rows: offered.kind === "ready" ? offered.rows : [],
		sessions:
			defaults === undefined
				? undefined
				: {
						now: defaults.data.defaults.model,
						move: edit && ((model) => void saving.overlap((ctx) => edit.setFields({ model }, ctx))),
					},
		subagents:
			subagent === undefined
				? undefined
				: {
						now:
							named == null || login === undefined
								? null
								: // Casts: a login's id is its provider's thing's; the file's own words for the rest.
									({
										provider: login,
										model: named.model,
										thinking: named.thinking ?? "medium",
									} as ModelChoice),
						move: ({ provider, model, thinking }) => {
							const mark = accounts.find((account) => account.login === provider)?.mark;
							if (mark === undefined) return;
							const next = { provider: mark.replace("pi.providers.", ""), login: provider, model, thinking };
							void setting.overlap((ctx) => subagent.plain.set({ named: next }, ctx));
						},
					},
		error: saving.error ?? setting.error,
	};
}

export function AccountRoles({ account, roles }: { readonly account: Account; readonly roles: Roles }): ReactNode {
	const { t } = useMessages(messages);
	const { login } = account;
	// Radius's models are no provider the subagents' setting can name (`../subagent-default/choose.ts`).
	const nameable = account.mark.startsWith("pi.providers.");
	if (login === undefined || !roles.rows.some(({ provider, models }) => provider === login && models.length > 0))
		return null;
	const { sessions, subagents } = roles;
	return (
		<div className={styles.roles}>
			<span>{t("usedFor")}</span>
			{sessions === undefined ? null : (
				<RoleButton
					label={t("newSessions")}
					login={login}
					other={subagents?.now ?? null}
					role={sessions}
					rows={roles.rows}
				/>
			)}
			{subagents === undefined || !nameable ? null : (
				<RoleButton
					label={t("subagents")}
					login={login}
					other={sessions?.now ?? null}
					role={subagents}
					rows={roles.rows}
				/>
			)}
		</div>
	);
}

function RoleButton({
	label,
	login,
	role,
	other,
	rows,
}: {
	readonly label: string;
	readonly login: string;
	readonly role: Role;
	readonly other: ModelChoice | null;
	readonly rows: readonly ProviderRows[];
}) {
	const { t } = useMessages(messages);
	const here = role.now?.provider === login;
	const to = here ? role.now : movedTo(login, rows, role.now, other);
	if (to == null) return null;
	const model = modelName(rows, to);
	const { move } = role;
	return (
		<button
			aria-pressed={here}
			className={styles.role}
			data-usage-role={label}
			disabled={!here && move === undefined}
			onClick={() => {
				if (!here) move?.(to);
			}}
			title={t(here ? "usesNow" : "useFor", label, model)}
			type="button"
		>
			{here ? <CheckIcon /> : null}
			{label}
			{here ? <small>{model}</small> : null}
		</button>
	);
}
