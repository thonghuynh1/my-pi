# Usage

`tp.usage`: what is left of your subscriptions, for the Pi's owners.

- **A ring in the sidebar's foot** shows the fullest limit of all, and opens and closes the card (kept in the browser).
- **The card**, above the foot, has a row per account in use (something used or spent, or credit left; the others are in the details only): its logo in two rings (five hours outside, the week
  inside) and both figures; Radius's credit or Cursor's month where an account has no such windows. Collapsed with the
  sidebar, the rings alone. It fits the coding app's own foot and the Orca sidebar's.
- **A press on an account there** shows the details from it, and **Usage** in a session's "+" menu for a pane beside the chat: each limit with its reset, how much
  of its time has passed (the mark on the bar) and whether it lasts at the rate so far; plan, reset credits, extra usage,
  credit.
- Amber: 70% used, or on its way to run out before the reset. Red: 90% used.

## Where the figures come from

- Codex, Claude and Radius: Pi's own logins at Global (subscriptions only: a key has no allowance), so it is what the
  agents here spend. The token stays on the server; readings are kept without it.
- Without such a login, and for Antigravity, Copilot, Cursor and Muse: the command lines' logins of this computer, as the
  pi CLI's footer. Those that can't be read are folded at the end, each with why.
- Read every five minutes while a page shows them, and by the refresh button (not within a minute of the last time).
  Readings are kept in `~/.pi/agent/provider-usage` for every pi of this computer, so an account the CLI just read is not
  asked again.
- Most of these are the providers' internal addresses: one may change and stop answering.

## Accounts

- **Used for**, under each of Pi's logins: whether new sessions (Session defaults) and subagents (`../subagent-default`)
  use it; a press moves the role here, with its model where this login offers it. Sessions there already keep theirs.
- **Add account** opens Pi's own sign-in to a model provider.
- **Antigravity**: its command line is signed in to one account; Switch opens `agy` in a window of the computer Pi runs on,
  to sign in to another there. Pi never sees that login.

## Reset credits

**Use a reset**, on a Codex login of Pi's that has one: pick the credit, confirm, and it is spent for good. One spending has
one request id: with no answer it may have gone through, and Try again asks for that same one. Owners only; no agent has a
tool for it.

## Shared with the pi CLI

`core/` is the CLI's own usage code (`../../extensions/usage-footer.ts`, `account.ts`): readers, cache, timing, accounts.
It imports only Node and itself; `durable-file.mjs` is a copy of `../background-jobs/core`'s, held the same by a test.

`npm run preview` draws it with made-up accounts. The idea of the pace mark and the sidebar's dock is from
[rcarmo's Subscriptions](https://github.com/rcarmo/pi-roam-plugins).
