// Agent reviews: review recipes (a project, a skill, a model, a message) and the PRs sent to them. A send makes one
// session per repo in the recipe's project, with the recipe's model (none: the project's Session defaults), told the
// filled-in message, so its agent starts at once; its answer comes back through the Inbox (a session that is done or
// waits for you is unread there). The GitHub window shows each PR's review by its session's state.

import { PI_WORKSPACE, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { useLinks, useSelection } from "@earendil-works/pi-roam/v1/web";
import { ModelPicker, useSessionModels } from "@earendil-works/pi-roam/v1/web/providers";
import { markOf } from "@earendil-works/pi-roam/v1/web/sessions";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { Sessions } from "../contract.ts";
import { dismissPR, prKey } from "../core/attention.ts";
import { updatedAgo } from "../core/gh.ts";
import { githubPlugin } from "../plugin.ts";
import { Glyph } from "./glyph.tsx";
import gh from "./github.module.css";
import { useGitHub } from "./host.tsx";
import { Btn, Empty, ErrorText, Segment } from "./kit.tsx";
import { ActionMenu } from "./menu.tsx";
import styles from "./reviews.module.css";

/** How one kind of review runs. */
export type Recipe = {
	readonly id: string;
	readonly name: string;
	readonly project: WorkspaceId | null;
	readonly skill: string;
	/** `null`: the project's Session defaults. */
	readonly model: ModelChoice | null;
	readonly message: string;
	readonly batchMessage: string;
	/** Repos it is offered for (`owner/name`), none: every repo. */
	readonly repos: readonly string[];
};

/** A PR to review: what the message's placeholders read. */
export type ReviewPR = {
	readonly repo: string;
	readonly number: number;
	readonly title: string;
	readonly url: string;
	readonly author?: string;
	readonly head?: string;
};

/** A review sent: its session and the PRs it covers. */
export type Review = {
	readonly session: WorkspaceId;
	readonly recipe: string;
	readonly recipeName: string;
	readonly repo: string;
	readonly numbers: readonly number[];
	readonly at: number;
};

export type ReviewState = "working" | "ready" | "done" | "failed";

const DEFAULT_MESSAGE = "Use the {skill} skill for {repoName} PR #{number} ({url}).";
const DEFAULT_BATCH = "Use the {skill} skill for {repoName}: PRs {prs} ({prArgs}).";
const KEEP = 200;

const newId = () => `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** The message for `prs` (one repo): the recipe's message for one, its batch message for several. */
export function fill(recipe: Recipe, prs: readonly ReviewPR[]): string {
	const [first] = prs;
	if (first === undefined) return "";
	const template = prs.length === 1 ? recipe.message || DEFAULT_MESSAGE : recipe.batchMessage || DEFAULT_BATCH;
	const values: Record<string, string> = {
		skill: recipe.skill,
		repo: first.repo,
		repoName: first.repo.split("/")[1] ?? first.repo,
		number: String(first.number),
		title: first.title,
		url: first.url,
		author: first.author ?? "",
		prs: prs.map((pr) => `#${pr.number}`).join(", "),
		prArgs: prs.map((pr) => `--pr ${pr.number}`).join(" "),
		urls: prs.map((pr) => pr.url).join("\n"),
	};
	return template.replace(/\{(\w+)\}/g, (whole, key: string) => values[key] ?? whole);
}

type ReviewsApi = {
	readonly recipes: readonly Recipe[] | null;
	readonly saveRecipes: (next: readonly Recipe[]) => void;
	readonly reviews: readonly Review[];
	/** The latest review of `repo#number` and its session's state, if any is left. */
	readonly reviewOf: (repo: string, number: number) => { review: Review; state: ReviewState } | undefined;
	readonly stateOf: (session: WorkspaceId) => ReviewState | undefined;
	/** The recipes offered for a PR of `repo`. */
	readonly recipesFor: (repo: string) => readonly Recipe[];
	/** Sends `prs` to `recipe`: one session per repo. */
	readonly send: (recipe: Recipe, prs: readonly ReviewPR[]) => Promise<void>;
	readonly sending: boolean;
};

const Reviews = createContext<ReviewsApi | null>(null);

