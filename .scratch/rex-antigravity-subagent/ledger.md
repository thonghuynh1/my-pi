# Ledger — Antigravity Subagent Provider (Pi Roam Rex + Pi CLI)

Grill outcome: READY_FOR_PLAN (consumed by plan.md)
Verification profile: model+dst
Rationale: Stateful multi-actor lifecycle across Pi Roam (Rex terminal + hooks + bridge) and Pi CLI (normal `agy` CLI process + durable job store) with concurrent subagents, async completion delivery, premature-Stop filtering (background tasks), session close/reopen recovery, Rex restart resume, and `needs_you` approval pauses.

## Size record
- deliveries: 2 (Pi Roam Rex-backed Antigravity subagent + shared `agy` core/settings; Pi CLI normal-CLI Antigravity provider backend in `extensions/subagents.ts`)
- modules: 3 (`pi-roam/subagent-default`, `pi-roam/agent-launcher`, `extensions/subagents.ts`)
- contract: y (shared `antigravity/<model>:<thinking>` provider ref in `models.json`, `agy` hook/transcript answer capture, Pi Roam `rex_agents__start/stop` tool contract, Pi CLI `agy -p stream-json` runner lifecycle)

## Decisions

### D1 — Pi Roam subagent routing seam
- status: accepted
- settled-by: choice
- choice: Shared `subagents.default` (`antigravity/<model>:<thinking>`) + clean `rex_agents__*` routing in Pi Roam (no `beforeTool`/`afterTool` interception of core `pi__subagents__tools__*`).
- rationale: Human chose the simpler, maintainable boundary: Settings & `models.json` share `antigravity/<model>:<thinking>` across Pi Roam and Pi CLI. Pi CLI handles `antigravity/*` directly inside `extensions/subagents.ts`. In Pi Roam, `subagent-default` teaches the main agent via prompt rule (`core/rule.ts`) to spawn/follow-up/stop Antigravity through `agent-launcher`'s `rex_agents__start`/`send`/`list`/`stop`, and blocks an accidental `pi__subagents__tools__spawn` with a redirect note (no silent fallback, no fragile core-tool spoofing).
- evidence: GROUND-001, GROUND-005, GROUND-008

### D2 — Antigravity answer capture & premature-Stop guard
- status: accepted
- settled-by: precedent
- choice: Read `transcriptPath` on `Stop` (`lastReply(transcript)`) and skip premature `Stop` while `hasRunningBackgroundTask(transcript)` is true.
- rationale: `tstack`'s `antigravity` adapter (`GROUND-007`) already verifies `agy` `Stop` hook passes `conversationId`, `transcriptPath`, and `error` on stdin. Reuse this exact parser and background-task guard in shared `agy` core.
- evidence: GROUND-003, GROUND-007

### D3 — Pi CLI normal-CLI execution mode & uniform permission posture
- status: accepted
- settled-by: choice
- choice: Uniform flow across all subagent types (`explore`, `shell`, `custom`) using `--dangerously-skip-permissions` (matching `tstack` `agent-cli.ts:28`); Pi CLI spawns normal `agy -p --output-format stream-json --dangerously-skip-permissions [--model <m>] [--effort <e>] [--conversation <id>]` plugged into `extensions/subagents.ts` (`BackgroundJobRegistry`, `DurableJobStore`, optional Herdr mirror), and Pi Roam Rex spawns `agy --dangerously-skip-permissions [--model <m>] [--effort <e>] --add-dir <hooksDir>`. Explicit `agy` deny rules in `~/.gemini/antigravity-cli/settings.json` still apply; Rex still surfaces `needs_you` if `agy` ever pauses.
- rationale: Human chose one simple uniform flow without branching permission logic between `explore` and `shell`; aligns with Google Antigravity ToS (`GROUND-010`) and user's existing `tstack` + `agy` setup.
- evidence: GROUND-006, GROUND-009, GROUND-010

### D4 — Pi Roam Rex lifecycle: reply delivery, `pi_tell_main` dedupe, follow-up/stop, and crash/restart recovery
- status: accepted
- settled-by: choice
- choice: Option A — `Stop` hook owns reply capture via persisted `~/.pi-agent-launcher/hooks/<id>/reply.json` (`turn`, `text`, `delivered: false`) + bridge ping, reconciled by `AgentWatch`'s existing 1.5s loop even if Rex is down or Pi restarted; `pi_tell_main` marks the turn delivered so `Stop` skips it (at-most-once per turn); `rex_agents__send` only types into `idle`/`done` tabs and refuses cleanly if `working` or `needs_you`; `rex_agents__stop` closes the Rex terminal and drops any late reply.
- rationale: Simplest crash-proof design reusing `AgentWatch`'s existing loop and per-terminal hooks directory. Model check confirmed `reconcilePendingReply` must run purely off disk on Pi Roam's server without gating on Rex being up so a Rex crash never strands a finished reply.
- evidence: GROUND-001, GROUND-002, GROUND-003, GROUND-007, GROUND-012

