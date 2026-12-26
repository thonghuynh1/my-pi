**Windows: every new session pops up a console window for `pi-env.exe`**

**Versions:** @earendil-works/pi-roam 1.10.0, @earendil-works/pi-env 1.10.0, bundled Node v26.15.1, Windows 11 Pro (26300).

**What happens**
With Pi Roam running in the background (started by `pi-roam start`), opening a new session pops up an empty console window titled `pi-env.exe`. One window appears per session worker, and it stays open while the session lives. Closing it can end that session's pi-env (and its MCP servers).

**Cause**
The pi-env daemon is spawned without `windowsHide`:

- `@earendil-works/pi-env/dist/connection.js:453`
  `spawn(program, [...args, "serve", "--token", token], { stdio: ["pipe", "pipe", "pipe"] })`
- The same call is bundled in `@earendil-works/pi-roam/dist/main.js` (`spawnTransport`, line 181) and `dist/worker.js` (line 829).

The supervisor runs without a console (detached and `windowsHide`). On Windows, a console-subsystem child of a console-less parent gets a new visible console unless `CREATE_NO_WINDOW` is set, which is what Node's `windowsHide: true` sets. Pi Roam already passes `windowsHide: true` in about 13 other spawns (shell commands, taskkill and others); this one was missed.

**Fix**
```js
spawn(program, [...args, "serve", "--token", token], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true })
```
The pi-env children it starts (MCP servers, tools) inherit the hidden console, so this single change should be enough.

**To reproduce**
1. On Windows, run `pi-roam start` from a terminal and close the terminal, or start Pi Roam any other way that leaves the supervisor without a console.
2. Open the web UI and start a new session.
3. A `pi-env.exe` console window appears.
