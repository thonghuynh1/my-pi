# My Reflex (Turn-0 memory recall)

Runs local `aiNho` Turn-0 memory recall on main Pi Roam conversations via the shared `~/.agent-memory/reflex/turn0-core.mjs` core (`harness: "pi-roam"`).

- Controlled by `~/.agent-memory/reflex-mode.txt` (`off`, `observe`, or `inject`).
- Runs once per main conversation before the first model request, never on subagents.
- Fails open if `~/.agent-memory/reflex/turn0-core.mjs` is missing.
