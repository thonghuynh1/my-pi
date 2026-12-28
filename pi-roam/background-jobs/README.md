# Background jobs

`tp.background-jobs`: a session's agent runs long commands (tests, builds, servers) with `bg_run` and ends its turn, so
you go on chatting. When a command ends, its result reaches the agent as a message, after the run under way if there is
one. Jobs outlive Pi: what ended while Pi was down is told once it is up again.

- Tools: `bg_run`, `bg_status`, `bg_list`, `bg_kill`, `bg_input`, for a session's main agent (not its subagents).
- While a session's jobs run, a chip in its composer's footer says so ("Background jobs · 2 running"), as the
  subagents' bar does; its press lists them (id, command, how long it runs) with Stop. For the Pi's owners.
- Commands run in bash, in the session's folder, on the computer Pi runs on. A session working on another machine is
  refused, and so are agents without Work on This device.
- While a job runs, the main agent's `sleep` in bash is refused: it would only wait for what is told anyway.
- Archiving a session leaves its running jobs running; their news waits until it is restored.
- Jobs and their logs: `~/.pi/agent/jobs/roam/<Pi>/<session>/bg-<n>/` (`PI_DURABLE_JOBS_DIR` moves `jobs`).

## One core for the pi CLI and Pi Roam

`core/` is what the jobs and tools do and say. The pi CLI's extension (`../../extensions/background-jobs.ts`) and this
plugin are thin adapters over it, so change behaviour and wording there, once. It imports only Node and itself
(`extensions/__tests__/background-core.test.ts` holds it to that). It lies in the plugin since Pi Roam ships only files
of a plugin's own folder, and `core/supervisor.mjs` runs as a process of its own.

A new tool is a function and its text in `core/tools.ts`, then its parameters in both adapters.

## Develop

`npm install`, `npm run check`, `npm test` (Node 26.15.1 or later). `npm run deploy` copies it into the Pi's plugins
folder; then Apply on the Plugins page.
