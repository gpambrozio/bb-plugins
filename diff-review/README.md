# Diff Review (diff-review)

Review an agent's changes the way you review a pull request, without leaving bb: comment on lines,
ranges, files or the whole diff in a **Review** tab beside the thread, then send the comments to the
thread's agent. It fixes the code and answers in each comment thread, and the tab updates as it does.

It is a bb take on [diffity](https://github.com/nilbuild/diffity)'s review loop, and reuses its prompts
(MIT; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)).

## Screenshots

![Diff Review's Review tab with an AI review's comment on a changed line, and the Send to an agent dialog](docs/screenshots/review-and-send.png)

_The Review tab with a comment from an AI review, and **Send to agent** picking which comments go to the agent._

![Diff Review's Review tab showing a branch's diff, and the AI review dialog with focus choices](docs/screenshots/diff-and-ai-review.png)

_A branch's diff in the Review tab, and the **AI review** dialog choosing what the reviewing agent focuses on._

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/review-context-and-repositories-dark.png">
  <img alt="A thread's context card with a Review row counting 2 open comments, and the Review tab it opened, with the changes of two repositories under a heading each" src="docs/screenshots/review-context-and-repositories-light.png">
</picture>

_On bb 0.51, the **Review** row in the thread's context card opens the Review tab, where a thread working in two repositories shows each one's changes under its own heading._

## What you get

