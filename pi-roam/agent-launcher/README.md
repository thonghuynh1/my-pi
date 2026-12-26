# Agent launcher

Starts a terminal agent installed on Pi's computer (Antigravity, Claude Code, Codex, OpenCode, Copilot and others) in a
Rex terminal of its own, and adds **Rex terminal** to a chat's **+** menu. Needs the Rex server running on
Pi's computer (`rex server install --user` starts it at sign-in).

## What it adds

- **Agents**, under a session's chat field: pick an agent and it opens in a tab beside the chat's, in the folder the session
  works in, named after the agent ("Codex", then "Codex 2"). **Terminal** opens a plain shell the same way. Drag a tab
  to split it off; the next agents open where the others are.
- **New agent…** in the sidebar's right-click (⋯) menu. On a project it makes a session named after the agent, so it stands under the
  project; on a session it opens the agent there.
- **Continue last**: the agent goes on with its last conversation, where it has a command for that. Which one is last is
  the agent's own to say: some keep one per folder, others one for all.

- **What each is doing**, in the sidebar under its session: a spinner while it works, **Needs you** while it asks
  something, **Done** once it stopped and you haven't looked, a ring when idle. A click shows its tab. Those whose
  session is out of sight (a folded project) stand in **Agents** at the top while they work, ask or are done.

