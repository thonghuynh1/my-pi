PLAN READY
Plan sha256: 4daf5c8fbe95151d93e029e276ec670fc30291e8eaedba2f4664d817abe63723

## Plan gate

Reviewed `F:/MyWork/my-pi/.scratch/rex-antigravity-subagent/plan.md` against `brief.md`, `ledger.md`, `grounding.md`, `AGENTS.md`, `GLOSSARY.md`, `model/model.mjs` + `model/mutants.mjs` (confirmed `Model sha256: 397ddad82cefa53bd29593a00a810b21dda5a47982f389aaee98898e0763c86a`), and the real code in `F:/MyWork/my-pi`.

### Deterministic seam fast-path (`seam-packet`)
- `seam-packet PASS: 0 fail(s), 6 uncertain (paths=21 env=5 symbols=42)`
- Inspected all 6 `UNCERTAIN` hits against real files:
  - `MAX_BACKGROUND_SUBAGENTS` (`extensions/lib/subagent-background.ts:16`): exported TS constant, not an env var (benign).
  - `openHerdrMirror` (`extensions/lib/subagent-herdr-mirror.ts:76-137`): `SubagentMirror` surface (`text`/`tool`/`toolEnd`/`finish`) matches `runAgySubagent` streaming plan (benign).
  - `DurableJobStore` (`extensions/lib/durable-jobs.ts:4`, `pi-roam/background-jobs/core/jobs.ts`): re-export + separate shell-job consumer (benign).
  - `BackgroundJob` (`extensions/background-jobs.ts`, `pi-roam/background-jobs/core/jobs.ts`, `tools.ts`): separate shell-job type, distinct from `extensions/lib/subagent-background.ts` (benign).
  - `toolCalls` and `readFile`: generic field/callback names in unrelated files (benign).

### Findings

### F-001 - Pi CLI model picker is `/subagents-model` (not `/subagents`) and `SubagentModelChoicePicker` skips thinking levels for non-registry models ❌
- Plan says: "can be chosen in Pi Roam Settings (`Subagents' default model`) and Pi CLI `/subagents`" (R1, Summary); "expose individual `antigravity/<model>` entries in `/subagents`" and "(1) `/subagents` `buildModelSelectItems` including all 4 `antigravity/*` models" (Step `pi-cli-agy-runner`).
- Code says: `extensions/subagents.ts` -> `/subagents` command (`:2882-2898`) only lists custom markdown subagents. The TUI model picker is `/subagents-model` (`:2900-2968`), which calls `buildModelSelectItems(availableModels, ctx)` (`:2923`) and passes `modelsById` (`:2924`, built only from `ctx.modelRegistry.getAvailable()`) into `SubagentModelChoicePicker` (`:919-969`). In `SubagentModelChoicePicker` (`:934-938`), `const model = modelsById.get(value); if (!model?.reasoning) { done(value); return; }` immediately exits without showing the thinking-level submenu whenever `value` is not in `modelsById`.
- Why it matters: Updating only `buildModelSelectItems` under the wrong command name leaves `modelsById.get("antigravity/<model>") === undefined`, making thinking-level selection (`low|medium|high|xhigh`) impossible in Pi CLI and failing R1.
- Kind: fact-fix

### F-002 - Step `pi-cli-agy-runner` runs `npx vitest run`, but `my-pi` uses `node:test` and does not install `vitest` ❌
- Plan says: "Run `npx vitest run extensions/__tests__/subagents-antigravity.test.ts`" and "Run `npx vitest run extensions/__tests__/subagents-antigravity.test.ts extensions/__tests__/subagents-defaults.test.ts extensions/__tests__/subagents-durable.test.ts extensions/__tests__/codex-accounts.test.ts`" (Step `pi-cli-agy-runner`).
- Code says: `package.json:1-58` has no `vitest` dependency. `extensions/__tests__/subagents-defaults.test.ts:14`, `extensions/__tests__/subagents-durable.test.ts:1`, and `extensions/__tests__/codex-accounts.test.ts:5` all use `import { test } from "node:test"` and run via `node --test` (verified: `node --test F:/MyWork/my-pi/extensions/__tests__/codex-accounts.test.ts` passed 8/8 in 503ms).
- Why it matters: The planned Step verification commands cannot execute in this repo.
- Kind: fact-fix

