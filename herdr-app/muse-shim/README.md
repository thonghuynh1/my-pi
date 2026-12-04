# Muse shim for Herdr

Shows Muse as an agent in Herdr App (sidebar icon and status dot) instead of a plain terminal.

Herdr App counts a terminal as an agent only when its program sends an OSC 7501
status. Muse 1.4.25 sends none in Herdr App terminals: its built-in Herdr hooks
run only in the old Herdr TUI (`HERDR_ENV=1` without `HC_TERMINAL_ID`).

## Install (Windows)

Install Muse and Node.js 20+ first. From your `my-pi` checkout:

```sh
node herdr-app/muse-shim/install.mjs
```

The installer copies `muse.cmd` and `muse-herdr.mjs` to `~/.muse-herdr` and puts
that folder first on your user PATH. Every `muse` call then goes through the shim,
including tstack workers and the Herdr new-agent menu. The previous user PATH is
saved to `~/.muse-herdr/user-path-before-install.txt`.

Check it from a new terminal:

```sh
where muse    # ~/.muse-herdr/muse.cmd must be listed first
```

Muse sessions that are already running keep the old behavior until restarted.
Install the shim before starting Pi: tstack copies its coordinator's PATH into every
worker, so a Pi started before the install keeps launching the real `muse` until it is
fully restarted (`/reload` keeps the old PATH).
If a new Herdr terminal still finds the old `muse` first, quit and reopen Herdr App.

Run the installer again after pulling changes. To remove it:

```sh
node herdr-app/muse-shim/install.mjs --uninstall
```

## How it works

`muse.cmd` runs `muse-herdr.mjs`, which starts the real `muse-bin-<version>.exe`
named in `%LOCALAPPDATA%\Programs\muse\.muse-version`, the same way tstack does.
Outside a Herdr terminal (no `HC_TERMINAL_ID`) it only passes the arguments on.

Inside a Herdr terminal it:

1. Adds hooks for `UserPromptSubmit` (working), `PermissionRequest` (blocked),
   `Stop` (done), and `PreToolUse`/`PostToolUse` (back to working after a permission prompt).
   Muse refuses a second `-c hooks=`, so these join any hooks the caller passed (tstack's).
2. Writes each hook as a small `.cmd` in `%TEMP%\muse-herdr-<pid>`. The hook appends
   its state to a file there; Muse mangles hook commands that quote paths.
3. Sends each new state as OSC 7501 from the wrapper, which owns the terminal's
   console. Hooks cannot reach that console themselves.

## Limits

- An Esc interrupt sends no hook, so the status stays `working` until the next prompt.
  Ctrl+C is caught and reported as `idle`.
- When tstack's Stop hook makes Muse continue, the status shows `done` until the next Stop.
- A Muse update that changes `.muse-version` needs nothing; one that moves the install
  folder needs `MUSE_INSTALL_DIR` set to the new folder.

Tests: `node --test herdr-app/tests/muse-shim.test.mjs`.
