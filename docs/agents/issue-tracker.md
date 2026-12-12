# Issue tracker: Local Markdown

Issues and PRDs for this repo live as markdown files in `.scratch/`.

## Conventions

- One feature per directory: `.scratch/<feature-slug>/` with a short `CONTEXT.md` (`type: feature-flow`) at the root.
- **Root files only:** `CONTEXT.md`, `brief.md`, `grounding.md`, `ledger.md`, `map.md`, `journal.md` (plus `plan.md`, `verification.md`, `coverage-ledger.md`, and `tasks/` for non-map features).
- **Per-slice folder (wayfinder/trek):** `.scratch/<feature-slug>/slices/s<NN>-<ticket-slug>/` holds `plan.md`, `verification-plan.md`, `coverage-ledger.md`, `tasks/<NN>-<slug>.md`, `verification.md`, and `feedback.md`. Always use `tasks/` (never `issues/`).
- **Quarantine folders:** put handoffs and side-reports in `handoffs/`, ad-hoc probe scripts/fixtures/screenshots in `probes/`, and raw verification run logs in `.verification-evidence/<feature-slug>/s<NN>-<run>/`. Never drop loose scripts, logs, or reports at the feature root.
- Implementation tasks are numbered from `01`. Each has `step: <key>` in its frontmatter and belongs to exactly one plan step.
- Triage state is recorded as a `Status:` line near the top of each task file (see `triage-labels.md` for the role strings)
- Comments and conversation history append to the bottom of the file under a `## Comments` heading

## When a skill says "publish to the issue tracker"

Create a new file under `.scratch/<feature-slug>/` (creating the directory if needed).

## When a skill says "fetch the relevant ticket"

Read the file at the referenced path. The user will normally pass the path or the issue number directly.

## Wayfinding operations

Used by `/wayfinder`. The **map** is a file with one **child** file per ticket.

- **Map**: `.scratch/<effort>/map.md` — the Notes / Decisions-so-far / Fog body.
- **Child ticket**: `.scratch/<effort>/wayfinder/NN-<slug>.md`, numbered from `01`, with the question in the body. A `Type:` line records the ticket type (`research`/`prototype`/`grilling`/`task`); a `Status:` line records `claimed`/`resolved`.
- **Blocking**: a `Blocked by: NN, NN` line near the top. A ticket is unblocked when every file it lists is `resolved`.
- **Frontier**: scan `.scratch/<effort>/wayfinder/` for files that are open, unblocked, and unclaimed; first by number wins.
- **Claim**: set `Status: claimed` and save before any work.
- **Resolve**: append the answer under an `## Answer` heading, set `Status: resolved`, then append a context pointer (gist + link) to the map's Decisions-so-far in `map.md`.
