// The make forms (a workspace, with its pull requests or without; pull requests alone) and the owner's setting.

import { Button } from "@earendil-works/elanor-react";
import {
	CheckRow,
	ErrorLine,
	InputRow,
	type MakeProps,
	RowList,
	type ThingSettingsProps,
	useAction,
	useMakeState,
	useMessages,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { type ReactNode, useState } from "react";
import type { PullRequests, PullRequestsInput, WorkspaceInput } from "./contract.ts";
import { messages } from "./messages.ts";

const NAME = /^[A-Za-z0-9-]{0,39}$/;

export function WorkspaceMake({ onState }: MakeProps<WorkspaceInput>) {
	const { t } = useMessages(messages);
	const [shows, setShows] = useState(false);
	const [owner, setOwner] = useState("");
	useMakeState(
		onState,
		() =>
			!shows
				? { kind: "ready", input: {} }
				: NAME.test(owner.trim())
					? { kind: "ready", input: { pullRequests: { owner: owner.trim() } } }
					: { kind: "missing", line: t("badOwner") },
		[shows, owner, t],
	);
	return (
		<RowList>
			<CheckRow checked={shows} description={t("showPullsHint")} label={t("showPulls")} onChange={setShows} />
			{shows ? <OwnerRow onChange={setOwner} value={owner} /> : null}
		</RowList>
	);
}

/** Whose pull requests: a GitHub organisation or user. */
function OwnerRow(props: {
	readonly value: string;
	readonly onChange: (value: string) => void;
	readonly onSubmit?: () => void;
	readonly end?: ReactNode;
}) {
	const { t } = useMessages(messages);
	return <InputRow {...props} label={t("owner")} placeholder={t("ownerHint")} />;
}

export function PullRequestsMake({ onState }: MakeProps<PullRequestsInput>) {
	const { t } = useMessages(messages);
	const [owner, setOwner] = useState("");
	useMakeState(
		onState,
		() =>
			NAME.test(owner.trim())
				? { kind: "ready", input: { owner: owner.trim() } }
				: { kind: "missing", line: t("badOwner") },
		[owner, t],
	);
	return (
		<RowList>
			<OwnerRow onChange={setOwner} value={owner} />
		</RowList>
	);
}

export const SETTINGS_READ = ["owner"] as const;

/** The owner: written with Save or Enter; what was typed stays until the server took it. */
export function PullRequestsSettings({
	held,
	readOnly,
}: ThingSettingsProps<typeof PullRequests, typeof SETTINGS_READ>) {
	const { t } = useMessages(messages);
	const { owner } = held.data;
	const edit = readOnly ? undefined : held.can.edit;
	const action = useAction(held);
	const [draft, setDraft] = useState<string>();
	if (edit === undefined)
		return (
			<RowList>
				<ValueRow control={owner === "" ? t("allOwners") : owner} label={t("owner")} />
			</RowList>
		);
	const wrong = draft !== undefined && !NAME.test(draft.trim());
	const save = async () => {
		if (draft === undefined || wrong) return;
		const sent = draft;
		const result = await action.overlap((ctx) => edit.setOwner({ owner: sent.trim() }, ctx));
		if (result.kind === "done") setDraft((now) => (now === sent ? undefined : now));
	};
	return (
		<>
			<RowList>
				<OwnerRow
					end={
						<Button
							density="compact"
							disabled={draft === undefined || wrong}
							hierarchy="secondary"
							onClick={save}
							pending={action.pending}
						>
							{t("save")}
						</Button>
					}
					onChange={setDraft}
					onSubmit={save}
					value={draft ?? owner}
				/>
			</RowList>
			<ErrorLine text={wrong ? t("badOwner") : action.error} />
		</>
	);
}