export function useReviews(): ReviewsApi {
	const api = useContext(Reviews);
	if (api === null) throw new Error("github: useReviews outside its provider");
	return api;
}

const SESSIONS = { workspace: PI_WORKSPACE, screen: githubPlugin.id("sessions") } as const;

export function ReviewsProvider({ children }: { readonly children: ReactNode }) {
	const host = useGitHub();
	const [recipes, setRecipes] = useState<readonly Recipe[] | null>(null);
	const [reviews, setReviews] = useState<readonly Review[]>([]);
	const [sending, setSending] = useState(false);
	const { memoryGet, memorySet } = host;
	useEffect(() => {
		let live = true;
		void Promise.all([
			memoryGet<Recipe[]>("recipes").catch(() => null),
			memoryGet<Review[]>("reviews").catch(() => null),
		]).then(([kept, sent]) => {
			if (!live) return;
			setRecipes(kept ?? []);
			setReviews(sent ?? []);
		});
		return () => {
			live = false;
		};
	}, [memoryGet]);

	// The first recipe: small-change review in a project named like MyBusiness.Guardrails, once the projects are known.
	useEffect(() => {
		if (recipes === null || recipes.length > 0) return;
		const guardrails = host.projects.find((each) => /guardrails/i.test(each.name));
		if (guardrails === undefined) return;
		const first: Recipe = {
			id: newId(),
			name: "Small-change review",
			project: guardrails.workspace,
			skill: "review-small-change",
			model: null,
			message: DEFAULT_MESSAGE,
			batchMessage: DEFAULT_BATCH,
			repos: [],
		};
		setRecipes([first]);
		void memorySet("recipes", [first]).catch(() => {});
	}, [recipes, host.projects, memorySet]);

	const saveRecipes = useCallback(
		(next: readonly Recipe[]) => {
			setRecipes(next);
			void memorySet("recipes", next).catch((error) => host.setNotice(`Recipes not saved: ${(error as Error).message}`));
		},
		[memorySet, host.setNotice],
	);

	const sessions = useSelection(Sessions, SESSIONS);
	const rows = useMemo(() => {
		const map = new Map<string, (typeof sessions & { kind: "ready" })["rows"][number]>();
		if (sessions.kind === "ready") for (const row of sessions.rows) map.set(row.row, row);
		return map;
	}, [sessions]);
	const stateOf = useCallback(
		(session: WorkspaceId): ReviewState | undefined => {
			const row = rows.get(session);
			if (row === undefined) return sessions.kind === "ready" && !sessions.moreAfter ? undefined : "working";
			if (row.attention === "needs-you") return "ready";
			const mark = markOf(row);
			return mark === "working" ? "working" : mark === "failed" ? "failed" : mark === "unread" ? "ready" : "done";
		},
		[rows, sessions],
	);
	const reviewOf = useCallback(
		(repo: string, number: number) => {
			const key = repo.toLowerCase();
			for (const review of reviews) {
				if (review.repo.toLowerCase() !== key || !review.numbers.includes(number)) continue;
				const state = stateOf(review.session);
				if (state !== undefined) return { review, state };
			}
			return undefined;
		},
		[reviews, stateOf],
	);
	const recipesFor = useCallback(
		(repo: string) =>
			(recipes ?? []).filter(
				(each) =>
					each.project !== null &&
					(each.repos.length === 0 || each.repos.some((r) => r.toLowerCase() === repo.toLowerCase())),
			),
		[recipes],
	);

	const { launch } = host;
	const send = useCallback(
		async (recipe: Recipe, prs: readonly ReviewPR[]) => {
			if (recipe.project === null) return;
			setSending(true);
			const groups = new Map<string, ReviewPR[]>();
			for (const pr of prs) groups.set(pr.repo, [...(groups.get(pr.repo) ?? []), pr]);
			const made: Review[] = [];
			const failed: string[] = [];
			for (const [repo, group] of groups) {
				// One session per repo, in the project's folder.
				const batches = [group];
				for (const batch of batches) {
					const [first] = batch;
					if (first === undefined) continue;
					try {
						const name =
							batch.length === 1
								? `Review · ${repo.split("/")[1]}#${first.number}`
								: `Review · ${repo.split("/")[1]} · ${batch.length} PRs`;
						const session = await launch({
							project: recipe.project,
							name,
							model: recipe.model,
							location: undefined,
							text: fill(recipe, batch),
						});
						if (session === undefined) failed.push(name);
						else
							made.push({
								session,
								recipe: recipe.id,
								recipeName: recipe.name,
								repo,
								numbers: batch.map((pr) => pr.number),
								at: Date.now(),
							});
					} catch (error) {
						failed.push(`${repo}: ${(error as Error).message}`);
					}
				}
			}
			setSending(false);
			// A PR sent for review is dismissed on the Dashboard: it comes back once it changes on GitHub.
			const sent = new Set(made.flatMap((review) => review.numbers.map((n) => `${review.repo.toLowerCase()}#${n}`)));
			const onRadar = host.radar.rows.filter((pr) => sent.has(prKey(pr)));
			if (onRadar.length > 0)
				void host
					.setAttention(onRadar.reduce((state, pr) => dismissPR(pr, state), host.attention))
					.catch(() => {});
			if (made.length > 0)
				setReviews((now) => {
					const next = [...made.reverse(), ...now].slice(0, KEEP);
					void memorySet("reviews", next).catch(() => {});
					return next;
				});
			host.setNotice(
				failed.length > 0
					? `Not sent: ${failed.join("; ")}`
					: `Sent ${prs.length} PR${prs.length === 1 ? "" : "s"} to ${recipe.name} · ${made.length} session${made.length === 1 ? "" : "s"}; answers come to your Inbox.`,
			);
		},
		[launch, memorySet, host.setNotice, host.radar.rows, host.attention, host.setAttention],
	);

	const api = useMemo<ReviewsApi>(
		() => ({ recipes, saveRecipes, reviews, reviewOf, stateOf, recipesFor, send, sending }),
		[recipes, saveRecipes, reviews, reviewOf, stateOf, recipesFor, send, sending],
	);
	return <Reviews.Provider value={api}>{children}</Reviews.Provider>;
}