- **A Review tab** in each thread's side panel, opened from the **Review** icon button in the thread's
  header (which also closes it), the side panel's tabs, or the
  command palette (*Diff Review: review this thread's changes*). It shows the diff of the thread's
  workspace: the **uncommitted changes**, the **staged** or the **unstaged** ones, the changes
  **committed since** the base branch, **all changes since** the base branch, **one commit** of the
  branch, or **a range** (`main..feature`, or `main...feature`, which still shows a branch's changes
  once merged). It opens on the uncommitted changes, or on the committed ones when nothing is
  uncommitted; after that, the view is the one you pick. Split or unified, in bb's code theme, with
  **Hide whitespace** and, in the settings, colour-blind colours (blue and orange). Each file's diff
  loads by itself as it scrolls into view; a very large change starts folded, and a binary or
  oversized file says why it has no line diff.
- **Any file.** *Any file* in the view picker searches the workspace for a file, in the diff or not,
  opens it and takes comments on its lines like the diff does.
- **Viewed**, per file, shared with bb's own diff panel: marking a file folds it, and a file that
  changed since you marked it says so. On a pull request the marks are your own on GitHub, the same
  ones GitHub's *Files changed* page shows. **Open** shows the file in bb's viewer at the version the view
  shows.
- **Find and go to.** **Find** searches every file of the diff, folded ones too; **Go to** (from the
  palette) jumps to a file, an open comment or another view as you type. The up and down arrows in
  the toolbar, and at the top right of each comment thread, step to the previous or next open
  comment (from the end they wrap around to the start) and highlight it, as *next / previous comment*
  in the palette does. Every toolbar action is a palette command (*Diff Review: …*).
- **Comments where you need them.** Hover a line and click **+**, or drag across lines and click **+**
  for a range. **Comment on file** sits in each file's header, **Comment on the diff** in the toolbar.
  A comment can carry a severity (must fix, suggestion, nit, question) and is written in Markdown.
- **Threads.** Reply, edit or delete your comments, resolve, reopen or dismiss a thread. Resolved and
  dismissed threads fold to one line (dismissing one folds it at once); click one to open it again,
  and it stays as you left it. Each file's header shows how many comment threads it has, open
  and closed, and **Only files with comments** in the toolbar hides the files without any, for going
  through a review's findings; the tab remembers that switch.
- **Nothing is lost by leaving the tab.** Each thread's tab keeps, per view, every comment, reply or
  edit you have not sent yet (with its box open), the files you folded or unfolded, and where you were
  scrolled, across switching threads, a reload or a restart, and on another device. On the same device
  it also comes back on the view you picked, unless that view is gone.
- **Comments follow the code.** When the lines under a comment move, the comment moves with them.
  When they change or leave the view, the comment is listed at the top under *Not on the current diff*,
  with the code as it read when you commented. A comment notes when its file changed since.
- **Suggested changes.** **Suggest a change** in a new comment starts a suggestion block with the
  commented lines; **Apply suggestion** writes it into the file (in a view of the working copy) and
  resolves the thread.
- **Revert…** in a file's header (uncommitted view) puts back the whole file, or only the changes you
  pick, as last committed. It asks first, and it changes the file only if it is still the version you
  were looking at; symlinks and submodules are left to git.
- **Send to agent.** Pick open threads, add an overall note, and send them to the thread under review,
  queued behind its current turn if it is in one. The agent answers each thread with
  `bb diff-review reply`, `resolve` or `dismiss`; its answers appear in the tab as they land. A thread
  shows *Sent · waiting*, *Agent answered*, or *No reply* (with a link to the thread) when the agent's
  turn ended without a word on it.
- **AI review.** **AI review** in the toolbar starts an agent reviewing the diff, with an optional
  focus (Security, Performance, Correctness, Naming, Tests, Types) and your own instructions. It works
  in a thread of its own in the same workspace — open it to watch or steer — and its comments appear in
  the tab as it leaves them. The same dialog can **Summarize** the change instead (a comment on the
  whole diff), and **Explain** in a file's header, or *Ask AI to explain these lines* in a new comment,
  has an agent explain them in a comment there.
- **Ask the reviewer.** Write @reviewer (or @agent) in a comment or a reply, outside code, and the view's
  AI reviewer answers in the comment thread. It is the latest AI review's thread, which already knows
  the diff and its own comments; the question goes there as a follow-up. If the view has no reviewer
  yet (or it was closed or cleared), one starts and takes the next questions too. It answers and
  recommends; it does not edit. Provider names such as @claude start nothing.
- **Fix in a new thread.** In **Send to agent**, choose *A new thread…* and an agent to have the fixes
  made in a new thread in the same workspace instead of the thread under review.
- **Runs.** Each AI run is a thread under the thread you are reviewing, in the same workspace, listed
  under the toolbar too, with **Open thread** and **Close** (which archives the thread). They start
  with the provider and model in Settings → Plugins → Diff Review (Claude Code and its default model
  unless changed), in bb's *Approve for me* mode unless you choose *Accept edits* there. bb cannot make
  a thread read-only, so an AI review is only asked not to edit; when it ends, the run lists every file
  that changed in the workspace while it ran.
- **Clear review.** Once a view has comments or runs, **Clear review** in the toolbar deletes every
  comment thread in that view, yours and the AI's, open or closed, and closes its runs, archiving
  their threads, so the tab starts fresh. It asks first, since it can't be undone; other views keep
  their comments.
- **The thread under review hears from its runs.** bb tells a thread when one of its child threads
  finishes a turn. Each run's last message opens with "Diff Review status report — no action
  needed", and the thread's agent is told these notices are reports, so it reads them without acting.
- **Leave generated files out.** List gitignore patterns in Settings → Plugins → Diff Review, and
  the workspace's own `.diffityignore` (and `.git/info/diffityignore`, the main repository's in a git worktree) is read too, as diffity does.
- **Review in the thread's context.** On bb 0.51, the card at the top right of a wide thread has a
  **Review** row whenever the workspace has review comments, with the open ones counted at its end;
  it opens the Review tab. Where no card fits (a narrow window, a phone, a thread inside a panel), the
  line above the message box shows the open comments while there are any, and opens the tab too. bb
  0.50 shows the row in its card only (for those who have the card); older bb keep the Info tab's count.
- **The open count on the tab.** On bb 0.52.1, the tab itself reads **Review (3 open)** while the
  workspace has open review comments, also while another tab is showing, and plain **Review** when none
  are open. bb's phone-sized tab bar shows only the tab's name; there the line above the message box
  has the count. Older bb show the plain name everywhere.
