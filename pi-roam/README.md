# my-pi's Pi Roam plugins

Eight Pi Roam plugins, installed together as one plugin source: agent-launcher, background-jobs, cockpit, file-tools, orca-sidebar, subagent-default, usage, workspaces.

## Install on a computer

Needs Pi Roam (1.10 or later) running, and Rex for agent-launcher.

1. Windows only, once: turn on Developer Mode (Settings → System → For developers). Pi Roam links a folder source
   with a symlink, which Windows refuses without it.
2. Clone my-pi, then install the plugins' dependencies (Pi Roam itself is not installed: the running Pi gives it):

   ```sh
   cd my-pi/pi-roam
   npm install --omit=dev --legacy-peer-deps --ignore-scripts
   ```

3. Add the folder as a plugin source:

   ```sh
   pi-roam plugin install <path-to>/my-pi/pi-roam --yes
   ```

## Update

`git pull`, then `npm install` again if a `package.json` changed, then `pi-roam apply` (or Apply on the Plugins page).

## Develop

Each plugin keeps its own dev setup (`npm install` inside it, `npm run check`, `npm test`). A computer that installs
this folder as a source must not also have copies of the same plugins in its Pi's `plugins/` folder.

## Shared with the pi CLI

background-jobs, subagent-default and usage each have a `core/` that my-pi's CLI extensions import too: behaviour and wording
live there, once. A `core/` imports only Node and itself.
