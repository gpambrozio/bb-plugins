# GitHub Board

A board of your GitHub work inside bb, and a button that hands any of it to an agent thread. Ported
from [`paseo-plugins/github-board`](https://github.com/gpambrozio/paseo-plugins/tree/main/github-board).

Four columns — **Issues**, **Draft PRs**, **Open PRs** and **Discussions** — covering what you wrote,
whatever is open on repositories you own, and what is assigned to you anywhere.

- An issue that an open pull request closes folds into that pull request's card, as an `Issue #12` pill.
- Open pull requests show their CI checks (`✓ 9 ✕ 1 ● 2`). A branch behind its base shows **Out of
  date**, or **Conflicts**. An out-of-date branch without conflicts gets an **Update branch** button
  wherever you can push to the repository — even where the repository has "Always suggest updating
  pull request branches" off and GitHub's own page shows none.
- Press a card for the detail panel: the body, state, dates, assignees and branches, the comments on
  request, and **Open on GitHub**. Images from GitHub load, private ones included; an image from any
  other host waits until you press **Load image**, since loading it tells that host you read the item.
- Right-click an issue or pull request card (or long-press it) to add or remove labels.
- **Send to chat** opens bb's new-thread composer with a prompt written for the card's column, in the
  bb project whose checkout has that repository as a remote. Pick the model, environment and project as
  you would for any thread; the next card opens with the same choices.
- **Add to chat**, in the detail panel, puts the prompt Send to chat would use — the card's column's
  template, with the per-project override of the chat's own project — at the end of a chat's draft,
  without starting a thread or sending anything. It
  lists the chats on screen first (a split, a new-thread composer, a queued message being edited), then
  recent threads, those in the card's repository first. Picking a thread that is not on screen opens it
  in the board's place, as the sidebar does, and adds the card there. It never replaces what you typed.
- A filter narrows the board to some repositories. It, and the detail panel's width, are remembered.
- A thread started with Send to chat shows its card — `owner/repo#123`, which opens it on GitHub, and
  the title — in the thread's context card at the pane's upper right, or above the composer where the
  pane has no context card (a narrow pane, a phone, a thread in a panel), and in its **Info** tab. With
  Organize → Rows → Metadata enabled, the sidebar row shows it too.

## Screenshots

![GitHub Board showing issues, draft pull requests and open pull requests in three columns](docs/screenshots/board.png)

_The board: issues, draft pull requests and open pull requests across the repositories you picked._

![GitHub Board's Send to chat dialog with a pull request's review prompt and bb's new-thread pickers](docs/screenshots/send-to-chat.png)

_**Send to chat** starts a thread from a card with its column's prompt template._

![A thread started from a card, with the card as a row of the thread context card at the upper right](docs/screenshots/thread-context-card-light.png)

_The thread then shows its card in the thread context card, or above the composer on a phone or a narrow pane._

![The card's row in the thread context card moving above the composer as the window narrows](docs/screenshots/thread-context.gif)

## What you need

- bb 0.51 or later. On bb 0.47 to 0.50, install with `@^0.6.0` instead of `@>=0.6.0`; on bb 0.46, with
  `@^0.5.0`; on bb 0.45, with `@^0.4.0`; on bb 0.44, with `@^0.1.0`, which has everything but Add to chat.
- The GitHub CLI, [`gh`](https://cli.github.com), installed and signed in (`gh auth login`) **on the
  machine running the bb server**. The board uses that login; it stores no token of its own. It finds
  `gh` as bb finds its own tools: on the login shell's PATH, Homebrew, `~/.local/bin`, mise, asdf or
  Volta. Without it the plugin shows as needing configuration.
- For Send to chat to pick a project, a bb project whose checkout has the card's repository as a git
  remote — its `origin`, or (on the bb server's machine) any other remote, such as a fork's `upstream`.

## Install

```bash
bb plugin install 'git:github.com/gpambrozio/bb-plugins@>=0.6.0' --plugin github-board --tag-prefix github-board/
```

The board is **GitHub Board** in the sidebar. The palette has *GitHub Board: open the board* and
*GitHub Board: edit prompt templates*.

## Settings

On the plugin's settings page:

- **GitHub login** — whose work the board shows. Blank means the account `gh` is signed in as.
- **Prompt templates** — what Send to chat opens with and Add to chat writes, one per column, with
  per-project overrides.
  Placeholders: `{url}`, `{title}`, `{number}`, `{repository}`. Clear a field to go back to the
  default. The gear on the board opens the same editor.

After installing or signing in to `gh` for the first time, the board works on its next refresh; run
`bb plugin reload github-board` to clear the "needs configuration" notice.

## Limitations

- `gh` runs on the bb server's machine. The fallback that finds a fork's `upstream` remote only looks
  at checkouts on that machine; a project checked out only on another machine is matched by its
  `origin` alone.
- Pull request review comments (on the diff) are not shown; the conversation is.
- A thread started from a card has no card row in its transcript, because bb has no way for a plugin to
  add one. The card is in the prompt, the thread's plugin metadata, its context card
  or the row above its composer, and its Info tab. A thread a card
  was added to with Add to chat carries no card.

## Develop

```bash
npm install --include=dev
npm test
npx tsc --noEmit
bb plugin build
```

[`AGENTS.md`](AGENTS.md) records the invariants this plugin keeps.

## License

MIT
