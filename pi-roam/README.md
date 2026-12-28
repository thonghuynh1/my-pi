# my-pi's Pi Roam plugins

Ten Pi Roam plugins, installed together as one plugin source: agent-launcher, background-jobs, cockpit, file-tools, github, orca-sidebar, subagent-default, usage, workspaces, and browser.

`github/` (GitHub beside the sidebar's Inbox: PR radar, issues, PRs, agent reviews) needs the `gh` CLI signed in on the computer Pi runs on.

`browser/` is [badlogic/pi-roam-browser](https://github.com/badlogic/pi-roam-browser) (Chromium beside the chat), kept as a git submodule. Don't also install it as a separate plugin source: both claim the name `rolandkakonyi.browser`.

## Install on a computer

Needs Pi Roam (1.10 or later) running, and Rex for agent-launcher.

1. Windows only, once: turn on Developer Mode (Settings → System → For developers). Pi Roam links a folder source
   with a symlink, which Windows refuses without it.
2. Clone my-pi with its submodules (`git clone --recurse-submodules …`, or `git submodule update --init` in a clone you already have), then install the plugins' dependencies (Pi Roam itself is not installed: the running Pi gives it):

   ```sh
   cd my-pi/pi-roam
   npm install --omit=dev --legacy-peer-deps --ignore-scripts
   ```

3. Add the folder as a plugin source:

   ```sh
   pi-roam plugin install <path-to>/my-pi/pi-roam --yes
   ```

## Update

`git pull` and `git submodule update --init`, then `npm install` again if a `package.json` changed, then `pi-roam apply` (or Apply on the Plugins page).

## Develop

Each plugin keeps its own dev setup (`npm install` inside it, `npm run check`, `npm test`). A computer that installs
this folder as a source must not also have copies of the same plugins in its Pi's `plugins/` folder.

## Shared with the pi CLI

background-jobs, subagent-default and usage each have a `core/` that my-pi's CLI extensions import too: behaviour and wording
live there, once. A `core/` imports only Node and itself.