/** "Review ▾": the recipes offered for `prs` (one or more); nothing when none applies. */
export function ReviewMenu({ prs, label = "Review" }: { readonly prs: readonly ReviewPR[]; readonly label?: string }) {
	const { recipesFor, send, sending } = useReviews();
	const [first] = prs;
	if (first === undefined) return null;
	const offered = recipesFor(first.repo).filter((recipe) => prs.every((pr) => recipesFor(pr.repo).includes(recipe)));
	if (offered.length === 0) return null;
	return (
		<ActionMenu
			className={gh.btn}
			items={offered.map((recipe) => ({
				label: recipe.name,
				hint: `${recipe.skill || "no skill"} · ${prs.length} PR${prs.length === 1 ? "" : "s"}`,
				onClick: () => void send(recipe, prs),
			}))}
			label={label}
			title="Send to an agent"
			trigger={
				<>
					<Glyph name="chat" size={14} />
					<span>{sending ? "Sending…" : label}</span>
					<Glyph name="chevron" size={11} />
				</>
			}
		/>
	);
}

const STATE_WORDS: Record<ReviewState, string> = {
	working: "Reviewing…",
	ready: "Review ready",
	done: "Reviewed",
	failed: "Review failed",
};

/** A PR's review, by its session's state; a press opens the session. */
export function ReviewBadge({ repo, number }: { readonly repo: string; readonly number: number }) {
	const { reviewOf } = useReviews();
	const links = useLinks();
	const found = reviewOf(repo, number);
	if (found === undefined) return null;
	return (
		<button
			className={styles.badge}
			data-state={found.state}
			onClick={(event) => {
				event.stopPropagation();
				links.open({ kind: "workspace", workspace: found.review.session });
			}}
			title={`${found.review.recipeName} · ${updatedAgo(new Date(found.review.at).toISOString())} · open the session`}
			type="button"
		>
			{found.state === "working" ? <span className={styles.dot} /> : null}
			{STATE_WORDS[found.state]}
		</button>
	);
}

