import { IconButton } from "@earendil-works/elanor-react";
import { type Context, checkValue, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	AddIcon,
	ConfirmSheet,
	ContextMenu,
	createPortal,
	DeleteIcon,
	ErrorLine,
	useAction,
	useHeld,
	useLinks,
	useMessages,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect, useState } from "react";
import { ProjectWorktrees, type Worktree, type WorktreesSnapshot } from "./contract.ts";
import { messages } from "./messages.ts";
import styles from "./sidebar.module.css";

const WORKTREE_FIELDS = ["snapshot", "canRemove"] as const;
const WORKSPACE_INFO = ["info"] as const;
const LOADING_SNAPSHOT: WorktreesSnapshot = { kind: "loading" };
const NONE_SNAPSHOT: WorktreesSnapshot = { kind: "none" };

/** Live worktree snapshot and removal capability for a project workspace. */
export function useProjectWorktrees(workspace: WorkspaceId) {
	const hold = useHeld(ProjectWorktrees, { workspace }, WORKTREE_FIELDS);
	if (hold.kind === "ready") {
		return {
			snapshot: hold.held.data.snapshot,
			canRemove: hold.held.data.canRemove,
			held: hold.held,
		} as const;
	}
	if (hold.kind === "loading") {
		return { snapshot: LOADING_SNAPSHOT, canRemove: false, held: undefined } as const;
	}
	return { snapshot: NONE_SNAPSHOT, canRemove: false, held: undefined } as const;
}

type Place = {
	readonly item: Element;
	readonly host: HTMLElement;
	readonly key: string;
	readonly workspace: WorkspaceId;
};

const hostElements = new WeakMap<Element, { readonly host: HTMLElement; readonly key: string }>();
let nextHostId = 0;

function isWorkspaceId(value: string): value is WorkspaceId {
	return checkValue(WorkspaceId, value) === undefined;
}

function openProjectPlaces(): readonly Place[] {
	const items = document.querySelectorAll("[data-coding-rail] [data-coding-item]");
	const places: Place[] = [];
	for (const item of items) {
		const rawId = item.getAttribute("data-coding-item");
		if (rawId === null || !isWorkspaceId(rawId)) continue;
		const escaped = CSS.escape(rawId);
		if (item.querySelector(`[data-orca-project="${escaped}"]`) === null) continue;
		const fold = item.querySelector(`[data-coding-fold="${escaped}"]`);
		if (fold === null || fold.getAttribute("aria-expanded") !== "true") continue;
		let entry = hostElements.get(item);
		if (entry === undefined) {
			const host = document.createElement("div");
			host.setAttribute("data-orca-worktrees-host", "");
			nextHostId += 1;
			entry = { host, key: `${rawId}:${nextHostId}` };
			hostElements.set(item, entry);
		}
		if (entry.host.parentElement !== item) item.append(entry.host);
		places.push({ item, host: entry.host, key: entry.key, workspace: rawId });
	}
	return places;
}

/** Portals each open project's git worktrees into its sidebar item without replacing stock rail rows. */
export function RailWorktrees() {
	const [places, setPlaces] = useState<readonly Place[]>([]);

	useEffect(() => {
		let frame = 0;
		let attached: readonly Place[] = [];

		const look = () => {
			frame = 0;
			const now = openProjectPlaces();
			const activeHosts = new Set(now.map((place) => place.host));
			for (const prev of attached) {
				if (!activeHosts.has(prev.host)) prev.host.remove();
			}
			attached = now;
			setPlaces((before) => {
				const same =
					now.length === before.length &&
					now.every((each, at) => each.host === before[at]?.host && each.workspace === before[at]?.workspace);
				return same ? before : now;
			});
		};

		look();
		const observer = new MutationObserver(() => {
			if (frame === 0) frame = requestAnimationFrame(look);
		});
		observer.observe(document.body, {
			subtree: true,
			childList: true,
			attributes: true,
			attributeFilter: ["aria-expanded"],
		});

		return () => {
			observer.disconnect();
			cancelAnimationFrame(frame);
			for (const prev of attached) prev.host.remove();
		};
	}, []);

	return places.map(({ host, key, workspace }) =>
		createPortal(<ProjectWorktreesList workspace={workspace} />, host, key),
	);
}

function ProjectWorktreesList({ workspace }: { readonly workspace: WorkspaceId }) {
	const { t } = useMessages(messages);
	const { snapshot, canRemove, held } = useProjectWorktrees(workspace);
	const place = useWorkspace(workspace, WORKSPACE_INFO);
	const links = useLinks();

	if (snapshot.kind !== "ready" || snapshot.worktrees.length === 0) return null;

	const placeHeld = place.kind === "ready" ? place.held : undefined;
	const make = placeHeld?.can.make;

	const makeSession =
		make === undefined
			? undefined
			: async (wt: Worktree, ctx: Context) => {
					const { workspace: sessionId } = await make.makeWorkspace(
						{
							kind: SessionWorkspace.name,
							name: wt.name,
							input: {
								location: { kind: "folder", location: { machine: snapshot.machine, folder: wt.path } },
								nameFromFirstMessage: true,
							},
						},
						ctx,
					);
					links.open({ kind: "workspace", workspace: sessionId });
				};

	return (
		<ul aria-label={t("worktreesListLabel")} className={styles.wtList} data-orca-worktrees={workspace}>
			{snapshot.worktrees.map((wt) => (
				<WorktreeRow
					canRemove={canRemove && held !== undefined}
					key={wt.path}
					makeSession={makeSession}
					onRemove={held === undefined ? undefined : (ctx) => held.plain.remove({ path: wt.path }, ctx)}
					placeHeld={placeHeld}
					wt={wt}
				/>
			))}
		</ul>
	);
}

