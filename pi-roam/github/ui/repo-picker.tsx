// The repo picker (Herdr's issues mod's repo menu): a filter, then Recent, In your projects, All repositories.

import { Popover, usePopup } from "@earendil-works/pi-roam/v1/web";
import { useMemo, useRef, useState } from "react";
import { Glyph } from "./glyph.tsx";
import styles from "./github.module.css";
import { useGitHub } from "./host.tsx";

type Row = { readonly heading: string } | { readonly repo: string; readonly hint: string; readonly check: boolean };

export function RepoPicker() {
	const host = useGitHub();
	const popup = usePopup();
	const [filter, setFilter] = useState("");
	const input = useRef<HTMLInputElement>(null);
	const rows = useMemo(() => {
		const q = filter.trim().toLowerCase();
		const priv = new Map((host.allRepos ?? []).map((each) => [each.repo, each.private]));
		const seen = new Set<string>();
		const out: Row[] = [];
		const section = (title: string, list: readonly { repo: string; hint?: string }[]) => {
			const fresh = list.filter(({ repo }) => repo && (!q || repo.toLowerCase().includes(q)) && !seen.has(repo));
			if (fresh.length === 0) return;
			out.push({ heading: title });
			for (const { repo, hint } of fresh) {
				seen.add(repo);
				out.push({ repo, hint: hint ?? (priv.get(repo) ? "private" : ""), check: repo === host.repo });
			}
		};
		section(
			"RECENT",
			host.recent.map((repo) => ({ repo })),
		);
		section(
			"IN YOUR PROJECTS",
			host.projectRepos.map(({ repo, folder }) => ({ repo, hint: folder ?? "" })),
		);
		section(
			"ALL REPOSITORIES",
			(host.allRepos ?? []).map(({ repo }) => ({ repo })),
		);
		return out.slice(0, 250);
	}, [filter, host.allRepos, host.recent, host.projectRepos, host.repo]);
	const choose = (repo: string) => {
		host.pickRepo(repo);
		popup.onOpenChange(false);
		setFilter("");
	};
	return (
		<Popover.Root popup={popup}>
			<Popover.Trigger render={<button className={styles.btn} type="button" />}>
				<span className={styles.repoDot} />
				<span>{host.repo?.split("/")[1] ?? "Choose repository"}</span>
				<Glyph name="updown" size={14} />
			</Popover.Trigger>
			<Popover.Portal>
				<Popover.Positioner align="start" sideOffset={4}>
					<Popover.Popup className={styles.repoMenu} initialFocus={input}>
						<div className={styles.repoSearch}>
							<Glyph name="search" size={15} />
							<input
								aria-label="Search repositories"
								onChange={(event) => setFilter(event.target.value)}
								onKeyDown={(event) => {
									if (event.key !== "Enter") return;
									const first = rows.find((row): row is Extract<Row, { repo: string }> => "repo" in row);
									if (first) choose(first.repo);
								}}
								placeholder="Search repositories"
								ref={input}
								value={filter}
							/>
						</div>
						<div className={styles.repoList}>
							{rows.map((row) =>
								"heading" in row ? (
									<div className={styles.menuTitle} key={`h-${row.heading}`}>
										{row.heading}
									</div>
								) : (
									<button className={styles.repoRow} key={row.repo} onClick={() => choose(row.repo)} type="button">
										<span className={styles.menuCheck}>{row.check ? "✓" : ""}</span>
										<span className={styles.repoName}>{row.repo}</span>
										{row.hint ? <span className={styles.menuHint}>{row.hint}</span> : null}
									</button>
								),
							)}
							{host.allRepos === null ? <div className={styles.menuHint}>Loading your repositories…</div> : null}
							{host.allRepos !== null && rows.length === 0 ? (
								<div className={styles.menuHint}>No repositories match</div>
							) : null}
						</div>
					</Popover.Popup>
				</Popover.Positioner>
			</Popover.Portal>
		</Popover.Root>
	);
}
