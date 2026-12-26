# Subagent default model

`tp.subagent-default`: a subagent started without a model runs on the default one, the same setting as the pi CLI's:
`subagents.default` in `~/.pi/agent/agents/models.json`, as `provider/model:thinking` (`openai-codex/gpt-6.2-sol:medium`).
Read at each spawn, so a change needs no restart.
**Settings → This Pi → Subagents' default model** changes it for both (the Pi's owners only). The subagents themselves are Pi's own.

- A model the agent names (because you asked) is used as named; `model: null` is the main agent's own.
- The provider is found by its kind (`openai-codex`: of several OpenAI Codex logins the one chosen, `subagents.login`, else the nearest) or, for a compatible endpoint, by its
  name (`llama-cpp`). Where the session has none, the spawn is refused with why, never run on another model unsaid.
- When the default model's account reaches its usage limit, the main agent moves the subagent to its own model, where it
  goes on with its transcript, and tells you. It is a rule in the main agent's prompt (`core/rule.ts`), so it helps only
  while the main agent's model is on another account.

`core/` is shared with the pi CLI's extensions (`../../extensions/subagents.ts`, `lib/codex-accounts.ts`): it imports only
Node and itself. Develop as `../background-jobs`.
