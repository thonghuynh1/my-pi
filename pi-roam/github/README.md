# GitHub

`tp.github`: GitHub beside the Coding sidebar's Inbox, ported from my-pi's Herdr Orca layout (`herdr-app/orca/mods/issues`:
its Issues dialog with the Dashboard, Issues and PRs tabs and the issue/PR viewer). Everything goes through the
`gh` CLI of the computer Pi runs on, signed in as you.

- **The GitHub line** in the sidebar's header, under the Inbox, counts the PRs on your radar with feedback you haven't
  seen; it opens the GitHub modal over any page (`?modal=tp.github.github/<tab>[/item/<owner>/<name>/<pr|issue>/<n>]`).
- **Dashboard:** your review radar, your open PRs and review requests for you or your teams across every repo, with
  unseen feedback, CI, Dismiss, Remove/Restore. The server reads it every five minutes, so the count stays current
  without a page. Its seen and dismissed state started from Herdr's (`github-prs.attention.<you>`).
- **Issues, PRs:** a repo's list (Open, Assigned to me, filters, search, pages), assign yourself, close or reopen, copy
  links, and **Start**: a worktree for the issue (`dev/feat/<n>`) or the PR's branch under `~/.herdr/worktrees/<repo>`,
  then a new session there under the project, told what to work on.
- **Viewer:** an issue's or PR's thread, comments and reviews, labels, assignees, reviewers, checks, files and diffs,
  linked issues, merge, comment and review.

The repo picker lists the repos of your Pi projects first (each project folder's `gh repo view`), then recent picks, then
every repo your login sees. Start needs a Pi project in a clone of the repo on this computer.

## Layout

- `contract.ts`: the owners' remote `GitHub` (gh, cache, memory, radar, attention, project repos, startWork, brief) and the
  `Projects` selection.
- `server.ts`: runs `gh`/`git` by argv (no shell), keeps the cache and memory under the Pi's data folder (`tp.github/`).
- `core/`: pure logic shared by server and page (`attention.ts`: radar and feedback; `gh.ts`: helpers).
- `ui/host.tsx`: the modal's provider (`useGitHub()`): calls, route, repo, Start. `ui/kit.tsx`, `ui/menu.tsx`,
  `ui/glyph.tsx`, `ui/github.module.css`: shared pieces. One file per tab: `dashboard.tsx`, `list.tsx`,
  `viewer.tsx`.
