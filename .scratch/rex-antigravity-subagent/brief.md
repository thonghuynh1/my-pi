# Adopt Antigravity as a subagent provider in Pi Roam (Rex terminal) and Pi CLI (normal CLI)
Status: confirmed
For: grill-with-docs
Owner: Admin

## Description
Problem: Subagents today run on Pi's registered model providers, leaving Antigravity unusable as a subagent provider in both Pi Roam and Pi CLI.
Who and when: Admin working in Pi Roam or Pi CLI picks an individual Antigravity model + thinking level (`antigravity/<model>:<thinking>`) as a subagent provider (default or per-spawn), modeled after `tstack`'s `agy` hook/transcript mechanics: in Pi Roam it runs visibly in a Rex terminal; in Pi CLI it runs via normal `agy` CLI without requiring Rex.

## Acceptance criteria
- AC1: Individual Antigravity models with thinking level (`antigravity/<model>:<thinking>`) can be chosen in the shared subagent default flow (`~/.pi/agent/agents/models.json`, Pi Roam Settings → **Subagents' default model**, and Pi CLI `/subagents`).
- AC2: In Pi Roam, Antigravity subagents route cleanly via `rex_agents__start`/`send`/`list`/`stop` in a Rex terminal (`agy --dangerously-skip-permissions` + `PreInvocation`/`Stop` hooks), deliver each finished turn's `lastReply(transcriptPath)` once via persisted `reply.json` + `AgentWatch` reconciler (deduped with `pi_tell_main`), refuse `send` while `working`/`needs_you`, and stop cleanly.
- AC3: In Pi CLI, `extensions/subagents.ts` runs `antigravity/*` uniformly across `explore`/`shell`/custom via normal `agy -p --output-format stream-json --dangerously-skip-permissions [--model] [--effort] [--conversation]`, plugged into `BackgroundJobRegistry`, `DurableJobStore` (close/reopen recovery), and optional Herdr mirror.
- AC4: Concurrent subagents default to the session's current folder (with optional folder override), and existing Pi-provider subagents and manually launched Rex agent tabs keep working without regressions.

## Out of scope
- Built-in Pi Roam Google AI Ultra OAuth sign-in or hijacking Pi Roam core `pi__subagents__tools__*` internals.
- Requiring Rex for Pi CLI subagents.
- Other terminal-agent providers (Claude Code, Codex) in this slice.

## Constraints
- Uniform `--dangerously-skip-permissions` across Antigravity subagent spawns (`explore`, `shell`, custom) matching `tstack`; explicit deny rules in `~/.gemini/antigravity-cli/settings.json` still apply, and Pi Roam Rex still surfaces `needs_you` if `agy` pauses.
- Stay strictly within Google Antigravity ToS: invoke only the official unmodified `agy` CLI locally (never extract OAuth tokens or proxy raw inference).
- Reuse `tstack`'s proven `agy` hook + `transcriptPath` mechanics instead of reinventing them.
- Coordinate cleanly with any concurrent edits in `pi-roam/agent-launcher`.

## Agent decides
- Internal shared-code layout, deterministic test seams, and test fixture details.