### F-003 - `extensions/subagents.ts` `launchBackgroundSubagent`, `runSubagent`, and `subagent_followup` resolve against `ctx.modelRegistry` and `sessionFilePath`, silently falling back or throwing on `antigravity/*` ❌
- Plan says: "wire Antigravity provider detection + `buildModelSelectItems` + `runAgySubagent` + `--conversation` follow-up reuse into `extensions/subagents.ts` and `extensions/lib/subagent-background.ts`" and "optional `agyConversationId?: string` on `StoredBackgroundJob` / `BackgroundJob` so follow-up calls resume the exact `agy` conversation via `--conversation <id>`" (Step `pi-cli-agy-runner`, R9).
- Code says:
  - `extensions/subagents.ts` -> `launchBackgroundSubagent` (`:2257-2269`): calls `selectSubagentModel(modelPreference.model, ctx.model, ctx.modelRegistry)` BEFORE `runSubagent`; because `antigravity/*` is not in `ctx.modelRegistry`, `selectSubagentModel` returns `{ model: ctx.model, usedFallback: true }`, overwriting `executionConfig.model` and `resumeParams.model` with the parent model!
  - `extensions/subagents.ts` -> `runSubagent` (`:1545-1555`): requires `selectedModel` from `ctx.modelRegistry` and throws if absent before executing the child.
  - `extensions/subagents.ts` -> `subagent_followup` (`:2695-2723`): requires `previous.sessionFilePath` (`:2697`), `isReusableChild(previous.reuse)` (`:2697`), `ctx.modelRegistry` + `hasConfiguredAuth(model)` (`:2709-2710`), `childContextPolicy(model.contextWindow)` (`:2712`), and `fs.statSync(previous.sessionFilePath).size` (`:2714`). Every one of these fails for an `agy -p` child unless explicitly branched on `isAntigravityModelRef` / `previous.agyConversationId`.
- Why it matters: Without explicit Antigravity short-circuits in `launchBackgroundSubagent`, `runSubagent`, and `subagent_followup` (plus tests with an active parent model and a follow-up call), Pi CLI either silently falls back to the parent model or throws on `subagent_followup`, breaking R9.
- Kind: fact-fix

### F-004 - `AgentWatch` loses `agent.name` across Pi Roam restart and lacks `ServerRuntime`, breaking `PRG-001` off-disk reconciliation while Rex is down ❌
- Plan says: "`AgentWatch`'s 1.5s loop reconciles undelivered `reply.json` off disk independent of Rex availability — even after a bridge drop or Pi/Rex restart" (R8 / PRG-001); "`LaunchedStore`: add a `Subagents` table (`terminal: RexTerminal`, `turn: number`, `deliveredTurn: number`, `stopped: bool`)" (Database changes).
- Code says:
  - `pi-roam/agent-launcher/store.ts:40-44` (`Kept`): stores only `{ terminal, session }`, not `name`.
  - `pi-roam/agent-launcher/watch.ts:88,100,127,144,187-189,224`: on startup, `watch.ts:188-189` calls `add(session, terminal, shells.has(terminal))` with `name = ""`. `agent.name` is only populated inside `look()` (`:144`) AFTER `link.list()` succeeds; while Rex is down, `look()` returns early at `:127` (`if (rows === undefined) return;`) and `agent.name` stays `""`.
  - `pi-roam/agent-launcher/bridge.ts:163-173`: delivery via `SessionControl.send` requires `name` for `toMain(name, text)` and `author: { kind: "plugin", plugin, name }`.
  - `pi-roam/agent-launcher/watch.ts:67`: `serveWatch(host, link)` does not currently read `self.registry(ServerRuntime)` (unlike `bridge.ts:151`), which is needed to invoke `SessionControl.send` from `AgentWatch`.
