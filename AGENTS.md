# my-pi

## Priority-1 Security & Secrets Stop-Rule

**This rule overrides all task, debug, and push instructions.** Never print, commit, log, or leak secrets, tokens, connection strings, customer PII, or private company data into git history, `.scratch/`, logs, or public repos. If unsure or if routine work exposes sensitive data, **stop**, keep it out of git and logs, and alert the user privately.

Personal public Pi package holding Pi extensions (`extensions/`, including `subagents.ts` and `accordion/`), Pi Roam agent-launcher & Rex terminal bridge (`pi-roam/agent-launcher/`), cockpit dev tooling (`pi-roam/cockpit/`), and shared prompts (`prompts/`).

## Checks

- Typecheck: `npm run check` (`tsc --noEmit`)
- Agent-launcher tests: `node --test pi-roam/agent-launcher/test/*.test.ts`

## Agent skills

### Issue tracker

Issues live as local markdown files under `.scratch/`. See `docs/agents/issue-tracker.md`.

### Triage labels

Default canonical labels (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context repo — `GLOSSARY.md` at root. See `docs/agents/domain.md`.
