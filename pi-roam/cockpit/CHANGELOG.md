# Changelog

## [Unreleased]

- A **Live** line at the top: what the subagent building the plan does now (`live.json`): agent, step, stage, how long
  ago and its note, in the stage's colour, grey after 10 minutes; open it for its last 5 entries. Plans with fresh live
  work come first.
- A **Flow** line: the steps of the plan's working flow, the ones a decision changes and open decisions on a step.
- While grilling or planning, a red note when the live cockpit is behind `ledger.md` (`flow-cli check-cockpit`).
- code-viewer is looked for at `F:/MyWork/code-viewer` first; its cockpit shows the Working flow lens.

## [0.1.0]

- The cockpit beside the chat: a summary that follows the files, code-viewer's cockpit below.