- Why it matters: After a Pi Roam restart while Rex is unavailable, `AgentWatch` either delivers with an empty `name` (producing broken `rex_agents__send to ""` hints) or cannot deliver at all until Rex returns, violating `PRG-001`.
- Kind: fact-fix (add `name: str()` to the `Subagents` table so `AgentWatch` hydrates subagent names on startup, read `ServerRuntime` in `serveWatch`, and run `reconcilePendingReply` before the `link.list()` early return).

### F-005 - `bridge-shim.ts` standalone JS boundary, `reply.json.turn` provenance, and premature-`Stop` `pi_status("done")` suppression are underspecified ❌
- Plan says: "Disk outbox `~/.pi-agent-launcher/hooks/<id>/reply.json`: `{ turn: number, conversationId?: string, text: string, error?: string, delivered: boolean }`" (Database changes); "Create `pi-roam/agent-launcher/core/agy-transcript.ts`, `pi-roam/agent-launcher/core/reply-outbox.ts`, `pi-roam/agent-launcher/core/subagent-lifecycle.ts`, and wire them into `bridge-shim.ts` (read `transcriptPath`, skip bg tasks, write `reply.json` atomically, ping bridge)" (Step `pi-roam-rex-subagent`, R4, R8).
- Code says:
  - `pi-roam/agent-launcher/bridge-shim.ts:1-6` and `bridge-files.ts:24-28`: `SHIM_SOURCE` is written to `~/.pi-agent-launcher/pi-bridge.mjs` as a standalone plain-Node `.mjs` script with no package/TS imports; it cannot import `.ts` files from `pi-roam/agent-launcher/core/`.
  - `F:/MyWork/tstack/app/modules/worker-runner/lib/adapters.ts:138-159`: `agy`'s `Stop` hook stdin payload contains only `{ conversationId, transcriptPath, error }` — no `turn` number. Because `pi-bridge.mjs` runs out-of-process without SQLite access and must persist `reply.json` even when the bridge/Pi Roam is unreachable (`PRG-001`), the plan does not specify where `pi-bridge.mjs` gets `turn: number` so it stays aligned with `Subagents.turn` across `start`, `send`, `pi_tell_main`, and restarts.
  - `pi-roam/agent-launcher/bridge-shim.ts:52-75`: on `Stop`, `hook()` currently posts `pi_status({ state: "done" })` unconditionally; if a premature `Stop` (`skipBg === true`, `INV-002`) still posts `pi_status("done")`, `Track.state` transitions to `"done"` and `rex_agents__send` (`INV-004`) will type into Rex while `agy` is still running a background task.
- Why it matters: Leaves an open producer/consumer contract on `reply.json.turn` (`INV-003`/`INV-005`), an impossible `.ts` import from `~/.pi-agent-launcher/pi-bridge.mjs`, and a latent `INV-002`/`INV-004` race on premature `Stop`.
- Kind: fact-fix (specify: (1) `server.ts` writes atomic `hooks/<id>/turn.json` (`{ turn }`) on `start` (`turn: 1`) and `send` (`turn: N+1`) so `pi-bridge.mjs` reads `turn.json` offline when writing `reply.json`; (2) `writeShim()` emits plain-JS shim/helper code usable from `~/.pi-agent-launcher/` with unit tests verifying parity with `core/agy-transcript.ts` & `core/reply-outbox.ts`; (3) when `skipBg` is true on `Stop`, `pi-bridge.mjs` skips BOTH `reply.json` write AND `pi_status("done")` so tab state remains `working`).

