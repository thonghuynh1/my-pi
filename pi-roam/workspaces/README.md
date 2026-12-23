# Workspaces

Groups projects and sessions into workspaces such as Home and Work, and shows what a workspace adds at the top of the
Coding app's sidebar while you are in it.

## What it adds

- **Workspace:** a group of projects and sessions. **New ⋯ → New workspace…** makes one (the pencil names it). All of
  them stay in the sidebar; drag a project or session into one,
  or out to the box that shows below; **Move…** in its menu does the same. A move that would take something away, such
  as people's access, asks first.
- **GitHub pull requests:** those waiting for your review, then your own, with failed or running checks, drafts and
  approvals. They show while you are in the workspace, one of its projects or one of its sessions, and nowhere else.
  Tick them when you make a workspace, or add them later in its Settings; there you can also limit them to one
  organisation or user, or remove them.

## Rules

- They are the pull requests of the account `gh` is signed in to on Pi's machine; Pi keeps no token. Everyone who may
  see the workspace sees them, so only an Admin can add them.
- They are read again every two minutes while the page is seen, or with the refresh button.

## Another section

Pull requests are a thing kind (`contract.ts`) and a sidebar section that draws only where one applies
(`pulls-section.tsx`). Another section is the same pair again.

## Change it

Needs Node 26.15.1 or newer (Pi's own is under `%LOCALAPPDATA%\Pi\install\pi-roam\<build>\node\bin`).

```sh
npm install --ignore-scripts
npx tsc -p . && npx biome check . && npm test
npm run preview    # a throwaway Pi with sample workspaces and a made-up GitHub; screenshots in shots/
npm run deploy     # copies the plugin into Pi's plugin folder; then Apply on the Plugins page
```

Workspaces are stored under this plugin's name: turning it off leaves them without their look until it is on again.
