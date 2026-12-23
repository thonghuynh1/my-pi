# Agent launcher

Starts a terminal agent installed on Pi's computer (Antigravity, Claude Code, Codex, OpenCode, Copilot and others) in a
Pi terminal of its own.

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
  its name) or **End**. The Terminals pane has them too.

## Another agent

A line in `agents.ts`: its name, its program and the command that continues its last conversation.

## How it works

The page opens the terminal with the Terminals plugin's own `open`, then types the command over the socket a terminal's
view uses, once the shell is quiet. That contract isn't public: `terminals.ts` writes it out as Pi Roam 1.10 and 1.11
declare it. Should an update change it, the launcher says it can't reach the terminals until that file follows.

A tab is the Terminals pane's own registered view at one terminal, its list hidden. Pi opens a new kind of tab in a
split right of the chat; the first agent's tab then joins the chat's row by the layout's own command, Move pane left.
Should that command go, the tab stays in the split.

The states come from the screens Pi's server keeps of every terminal, through a registry of the Terminals plugin's own
(`watch.ts`). Should an update change it, the agents run on and show no state.

## Change it

Needs Node 26.15.1 or newer (Pi's own is under `%LOCALAPPDATA%\Pi\install\pi-roam\<build>\node\bin`).

```sh
npm install --ignore-scripts
npx tsc -p . && npx biome check . && npm test
npm run preview    # a throwaway Pi with a stand-in for Antigravity; screenshots in shots/
npm run deploy     # copies the plugin into Pi's plugin folder; then Apply on the Plugins page
```