### F-006 - `SessionAgents.start` initial `task` delivery conflicts with `resumeLineOf` (`resume.ts`), 8000-char shell quoting, and missing default-folder resolution ❌
- Plan says: `SessionAgents` adds `start(obj({ name, folder, model, thinking, task: str({ min: 1, max: 8000 }) }))` defaulting to the session folder (R2, Step `pi-roam-rex-subagent`), and "Rex-restart resume ... continue working with no regressions" (R10). `resume.ts` is not listed in `Files:`.
- Code says:
  - `pi-roam/agent-launcher/server.ts:83-94` stores the full launched command in `watch.line({ terminal, line: typed })`, and `pi-roam/agent-launcher/resume.ts:31-36` (`resumeLineOf`) replays `${launched.trim()} --conversation ${conversation}` on Rex restart. If `launched` includes `-i <task>`, every Rex restart re-executes the initial task on top of the resumed conversation.
  - `pi-roam/agent-launcher/bridge.ts:213` (`quoted`) rejects strings containing `'` and `pi-roam/agent-launcher/rex-link.ts:144-160` (`#typeWhenQuiet`) pastes the command directly into the shell, where multiline/quoted 8000-char prompts break shell parsing.
  - `pi-roam/agent-launcher/server.ts:127-146` (`SessionAgents`) does not currently read the session's folder (unlike web `launching.tsx:41` which uses `useConversationLocation`), so `SessionAgents.start` must resolve default `folder` (from worker `SessionSettings` or server `AgentKind`) and return `{ started: false, why }` when the session's location is `null`.