function WorktreeRow({
	wt,
	canRemove,
	makeSession,
	onRemove,
	placeHeld,
}: {
	readonly wt: Worktree;
	readonly canRemove: boolean;
	readonly makeSession: ((wt: Worktree, ctx: Context) => Promise<void>) | undefined;
	readonly onRemove: ((ctx: Context) => Promise<unknown>) | undefined;
	readonly placeHeld: Parameters<typeof useAction>[0];
}) {
	const { t } = useMessages(messages);
	const action = useAction(placeHeld);
	const [confirming, setConfirming] = useState(false);

	const canStart = !wt.prunable && makeSession !== undefined;
	const startSession = () => {
		if (!canStart) return;
		action.run((ctx) => makeSession(wt, ctx));
	};

	const statusNotes: string[] = [wt.path];
	if (wt.dirty) statusNotes.push(t("worktreeDirty"));
	if (wt.locked) statusNotes.push(t("worktreeLocked"));
	if (wt.prunable) statusNotes.push(t("worktreeMissing"));
	if (wt.detached) statusNotes.push(t("worktreeDetached"));
	const tooltip = statusNotes.join(" · ");

	return (
		<li data-orca-worktree={wt.path} data-orca-wt-name={wt.name}>
			<ContextMenu.Root>
				<ContextMenu.Trigger render={<div className={styles.wtRow} />}>
					<button
						className={styles.wtMain}
						disabled={action.pending || !canStart}
						onClick={startSession}
						title={tooltip}
						type="button"
					>
						<GitBranchIcon />
						<span className={styles.wtName}>{wt.name}</span>
						{wt.dirty ? (
							<span
								aria-label={t("worktreeDirty")}
								className={styles.wtDirty}
								data-orca-wt-dirty=""
								role="img"
								title={t("worktreeDirty")}
							/>
						) : null}
						{wt.prunable ? (
							<span className={styles.wtTag} data-orca-wt-tag="prunable">
								{t("worktreeMissing")}
							</span>
						) : wt.locked ? (
							<span className={styles.wtTag} data-orca-wt-tag="locked">
								{t("worktreeLocked")}
							</span>
						) : null}
					</button>
					{canRemove && onRemove !== undefined ? (
						<IconButton
							aria-label={t("removeWorktreeOne", wt.name)}
							className={styles.wtBin}
							data-orca-wt-remove=""
							density="compact"
							hierarchy="tertiary"
							onClick={() => setConfirming(true)}
						>
							<DeleteIcon />
						</IconButton>
					) : null}
				</ContextMenu.Trigger>
				<ContextMenu.Portal>
					<ContextMenu.Positioner>
						<ContextMenu.Popup data-orca-wt-menu={wt.path}>
							<ContextMenu.Item
								data-orca-wt-action="new-session"
								disabled={!canStart || action.pending}
								icon={<AddIcon />}
								onClick={startSession}
							>
								{t("newSessionHere")}
							</ContextMenu.Item>
							<ContextMenu.Item
								closeOnClick
								data-orca-wt-action="remove"
								disabled={!canRemove || onRemove === undefined}
								icon={<DeleteIcon />}
								onClick={() => setConfirming(true)}
							>
								{t("removeWorktreeMenu")}
							</ContextMenu.Item>
						</ContextMenu.Popup>
					</ContextMenu.Positioner>
				</ContextMenu.Portal>
			</ContextMenu.Root>
			<ErrorLine text={action.error} />
			{confirming && onRemove !== undefined ? (
				<ConfirmSheet
					act={t(wt.dirty ? "removeWorktreeAnyway" : "removeWorktreeAct")}
					onClose={() => setConfirming(false)}
					onConfirm={onRemove}
					text={
						<div className={styles.wtConfirm}>
							<p>
								{wt.prunable ? t("removeWorktreePrunableFiles", wt.path) : t("removeWorktreeFiles", wt.path)}{" "}
								{wt.branch !== null ? (
									<strong>{t("removeWorktreeBranchKept")}</strong>
								) : (
									t("removeWorktreeNoBranchDeleted")
								)}
							</p>
							{wt.dirty ? <p className={styles.wtConfirmWarn}>{t("removeWorktreeDirtyWarning")}</p> : null}
							{wt.locked ? <p className={styles.wtConfirmWarn}>{t("removeWorktreeLockedWarning")}</p> : null}
							{wt.detached ? <p className={styles.wtConfirmWarn}>{t("removeWorktreeDetachedWarning")}</p> : null}
						</div>
					}
					title={t("removeWorktreeTitle", wt.name)}
				/>
			) : null}
		</li>
	);
}

function GitBranchIcon() {
	return (
		<svg
			aria-hidden="true"
			className={styles.wtIcon}
			fill="none"
			focusable="false"
			height={13}
			stroke="currentColor"
			strokeLinecap="round"
			strokeLinejoin="round"
			strokeWidth={1.6}
			viewBox="0 0 16 16"
			width={13}
		>
			<circle cx={4.5} cy={3.5} r={1.75} />
			<circle cx={4.5} cy={12.5} r={1.75} />
			<circle cx={11.5} cy={5.5} r={1.75} />
			<path d="M4.5 5.25v5.5M11.5 7.25c0 2.5-2.5 3.5-7 3.5" />
		</svg>
	);
}
