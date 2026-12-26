# Cockpit

A view beside a session's chat with the plan the agent works on: its stage (grill, plan, build, verify, done), tests,
blockers, tasks, wires, the decisions that wait for you and the file changed last. code-viewer's own projections
cockpit shows below it. Both follow the files as the agent writes them.

- Opens by itself once a session, where the session's repo has a `plan.spec.json` under `.scratch/` and one of its plans
  changed in the last 7 days. Closed, it stays closed; **+ → Cockpit** opens it again.
- Shows the plan changed last; the menu at its top picks another. A plan whose agent said what it does in the last 10
  minutes comes first.
- **Live**: while a subagent builds a plan, a line at the top says what it does now, from `live.json` beside
  `plan.spec.json` (code-viewer's `projections live <dir> --agent <name> --step <id> --stage <stage> [--note <text>]`
  writes it): `<agent> · <step title> · <stage> · <age> — <note>`, in the stage's colour (explore, edit, test, commit,
  review, blocked, done), grey once older than 10 minutes. Open it for its last 5 entries. code-viewer's Working flow
  shows the same in its **Live** view.
- In a git worktree it reads the worktree's `.scratch/` or the main checkout's, whichever changed last.
- A decision picked in the cockpit is written to `plan.decisions.json`, as in code-viewer. Nothing else is written;
  `live.json` is only read.

## Needs

A checkout of code-viewer with `app/modules/projections`, built (`pnpm build`): `COCKPIT_CODE_VIEWER`, else the first of
`F:/MyWork/code-viewer`, `C:/Hackathon/code-viewer` that has it. Its Working flow lens (steps, rules, decisions,
evidence, before/after) needs code-viewer `main` from 2026-12-26 or later; its Live view and `projections live` need
code-viewer from 2026-12-26 evening (`680ae3e`) or later, rebuilt.

For the note that the cockpit is behind the ledger (grill and plan stages only): hackathon-grill-me built, for
`dist/formal/flow-cli.js check-cockpit`: `COCKPIT_FLOW_CLI`, else `F:/MyWork/PrecioHackathon/hackathon-grill-me` or
`C:/Hackathon/hackathon-grill-me`. Without it the note doesn't show; nothing else changes.

## How it works

`server.ts` looks at the files each second while a page watches. `viewer.ts` keeps one process (`host.mjs`) that runs
code-viewer's server code for every repo, on the first free port of 18533 to 18537, on this computer only; it ends a
minute after the last page stops watching, and with Pi. `host.mjs` imports files inside code-viewer
(`lib/server/routes.ts`, `watch.ts`, `scan.ts`, `cover-indicate.ts`): a change of theirs can break it.

On another device the summary shows, code-viewer's page does not: its address is this computer's.

## Develop

`npm install --ignore-scripts`, `npm run check`, `npm test`, `npm run preview` (a throwaway Pi with a copy of a real
feature's plans), `npm run deploy`, then Apply.
