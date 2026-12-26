## [0.2.0]

### Changed

- Agents run in Rex terminals (the Rex server on Pi's computer) instead of Pi's: they outlive Pi, show in the Rex app
  and on the phone, and come back after a restart where Rex has a resume rule for them.
- Screens for the agents' states are read through Rex, not through a private registry of Pi's terminals plugin.

### Added

- Every agent tells its state through its own hooks, as tstack does, with no tool call of the model's: Antigravity (`--add-dir` a per-terminal folder with `.agents/hooks.json`), Claude Code (`--settings`; a permission prompt is "needs you"), Codex (`-c hooks…`, one shared wrapper so it trusts it once) and Pi CLI (its extension's `agent_start` / `agent_settled`).

### Fixed

- Codex comes back after Rex restarts too, in its own session (Rex had no way to: nothing in its command line says which): its hooks tell the launcher its session id, and the launcher starts it again as its launch line plus `resume <id>`. Claude Code tells Rex itself (OSC 7577), and Rex restores it with its flags.
- Each Antigravity comes back with its own conversation after Rex restarts (Rex brought every one back as the latest, `agy --continue`, and without its hooks): agy's hooks tell the launcher its conversation, and once Rex has restarted the launcher starts each again as `agy --conversation <id> --add-dir <hooks>`, the conversation it is in now, also after /new or /clear inside. Needs `--add-dir` left out of init.lua's agy resume rules (see README).
- A terminal shown in Pi draws its last screen at once, dimmed, while it connects (kept in memory and in ~/.pi-agent-launcher/screens/, gone with the terminal; week-old files pruned), and connects without waiting for its fonts.
- A terminal shown in Pi opens faster and stays connected while hidden: switching to another project or session and back shows it at once (kept 10 minutes, up to 6), where it said "Connecting to Rex" each time; a new view starts its two Rex connections at once.
- A terminal shown in Pi stays dark when Rex runs a light theme (Rex follows Windows light mode): Rex's colors are taken only when they are dark, so agents drawn for a dark ground aren't left on white.
- Copy and paste in a terminal shown in Pi, as Windows Terminal does: Ctrl+C copies the selection (and is still the interrupt with none), Ctrl+Shift+C copies, Ctrl+V pastes, a right click copies the selection or pastes. Shift+drag selects while an agent takes the mouse.
- An agent telling its state still shows "needs you" when its screen asks for an approval mid-turn, and working again after.

### Added (earlier)

- `pi_read_chat` on the bridge: an agent reads its session's newest messages as plain text (its own session only).
- Pi CLI (through an extension, `-e pi-mcp.mjs`) and Antigravity (one kept entry in `~/.gemini/config/mcp_config.json`) start connected to the bridge too.
- A session's main agent and its Rex terminals' agents talk: `rex_agents__list` and `rex_agents__send` for the main agent, `pi_tell_main` on the bridge for the others.
- A bridge to Pi for the agents it starts: an MCP server at `/x/tp.agent-launcher/mcp` with `pi_status` (working, needs you, done), which sets the agent's state in the sidebar past what its screen shows. Each terminal gets a key of its own in `~/.pi-agent-launcher/keys`, reached through a stdio shim (`pi-bridge.mjs`); Claude Code and Codex are started connected to it. The key is never typed or shown.
- Rex terminal in a chat's "+" menu: a new tab asks what to start and becomes that terminal. Sidebar rows (shells too) have a right-click menu: Show, End.
- Symbols Nerd Font Mono (Nerd Fonts 3.5.1, MIT) shipped with the plugin, so programs' icons draw in the page's terminals
  without a font installed.

## [0.1.0]

### Added

- Agents under the chat field and New agent… in the sidebar: a terminal agent in a session or a project, new or going
  on with its last conversation, in a tab beside the chat.
- What each agent is doing, under its session in the sidebar: working, needs you, done, idle.