- Why it matters: Unspecified initial-prompt handoff will either break on multiline/quoted tasks up to 8000 chars or cause `resumeLineOf` to replay the initial task on Rex restart (breaking R10 and `model.mjs` `rexRecover`).
- Kind: fact-fix (specify that `watch.line` stores only the clean base `agy --dangerously-skip-permissions [--model ...] [--effort ...] --add-dir '<hooks>'` command for `resumeLineOf`, while `SessionAgents.start` delivers the initial `task` separately via `hooks/<id>/prompt.txt` or `link.send` once `agy` is up, and resolves omitted `folder` from the session's location, returning `{ started: false, why }` if none).

### F-007 - Pi Roam `ModelPicker` exposes all 7 `THINKING_LEVELS`, whereas `antigravityLaunchArgs` only handles 4 and `agy --effort` rejects `off`/`minimal` ❌
- Plan says: `ANTIGRAVITY_MODELS` lists `efforts: readonly ("low" | "medium" | "high" | "xhigh")[]` and `setting-row.tsx` appends synthetic Antigravity rows to `ModelPicker` (R1, D5, Step `pi-roam-rex-subagent`).
- Code says:
  - `pi-roam/subagent-default/node_modules/@earendil-works/pi-roam/plugins/providers/model-picker.tsx:699-705` (`PickLevel`): always renders all 7 `THINKING_LEVELS` (`off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`) when `model.reasoning === true`; `ProviderRows` (`dist/plugins/providers/contract.d.ts:1515-1532`) has no per-model efforts allowlist.
  - Live `agy --help`: `--effort` accepts `(none|low|medium|high|xhigh|max)` — passing `--effort off` or `--effort minimal` fails at launch.
- Why it matters: Selecting `off`, `minimal`, or `max` in Pi Roam Settings will persist `antigravity/<model>:off` (etc.) to `models.json` and fail `agy` startup unless `antigravityLaunchArgs` normalizes all 7 `THINKING_LEVELS` deterministically.
- Kind: fact-fix (define and test the full 7-level mapping in `antigravityLaunchArgs`, e.g., `off -> none`, `minimal -> low`, `low|medium|high|xhigh|max -> same`).

### F-008 - `pi-roam/agent-launcher/tsconfig.json` excludes `core/*.ts`, standalone `deploy.mjs` cannot resolve cross-plugin relative imports, and unscoped `biome check` fails on pre-existing errors ❌
- Plan says: "Shared `core/` modules inside `pi-roam/` import only Node built-ins and themselves so both Pi Roam plugins and Pi CLI extensions share them directly" (Global constraints); creates `pi-roam/agent-launcher/core/*.ts` and runs `npx --prefix pi-roam/agent-launcher tsc -p pi-roam/agent-launcher` and `npx --prefix pi-roam/agent-launcher biome check pi-roam/agent-launcher` (Step `pi-roam-rex-subagent`).
- Code says:
  - `pi-roam/agent-launcher/tsconfig.json:3`: `"include": ["*.ts", "*.tsx", "test/**/*"]` omits `"core/*.ts"` (unlike `pi-roam/subagent-default/tsconfig.json:3` and `pi-roam/usage/tsconfig.json:3`).
  - `pi-roam/agent-launcher/dev/deploy.mjs:10-16` copies ONLY `pi-roam/agent-launcher/` into the target plugins folder, and `pi-roam/agent-launcher/plugin.json:7` does not require `tp.subagent-default`. Relative imports from `pi-roam/agent-launcher/` into `../subagent-default/core/` break when `agent-launcher` is deployed or tested standalone (compare `pi-roam/usage/contract.ts:99-102`, which keeps plugin internals self-contained).
  - Running `npx --prefix pi-roam/agent-launcher biome check pi-roam/agent-launcher` today fails with 21 pre-existing errors and 3 warnings in untouched files (`launching.tsx`, `new-rex.tsx`, `attach.ts`, `test/clipboard.test.ts`, etc.).
- Why it matters: `tsc` won't cover `agent-launcher/core/*.ts`, cross-plugin relative imports risk breaking standalone plugin deploy/`testServer`, and the planned unscoped `biome check` will fail on untouched files.
- Kind: fact-fix (add `pi-roam/agent-launcher/tsconfig.json` to `Files:` with `"core/*.ts"`, keep `agent-launcher` free of `../subagent-default/` relative imports or explicitly co-deploy both plugins in integration tests, and scope `biome check` in Step 1 to the touched/added files).

### F-009 - Model-to-plan parity gap: `model.mjs` `sendFollowUp` requires `!replyReady && replyDelivered === turn`, omitted from `plan.md` R6 / `SessionAgents.send` ❌
- Plan says: "`rex_agents__send` types a follow-up into Rex only when the tab state is `idle` or `done` and returns `{ sent: false, why }` when `working` or `needs`" (R6, Step `pi-roam-rex-subagent`).
- Code says: `.scratch/rex-antigravity-subagent/model/model.mjs:103-110` (`sendFollowUp`): `guard: (s) => s.status === "idle" && !s.replyReady && s.replyDelivered === s.turn && s.turn < s.maxTurns && s.rexUp`.
- Why it matters: If `rex_agents__send` runs during the up-to-1.5s window while an undelivered `reply.json` for turn `N` is still on disk, advancing `turn` to `N+1` and typing a follow-up drops or misattributes turn `N`'s reply, breaking `INV-003`/`INV-005` and diverging from the verified model.
- Kind: fact-fix (require `SessionAgents.send` on subagent terminals to either flush/reconcile any pending `reply.json` first or refuse with `{ sent: false, why }` while `reply.json` for the current turn is undelivered, matching `model.mjs:106`).

### F-010 - Local Node version (`v26.3.0`) causes `pi-roam plugin check .` inside `subagent-default` `npm run check` to fail ⚠️
- Plan says: "Run `npm --prefix pi-roam/subagent-default test` and `npm --prefix pi-roam/subagent-default run check`. Expected: all tests, typecheck, and biome checks pass." (Step `pi-roam-rex-subagent`).
- Code says: `pi-roam/subagent-default/package.json:18` runs `tsc -p . && biome check --error-on-warnings . && pi-roam plugin check .`. Verified live: `tsc -p .` and `biome check --error-on-warnings .` pass on `pi-roam/subagent-default`, then `pi-roam plugin check .` exits 1 with `pi-roam: needs Node 26.15.1 or newer; this is Node 26.3.0`.
- Why it matters: Running `npm --prefix pi-roam/subagent-default run check` under this machine's PATH `node` (`v26.3.0`) fails on the `pi-roam` engine check even when code is clean; implementer should either run with Node >=26.15.1 or run `tsc` + `biome` directly as in `agent-launcher`.
- Kind: fact-fix (warning / verification command note)


### Author fact-fix log (Round 1)
Applied all 10 findings (`F-001` through `F-010`) in `plan.md`:
- `F-001`: Fixed command name to `/subagents-model` and wired synthetic `antigravity/*` (`reasoning: true`) into `modelsById` for `SubagentModelChoicePicker`.
- `F-002`: Replaced `npx vitest run` with `node --test`.
- `F-003`: Added explicit `isAntigravityModelRef` short-circuits in `launchBackgroundSubagent`, `runSubagent`, and `subagent_followup` (via `agyConversationId` without `sessionFilePath`) plus tests with an active parent model.
- `F-004`: Added `name: str()` to `Subagents` table in `store.ts`, `ServerRuntime` in `serveWatch`, and disk reconciliation before `link.list()` early return.
- `F-005`: Added atomic `hooks/<id>/turn.json` written by `server.ts`, standalone plain-JS shim logic in `bridge-shim.ts` with parity tests against `core/`, and skipping `pi_status("done")` when `skipBg` is true.
- `F-006`: Kept `watch.line` strictly to clean base command (no `-i <task>` so `resumeLineOf` never replays task), delivered initial task via `link.send` after `agy` starts, and specified omitted-folder resolution + `{ started: false, why }` when session location is `null`.
- `F-007`: Defined 7-level `normalizeAgyEffort` (`off -> none`, `minimal -> low`, `low|medium|high|xhigh|max -> same`).
- `F-008`: Added `pi-roam/agent-launcher/tsconfig.json` (`core/*.ts`), kept `agent-launcher` self-contained (`core/agy-args.ts`, zero `../subagent-default/` imports), and scoped `biome check` to touched/added files.
- `F-009`: Aligned R6 and `SessionAgents.send` with `model.mjs:106` (`!replyReady && deliveredTurn === turn`).
- `F-010`: Switched `subagent-default` check command to direct `tsc` + `biome check --error-on-warnings` so local Node `v26.3.0` does not fail on `pi-roam plugin check`.

## Plan gate (rerun 1)

Plan sha256: 4daf5c8fbe95151d93e029e276ec670fc30291e8eaedba2f4664d817abe63723

- `seam-packet PASS: 0 fail(s), 7 uncertain (paths=28 env=6 symbols=60)` — new `UNCERTAIN` hit `modelRegistry` refers to `ExtensionContext.modelRegistry` (benign).
- `lint-plan --mode gate --print-hash`: `PASS: 0 error(s), 0 warning(s)`.
- Prior findings verified against updated `plan.md` and real codebase with zero regressions:
  - `F-001` — **closed** (`/subagents-model` + synthetic `antigravity/*` `reasoning: true` entries in `modelsById` for `SubagentModelChoicePicker`).
  - `F-002` — **closed** (`node --test` replaces `npx vitest run`).
  - `F-003` — **closed** (`isAntigravityModelRef` short-circuits in `launchBackgroundSubagent`, `runSubagent`, and `subagent_followup` via `agyConversationId` without `sessionFilePath`, tested with an active parent model).
  - `F-004` — **closed** (`Subagents` table persists `name: str()`, `serveWatch` reads `ServerRuntime`, disk reconciliation runs before `link.list()` early return).
  - `F-005` — **closed** (`hooks/<id>/turn.json` atomic turn marker, standalone plain-JS `SHIM_SOURCE` with parity tests, and `pi_status("done")` suppressed when `skipBg` is true).
  - `F-006` — **closed** (`watch.line` keeps clean base command for `resumeLineOf`, initial task delivered via `link.send` after `agy` starts, default folder resolved with `{ started: false, why }` when `location: null`).
  - `F-007` — **closed** (`normalizeAgyEffort` maps all 7 Pi thinking levels to `agy --effort`).
  - `F-008` — **closed** (`pi-roam/agent-launcher/tsconfig.json` includes `core/*.ts`, self-contained `core/agy-args.ts` removes cross-plugin relative imports, `biome check` scoped to touched/added files).
  - `F-009` — **closed** (R6 and `SessionAgents.send` refuse when `deliveredTurn < turn` / pending `reply.json`, matching `model.mjs:106`).
  - `F-010` — **closed** (`subagent-default` verification runs direct `tsc` + `biome check --error-on-warnings` compatible with local Node `v26.3.0`).