### D5 — Model picker & workspace folder behavior
- status: accepted
- settled-by: choice
- choice: Individual Antigravity models with thinking level (`antigravity/gemini-4-neon`, `antigravity/gemini-helium`, `antigravity/gemini-4-carbon`, `antigravity/gemini-4-hydrogen`, mapped to `agy --model` + `--effort` levels `low|medium|high|xhigh`) selectable in Pi Roam Settings (`Subagents' default model`) and Pi CLI `/subagents`; concurrent subagents default to the session's current folder with an optional `folder`/`cwd` override, matching built-in subagents today.
- rationale: User wants individual model + thinking level adjustment in the picker and identical folder behavior to built-in subagents today.
- evidence: GROUND-005, GROUND-006, GROUND-009, GROUND-011

### D6 — Deterministic DST seams (clock, IDs, fault-injectable Rex/CLI/FS/bridge ports)
- status: accepted
- settled-by: invisible
- default: invisible
- choice: Inject `clock` (monotonic/epoch ms), `idGen` (turn/block/job IDs), `rexPort` (open/send/close/crash/restart), `bridgePort` (HTTP ping success/timeout/drop), `cliSpawnPort` (NDJSON stream / premature exit / abort), and real temp-dir FS for `reply.json` + `DurableJobStore` (strict handle close + temp-dir cleanup in `afterEach`).
- rationale: Required by `Verification profile: model+dst` for deterministic seeded DST sweeps and `--trace --require-effects` conformance without changing any user-visible contract.
- evidence: GROUND-006, GROUND-012

Size check: open=0 closed=6 waits=[] deliveries=2 modules=3 contract=y trend=-

## Invariants
- INV-001 (from D1): When Antigravity is the chosen subagent provider, Pi Roam never silently falls back to another provider | Harm: Work silently burns quota on the wrong model/account without telling the user | Model: invariants["INV-001"]
- INV-002 (from D2): A turn reply is never captured or delivered while an `agy` background command is still running | Harm: Main agent receives a premature incomplete reply before background commands finish | Model: invariants["INV-002"]
- INV-003 (from D4): Each completed turn delivers at most one reply to the main agent (deduped across Stop hook and `pi_tell_main`) | Harm: Duplicate wakes from Stop hook + `pi_tell_main` cause redundant or conflicting main-agent turns | Model: invariants["INV-003"]
- INV-004 (from D4): Follow-up text is never typed into a Rex terminal while `agy` is `working` or `needs_you` | Harm: Follow-up prompt corrupts an active turn or accidentally answers a permission dialog | Model: invariants["INV-004"]
- INV-005 (from D4): Delivered turn count is monotonically non-decreasing and increments by at most 1 per step | Harm: A state overwrite loses delivery history or skips a turn | Model: stepProperties["INV-005"]
- PRG-001 (from D4): A captured `reply.json` for a non-stopped subagent is eventually delivered by `AgentWatch` even after a mid-delivery crash or Rex outage | Harm: Captured reply is orphaned on disk and main agent waits forever | Model: progress["PRG-001"]

Final model check: PASS (states=341 edges=1651 maxDepth=12 invariants=5 progress=1 violations=0 stuck=0 deadlocks=0 truncated=n mutants=6/6 killed 119ms)
Model sha256: 397ddad82cefa53bd29593a00a810b21dda5a47982f389aaee98898e0763c86a

## Edges
- **Callers and consumers**: Pi Roam Settings (`pi-roam/subagent-default/setting-row.tsx`), Pi Roam Usage (`pi-roam/usage`), Pi CLI `/account` (`extensions/account.ts`) + `/subagents` (`extensions/subagents.ts`), and Pi Roam Rex sidebar/tabs (`pi-roam/agent-launcher/rail-agents.tsx`, `rex-view.tsx`) — all read/write `~/.pi/agent/agents/models.json` or watch `RunningAgents`.
- **Workload**: Matches built-in subagents today — main agent chooses concurrency (Pi CLI keeps `MAX_BACKGROUND_SUBAGENTS = 6`, Pi Roam uncapped, typical 2–4 parallel Antigravity runs sharing account quota).
- **Setup and rollout**: Single local Windows PC running Pi Roam (`npm run deploy` + Apply) + Pi CLI (`F:\MyWork\my-pi`), local Rex server (`Pi agents` session), installed `agy` CLI (`toolPermission: "always-proceed"`). `pi-roam/agent-launcher` is clear of concurrent edits from other agents.