- **More than one repository.** When a thread's project has extra folders, or its folder holds
  several repositories (bb 0.51), their changes are in the Review tab too, under a heading per
  repository as in bb's Changes panel, each file written `<repository>/<path>` as bb lists it.
  Comments, suggestions, Revert… and Viewed work on them as on the workspace's own files; the ignore
  patterns apply inside each repository. The staged, unstaged, range and pull request views, and the AI
  runs' own reading of the diff, cover the workspace's own repository only, and a workspace that is not
  a repository itself is not reviewed.
- **The Reviews page** in bb's sidebar lists every review with comments, across projects, newest
  first, with the number of open comment threads on its entry (in the reviews it lists: a review whose
  workspace was archived is in neither); pick one to see it in full. Under the list, the page says how
  many reviews no thread can open any more (every thread of their workspace archived and the workspace
  gone) and offers **Delete…**, which removes them and all their comments after you confirm. Nothing
  is deleted otherwise. A thread's
  **Info** tab says how many review comments its workspace has open.
- **From the command line**, `bb diff-review open [file] [--view …]` opens a thread's review on a
  view, at a file, in the bb window that shows the thread, and prints the page's address.
- **GitHub pull requests.** *Pull request #N* in the view picker (when the branch has one), *A pull
  request…*, or `bb diff-review open <pull request address>` reviews a pull request here: its changes
  are fetched into the workspace's repository (into refs of the plugin's own, never switching your
  checkout), its review threads from GitHub sit on their lines, and a reply, Resolve or Reopen on one
  goes to GitHub (a reply that asks @reviewer or @agent stays in the tab and asks the AI reviewer). When
  you send GitHub's threads to an agent, its answers come back as **drafts** marked as the agent's:
  **Post to GitHub** (or **Post and resolve**, when the agent resolved or dismissed the thread) posts
  one as your account, and you can edit or discard it first; nothing the agent writes reaches GitHub
  otherwise. Each
  file's **Viewed** box is your Viewed mark on GitHub, read again on every load: ticking or clearing it
  changes that mark on GitHub, and a file GitHub reset because it changed after you viewed it shows
  "changed since viewed". **Submit review…** posts your own comments as one review with the verdict you pick,
  and the agents' drafts you tick in it as replies in that review; a comment that cannot be posted says why. *A new thread…* in Send to agent fixes the pull request in
  a new worktree that checks it out. This needs the GitHub CLI (`gh`), signed in, on the machine
  running bb; it posts as that account, only from Submit and a draft's Post, and changes your Viewed
  marks only from the Viewed box.

Comments are stored by the plugin, per workspace and view, on the bb server; they stay when the tab or
bb closes. The diffs come from bb's Git plugin (turned on by default), and the staged, unstaged and
range views from git itself, run on the machine that holds the workspace.

## What it is not (yet)

- It does not comment inside bb's own diff panel (Mod+D): bb has no hook for that, so the Review tab
  draws its own diff with the same renderer.
- Viewed marks cover bb's own views and pull requests; the staged, unstaged, range and Any file views
  have none.
- The agent may edit files the way it always can in its thread: Diff Review adds no permission of its
  own. Its AI runs use *Approve for me* (or *Accept edits*, if you set it).

## Install

Needs bb 0.48 or newer, with its Git plugin on (it is unless you turned it off).

```bash
bb plugin install 'git:github.com/gpambrozio/bb-plugins@>=0.4.0' --plugin diff-review --tag-prefix diff-review/
```

## For agents

The plugin ships a `diff-review` skill that tells a thread's agent how to answer: `bb diff-review list`,
then `reply`, `resolve` or `dismiss` with the text as base64 through `--text-base64-stdin`; an AI review
(or summary, or explanation) also has `comment`, and `bb diff-review open` opens a review for the user. Answers are accepted only from the thread the comments were sent to (or, for an AI
review, from its own thread). The threads AI runs start also get `diff_review_*` tools that do the same
without the base64.

## Development

```bash
npm install --include=dev
npm run typecheck
npm test
bb plugin build
```

See [AGENTS.md](AGENTS.md) for how it is built and what must not break.
