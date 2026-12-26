# Orca sidebar

Gives the Coding app's sidebar the Orca look from my-pi's Herdr layout: compact rows, project tiles,
Archive at the top and a footer with a session count.

## What it adds

- **Top:** the Pi mark (Home) with Collapse, New, Search, Inbox with its count, and **Archive**, which opens in place:
  click an entry to restore and open it, or its bin to delete it.
- **Rows:** a colour tile per project, and while it is folded its session and worktree counts and most urgent status.
  Open projects list their linked git worktrees below their sessions, with dirty/locked/missing indicators, one-click
  new session creation in a worktree, and safe worktree removal (which keeps git branches intact). Sessions show
  their time and status: a ring (idle), a spinner (working), or your theme's unread and failed colours, and **Needs you** while a
  request waits.
- **Foot:** Settings, the session count, a link to the first session that needs you, and the things switch (none,
  content, all).

Rows are Pi's own, so their menu, Pin, rename, drag and the phone's drawer work as before. The colours
are your theme's, light or dark. Turn the plugin off on the Plugins page for the stock sidebar.

## How it works

`web.tsx` adds header sections, a look for project rows and a replacement foot through the Coding app's extension
points. `sidebar.module.css` restyles the stock rows through their `data-coding-*` attributes. Those are not a promised
API: after a Pi Roam update that renames one, that part shows the stock look until the selector is fixed. The server
part serves the list of sessions behind the counts and each project's linked git worktrees.

## Change it

Needs Node 26.15.1 or newer (Pi's own is under `%LOCALAPPDATA%\Pi\install\pi-roam\<build>\node\bin`).

```sh
npm install --ignore-scripts
npx tsc -p . && npx biome check .   # npm run check also runs Pi's checker, which needs symlinks
npm test
npm run preview                     # a throwaway Pi with sample data; screenshots in shots/
npm run deploy                      # copies the plugin into Pi's plugin folder; then Apply on the Plugins page
```

It is deployed as a copy because Pi links plugin folders with symlinks, which Windows allows only with Developer Mode.

## Not here yet

PR status and subagents nested under their session.