/** The Reviews tab: the reviews sent, then the recipes and their editor. */
export function ReviewsTab() {
	const { recipes, saveRecipes, reviews, stateOf } = useReviews();
	const links = useLinks();
	const [editing, setEditing] = useState<string | null>(null);
	const shown = reviews.filter((review) => stateOf(review.session) !== undefined);
	const add = () => {
		const recipe: Recipe = {
			id: newId(),
			name: "New review",
			project: null,
			skill: "",
			model: null,
			message: DEFAULT_MESSAGE,
			batchMessage: DEFAULT_BATCH,
			repos: [],
		};
		saveRecipes([...(recipes ?? []), recipe]);
		setEditing(recipe.id);
	};
	return (
		<div className={`${gh.card} ${styles.tab}`}>
			<section className={styles.section}>
				<div className={gh.cardTitle}>Reviews sent</div>
				<div className={gh.muted}>Each opens its session. Done or waiting for you, it is in your Inbox too.</div>
				{shown.length === 0 ? <Empty>No reviews yet: send PRs from the Dashboard or the PRs tab.</Empty> : null}
				<ul className={styles.list}>
					{shown.map((review) => {
						const state = stateOf(review.session) ?? "done";
						return (
							<li className={styles.sent} key={review.session}>
								<span className={styles.badge} data-state={state}>
									{state === "working" ? <span className={styles.dot} /> : null}
									{STATE_WORDS[state]}
								</span>
								<span className={gh.grow}>
									<strong>{review.repo}</strong> {review.numbers.map((n) => `#${n}`).join(", ")}
									<span className={gh.muted}> · {review.recipeName}</span>
								</span>
								<span className={gh.muted}>{updatedAgo(new Date(review.at).toISOString())}</span>
								<Btn onClick={() => links.open({ kind: "workspace", workspace: review.session })}>Open</Btn>
							</li>
						);
					})}
				</ul>
			</section>
			<section className={styles.section}>
				<div className={styles.head}>
					<div className={gh.grow}>
						<div className={gh.cardTitle}>Review recipes</div>
						<div className={gh.muted}>
							A recipe makes a session in its project with its model and tells it the message. Placeholders:{" "}
							<code>{"{skill} {repo} {repoName} {number} {title} {url} {author} {prs} {prArgs} {urls}"}</code>
						</div>
					</div>
					<Btn onClick={add}>
						<Glyph name="plus" size={14} />
						New recipe
					</Btn>
				</div>
				{recipes === null ? <Empty>Loading…</Empty> : null}
				{recipes?.map((recipe) =>
					editing === recipe.id ? (
						<RecipeEditor
							key={recipe.id}
							onClose={() => setEditing(null)}
							onDelete={() => {
								saveRecipes(recipes.filter((each) => each.id !== recipe.id));
								setEditing(null);
							}}
							onSave={(next) => saveRecipes(recipes.map((each) => (each.id === recipe.id ? next : each)))}
							recipe={recipe}
						/>
					) : (
						<RecipeRow key={recipe.id} onEdit={() => setEditing(recipe.id)} recipe={recipe} />
					),
				)}
			</section>
		</div>
	);
}

function RecipeRow({ recipe, onEdit }: { readonly recipe: Recipe; readonly onEdit: () => void }) {
	const host = useGitHub();
	const project = host.projects.find((each) => each.workspace === recipe.project)?.name ?? "No project";
	const model = recipe.model ? `${recipe.model.model} · ${recipe.model.thinking}` : "Project's Session defaults";
	return (
		<div className={styles.recipe}>
			<div className={gh.grow}>
				<div className={styles.recipeName}>{recipe.name}</div>
				<div className={gh.muted}>
					{project} · {recipe.skill || "no skill"} · {model}
					{recipe.repos.length ? ` · ${recipe.repos.join(", ")}` : " · every repo"}
				</div>
			</div>
			<Btn onClick={onEdit}>Edit</Btn>
		</div>
	);
}