**Copy and paste** in a terminal shown in Pi works as in Windows Terminal: Ctrl+C copies the selection (with none it is the
agent's interrupt), Ctrl+Shift+C copies, Ctrl+V pastes, and a right click copies the selection or pastes. While an agent
takes the mouse (agy, Claude Code), hold Shift to select.

**After Rex restarts**, each Codex comes back in its own session the same way (its launch line plus `resume <id>`;
Claude Code tells Rex itself), and each Antigravity comes back with its own conversation: agy's hooks tell the launcher which one,
and the launcher starts it again as `agy --conversation <id> --add-dir <hooks>` (the conversation it is in now, also after a
new one was started inside with /new or /clear). In Rex's `init.lua`, neither agy resume rule may list `--add-dir`, so Rex
leaves these terminals to the launcher (its rules would bring back `agy --continue`, or the conversation agy started in).

## The bridge to Pi

The agents the launcher starts can use Pi through an MCP server, `/x/tp.agent-launcher/mcp` (Streamable HTTP, on
Pi's own address). Its tools: `pi_status` (`working`, `needs_you` or `done`: the agent's row in the sidebar shows it, and
from then on its screen only tells when it has left or waits on a person; the hooks below send it for them) `pi_read_chat` (the session's newest messages, the people's, the main agent's answers and the other agents', as plain
text, so an agent catches up before it acts) and `pi_tell_main` (below).

- Each terminal gets a key of its own, in `~/.pi-agent-launcher/keys/<block>.json` (with the bridge's address). Pi keeps
  only its hash; the file goes when the terminal does. The key is never typed: the command line names the terminal, not its key, so no key shows on screen. Plain shells get none.
- Agents reach the bridge through a stdio shim the server writes, `~/.pi-agent-launcher/pi-bridge.mjs`, run by Pi's own
  Node with the terminal's block (or `REX_BLOCK`). How each agent gets it:
  - **Claude Code:** `--mcp-config`, a file per terminal. **Codex:** `-c mcp_servers.pi…`.
  - **Pi CLI:** `-e ~/.pi-agent-launcher/pi-mcp.mjs --pi-roam-block <block>`: an extension adding the MCP server
    `pi_roam` for that run (Pi has no MCP config flag).
  - **Antigravity:** no per-run option exists, so the server keeps one entry, `pi_roam`, in `~/.gemini/config/mcp_config.json`
    (the shim with no block: it finds its terminal by `REX_BLOCK`). Only that entry is written, the file backed up to
    `mcp_config.json.before-pi-roam` before the first change. Outside Pi's terminals the shim is a server with no tools.
  - Another agent connects by hand with `<node> ~/.pi-agent-launcher/pi-bridge.mjs` as a stdio MCP server.
- Every agent's state comes from its own lifecycle (tstack's way), not from its model choosing to call `pi_status`: each
  runs the shim's hook mode, `pi-bridge.mjs hook <event> <block> <agent>`, which tells the bridge. Working when a turn
  starts, done when it settles; needs you when Claude Code asks for a permission, and for every agent when its screen shows
  an approval mid-turn. All per run: nothing goes in the project or in the agents' own settings.
  - **Antigravity:** `PreInvocation` / `Stop`, from `~/.pi-agent-launcher/hooks/<block>/.agents/hooks.json`, the folder given
    with `--add-dir`.
  - **Claude Code:** `UserPromptSubmit` / `Stop` / `Notification` (a permission or a question only), from `--settings`, a
    file per terminal.
  - **Codex:** `UserPromptSubmit` / `Stop`, from `-c hooks…`. Codex trusts a hook by its command, so its wrappers are one
    pair for every terminal (`~/.pi-agent-launcher/shared-hooks/`, the terminal read from `REX_BLOCK`): it asks once, "Trust
    all and continue", and never again (until Pi's Node moves).
  - **Pi CLI:** `agent_start` / `agent_settled`, from the same extension.
  - A hook answers its agent whatever happens, so a Pi away never holds a turn up; the files go with the terminal.
- The shim sends a key only to a Pi on this computer (a loopback address), and the server binds each terminal to its
  session and name before its command is typed.
- The same on every computer: paths come from the home folder and Pi's Node, worked out where it runs.

## Agents talking to each other

A session's main agent and the agents in its Rex terminals message each other:

- **Main → agent:** the main agent has the `rex_agents` tools: `rex_agents__list` (the session's agents and what each is
  doing) and `rex_agents__send` (a message typed into one, marked as coming from Pi's main agent). Only agents of its
  own session, and never a plain shell, which would run the message as a command.
- **Agent → main:** the bridge's `pi_tell_main` puts the agent's message in the session as input from it, by its name;
  the main agent reads it and takes a turn. The session is the terminal key's, never the call's.
- Both sides are told to answer only what needs a reply, so two agents don't acknowledge each other forever.

## Rules

- The states are read from the agents' screens every second and a half, on the server, also while no page is open;
  nothing is configured in any agent. `detect.ts` holds the signs: read from Antigravity 1.6, Claude Code 2.1 and Codex
  0.177 themselves, for the others from what Herdr looks for. An agent that words its screen anew shows as idle until
  they are brought up to date.
- Only an owner of the Pi sees the states. Only agents started by the launcher are followed, not those typed by hand.

- The list has the agents found on the PATH of Pi's server. One installed later shows once the server knows its folder
  (a restart of Pi, if the PATH changed). A session on another machine starts what is installed there.
- The agent runs with its own sign-in, model and permissions, as in any terminal. Its questions are answered in its tab:
  they don't reach the Inbox.
- Agents in one folder share its files. For work side by side, give each its own git worktree.
- Closing an agent's tab leaves it running: **Agents** lists those still running in the session, to **Show** again (click
  its name) or **End**. The Rex app has them too, in Rex's "Pi agents" session.
- **Rex terminal** (a chat's **+** menu, beside Pi's own Terminals): a new tab asks what to start (an agent, with Continue last where it has one, or a plain Terminal) in the session's folder, and becomes that live Rex terminal; as many as wanted. Each, a shell too, stands under its session in the sidebar, where a right click (or Shift+F10) offers **Show** and **End**. The view claims the terminal from the Rex app as it shows or is typed in, so programs draw at its size. Owners only.

## Another agent

A line in `agents.ts`: its name, its program and the command that continues its last conversation.

## How it works

The server holds one control connection to Rex (`rex-link.ts`), through `rex __internal dial-stdio`, the way the
`rex` program reaches its server as the same account. Opening an agent makes a window in Rex's "Pi agents" session
(made the first time), with a shell in the session's folder; the agent's command is typed once the shell is quiet.

A tab draws a terminal with xterm.js (`rex-view.tsx`) over the plugin's attach socket
(`attach.ts`, `/x/tp.agent-launcher/attach/<terminal>`): owners only, signed in by a single-use address. The socket
opens the terminal's Rex data stream (`stream.ts` reads it, as the Rex server documents at `GET /llms.txt`). The
stream starts with a snapshot in Ghostty's format, which xterm.js can't read, so the screen is drawn once from
`terminal.format` and the output follows. The tab's size goes to Rex, which applies it where no Rex app owns the
terminal.

The states come from each agent's screen, read through Rex every second and a half (`watch.ts`).

## Change it

Needs Node 26.15.1 or newer (Pi's own is under `%LOCALAPPDATA%\Pi\install\pi-roam\<build>\node\bin`).

```sh
npm install --ignore-scripts
npx tsc -p . && npx biome check . && npm test
npm run preview    # a throwaway Pi with a stand-in for Antigravity; screenshots in shots/
npm run deploy     # copies the plugin into Pi's plugin folder; then Apply on the Plugins page
```