function RecipeEditor({
	recipe,
	onSave,
	onDelete,
	onClose,
}: {
	readonly recipe: Recipe;
	readonly onSave: (next: Recipe) => void;
	readonly onDelete: () => void;
	readonly onClose: () => void;
}) {
	const host = useGitHub();
	const [draft, setDraft] = useState(recipe);
	const set = <K extends keyof Recipe>(key: K, value: Recipe[K]) => setDraft((now) => ({ ...now, [key]: value }));
	const [skills, setSkills] = useState<readonly { name: string; description: string }[] | null>(null);
	const [skillError, setSkillError] = useState("");
	const { skillsOf } = host;
	useEffect(() => {
		if (draft.project === null) return;
		let live = true;
		setSkills(null);
		void skillsOf(draft.project)
			.then((list) => live && setSkills(list))
			.catch((error) => live && setSkillError((error as Error).message));
		return () => {
			live = false;
		};
	}, [draft.project, skillsOf]);
	const models = useSessionModels(draft.project ?? undefined, "new");
	const description = skills?.find((each) => each.name === draft.skill)?.description;
	return (
		<div className={styles.editor}>
			<label className={styles.field}>
				<span>Name</span>
				<input onChange={(event) => set("name", event.target.value)} value={draft.name} />
			</label>
			<label className={styles.field}>
				<span>Project</span>
				<select
					onChange={(event) => set("project", (event.target.value || null) as WorkspaceId | null)}
					value={draft.project ?? ""}
				>
					<option value="">Choose a project…</option>
					{host.projects.map((each) => (
						<option key={each.workspace} value={each.workspace}>
							{each.name}
						</option>
					))}
				</select>
			</label>
			<label className={styles.field}>
				<span>Skill</span>
				<select onChange={(event) => set("skill", event.target.value)} value={draft.skill}>
					<option value="">No skill (the message alone)</option>
					{draft.skill && skills !== null && !skills.some((each) => each.name === draft.skill) ? (
						<option value={draft.skill}>{draft.skill} (not in the project's folder)</option>
					) : null}
					{(skills ?? []).map((each) => (
						<option key={each.name} value={each.name}>
							{each.name}
						</option>
					))}
				</select>
				{skills === null && draft.project !== null ? <small className={gh.muted}>Reading the project's skills…</small> : null}
				{description ? <small className={gh.muted}>{description}</small> : null}
				<ErrorText>{skillError}</ErrorText>
			</label>
			<div className={styles.field}>
				<span>Model</span>
				<div className={styles.model}>
					<ModelPicker
						models={models.kind === "ready" ? models.rows : undefined}
						onChange={(choice) => set("model", choice)}
						onNone={() => set("model", null)}
						value={draft.model}
						variant="field"
					/>
				</div>
				<small className={gh.muted}>
					{draft.model === null ? "No model: the project's Session defaults decide." : "Change it any time here."}
				</small>
			</div>
			<label className={styles.field}>
				<span>Message (one PR)</span>
				<textarea onChange={(event) => set("message", event.target.value)} rows={2} value={draft.message} />
			</label>
			<label className={styles.field}>
				<span>Message (several PRs of one repo, one session)</span>
				<textarea onChange={(event) => set("batchMessage", event.target.value)} rows={2} value={draft.batchMessage} />
			</label>
			<label className={styles.field}>
				<span>Only for these repos (owner/name, comma separated; empty: every repo)</span>
				<input
					onChange={(event) =>
						set(
							"repos",
							event.target.value
								.split(",")
								.map((each) => each.trim())
								.filter(Boolean),
						)
					}
					placeholder="every repo"
					value={draft.repos.join(", ")}
				/>
			</label>
			<div className={styles.preview}>
				<span className={gh.muted}>Preview:</span>{" "}
				{fill(draft, [{ repo: "owner/MyBusiness.Core", number: 915, title: "A change", url: "https://github.com/owner/MyBusiness.Core/pull/915" }])}
			</div>
			<div className={styles.actions}>
				<Segment
					on={false}
					onClick={() => {
						onDelete();
					}}
				>
					Delete
				</Segment>
				<span className={gh.grow} />
				<Btn onClick={onClose}>Cancel</Btn>
				<Btn
					disabled={!draft.name.trim() || draft.project === null}
					onClick={() => {
						onSave({ ...draft, name: draft.name.trim() });
						onClose();
					}}
					solid
				>
					Save
				</Btn>
			</div>
		</div>
	);
}
