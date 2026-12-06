# Project Actions

Runs your project's named commands — start the dev server, run the tests, seed the database — from a
menu in each thread's header. Each one runs in a terminal of that thread, in the thread's own
workspace (its worktree), and opens in bb's terminal panel.

The list lives in the project, in `.bb/actions.json`, committed like any other file, so every worktree
reads its own branch's version and everyone who opens the project gets the same menu. Write it by hand,
or with the editor the menu opens beside the thread.

## Screenshots

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/menu-dark.png">
  <img alt="The Project actions menu open below its play button in a thread's header: Run in a terminal, then Dev server (Vite on http://localhost:5173), Run tests (node scripts/test.mjs), Storybook (The component gallery) and Seed database (Reset the local database with sample data), then Edit actions…" src="docs/screenshots/menu-light.png">
</picture>

_The menu, from the play button in the thread's header. Each action shows its description, or its command when it has none._

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/running-dark.png">
  <img alt="The thread beside bb's terminal panel, whose Dev server tab shows the dev server's output: VITE ready in 312 ms, Local: http://localhost:5173/" src="docs/screenshots/running-light.png">
</picture>

_Picking an action opens a terminal titled with its name in the thread's terminal panel._

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/menu-running-dark.png">
  <img alt="The menu again, with Running beside Dev server" src="docs/screenshots/menu-running-light.png">
</picture>

_An action still running says so. Picking it again shows its terminal instead of starting a second one._

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/invalid-dark.png">
  <img alt="The menu of a project whose actions file has a mistake: The actions file has a problem. Unknown field &quot;comand&quot;; an action has name, command, cwd, description and closeOnSuccess. .bb/actions.json, line 6, column 7 (actions[1].comand). Try again, and How to write the actions file" src="docs/screenshots/invalid-light.png">
</picture>

_A mistake in the file is shown with the line, the column and the action it is in._

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/empty-dark.png">
  <img alt="The menu of a project without an actions file: No actions in this project, how to add .bb/actions.json at the project's root, and a link to how to write it" src="docs/screenshots/empty-light.png">
</picture>

_A project without the file explains how to add one, and **Add actions** opens the editor._

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/editor-dark.png">
  <img alt="The Edit actions tab beside a thread: a note that the file is saved in this thread's workspace and needs committing to reach other branches, Form and JSON views, and each action as a card with Name, Folder, Command and Description fields and a Close the terminal when the command succeeds box, move up, move down and delete buttons; Run tests' folder ../tests is marked &quot;cwd&quot; must stay inside the project (no ..)" src="docs/screenshots/editor-light.png">
</picture>

_The editor checks each change as the menu does and will not save a file with a mistake._

![Picking Dev server from the menu starts it in a terminal and the menu then marks it Running; Run tests runs in a second terminal and ends with its exit code; Edit actions… opens the editor beside the thread, where a Lint action is added with its command and description, Close the terminal when the command succeeds is ticked, and it is saved into the worktree; the menu lists Lint at once, and picking it runs it in a third terminal, which closes by itself when the lint succeeds](docs/screenshots/demo.gif)

## The actions file

`.bb/actions.json` at the root of the project's repository:

```json
{
  "actions": [
    { "name": "Dev server", "command": "npm run dev", "description": "Vite on http://localhost:5173" },
    { "name": "Run tests", "command": "npm test" },
    { "name": "Storybook", "command": "npm run storybook", "cwd": "packages/ui" },
    { "name": "Seed database", "command": "./scripts/seed.sh --reset", "description": "Sample data for local work", "closeOnSuccess": true }
  ]
}
```

| Field | Required | What it does |
| --- | --- | --- |
| `name` | required | What the menu and the terminal's tab say. One line, unique in the file (ignoring case), up to 80 characters. |
| `command` | required | What runs, as you would type it in a terminal. It runs in your `$SHELL`, which first reads the startup files a terminal you open yourself reads: with zsh, bash, sh, dash or ksh your login files and your `~/.zshrc` or `~/.bashrc` load, so your `PATH`, environment variables, aliases and functions from it, and your shell's syntax, such as `&&`, work. fish reads its `config.fish` as a login shell. Other shells run as login shells (`$SHELL -l -c`). It may span lines, as a short script (`"npm ci\nnpm run build"`). |
| `cwd` | optional | The folder to run in, relative to the repository's root (`packages/ui`). One line. It cannot leave the repository, through a symlink either. The root by default. |
| `description` | optional | One line under the name in the menu, in place of the command. |
| `closeOnSuccess` | optional | `true` closes the action's terminal by itself when the command succeeds (exits with code 0). A failure, or a command stopped with Ctrl+C, keeps the terminal open with how it ended, as without it. `false` by default. |

The file is strict JSON: no comments and no trailing commas, so `jq` and other tools read it too. An
optional `$schema` key is allowed. Anything else, such as a misspelt field, is refused with where it is,
rather than ignored.

The menu reads the file each time it opens, from the thread's own workspace, on the machine that holds
it — a thread on another bb machine reads that machine's copy. An edit shows up the next time you open
the menu, with no reload.

## Editing actions

**Edit actions…** at the bottom of the menu (or **Add actions** when there are none, and **Fix it in the
editor** when the file has a mistake) opens the editor in a tab beside the thread. It edits the thread's
own copy of `.bb/actions.json`, on the machine that holds the workspace.

- **Form or JSON.** The form lists each action with its name, command (several lines if you like: Enter
  adds one), folder, description and a **Close the terminal when the command succeeds** box; add one,
  move it up or down, or delete it. The JSON view shows the same file as text. A file the form cannot
  hold, such as one with a syntax error, opens as JSON to be fixed there.
- **Checked as the menu checks it.** Each mistake shows on its field with the menu's own message, and Save
  stays off until the file is valid. A new action shows no errors until you start filling it in.
- **Stable formatting.** The form writes 2-space JSON with a trailing newline, each action's fields in the
  order name, command, cwd, description, closeOnSuccess, and leaves out empty optional fields (and
  `closeOnSuccess` when it is off); a `$schema` key is kept.
- **Saved in the workspace, not committed.** Saving creates `.bb/` and the file when needed. The change
  is in this thread's worktree only: commit it to share it with other branches.
- **No lost edits.** If the file changed on disk since the editor opened it, the save is refused and the
  editor offers to reload it.
- Actions already running keep running. The menu shows the new list the next time it opens.

## Running an action

Picking an action starts a terminal in the thread, titled with the action's name, in the thread's
workspace (or its `cwd`), and opens it in bb's terminal panel beside the thread.

- **Still running?** Picking it again shows its terminal; it does not start a second copy. The menu says
  *Running* beside it.
- **Finished?** The terminal stays open with the output and a line saying how it ended, such as
  *[Run tests ended with exit code 0. Press Enter to close this terminal.]*, and the menu says
  *Finished*. Picking it again closes that terminal and starts a fresh run.
- **Closes on success?** An action with `closeOnSuccess` closes its terminal as soon as its command exits
  with code 0, so a one-off script, a seed or a build does not leave a tab behind. If it fails (any other
  exit code, a folder outside the project), or you stop it with Ctrl+C, its terminal stays open like any
  other action's, and so does one your shell's startup files stop before the command runs, even with
  code 0. A command that catches Ctrl+C and still exits with 0 counts as a success. If it is done before
  bb shows its terminal, a note says it finished. This works with zsh, bash, sh, dash, ksh and fish as
  your shell; with any other shell the terminal always stays open.
- **Stopping one:** Ctrl+C in its terminal stops the whole command, a script of several lines included,
  and shows how it ended; closing the terminal's tab ends it.
- **Your shell's startup files run first**, as in any terminal you open, so anything they print shows
  above the action's output, and a slow one delays it. Ctrl+C while they run stops the action before it
  starts (with fish, a Ctrl+C at a `read` prompt in `config.fish` cancels only that prompt). With sh,
  dash or ksh, an `ENV` that holds `$(…)`, backticks or backslashes is not read, and the terminal says
  so; one made of a path and `$variables` is. One that
  changes folder does not move the action: it still runs in its own folder. One that starts another
  program in place of the shell (`exec tmux`, say) does that here too, and the action does not run.

Runs are per thread: two threads, in two worktrees, each run their own dev server.

Actions run on macOS and Linux machines. A thread whose workspace is on Windows gets a message instead.

## Install

```bash
bb plugin install 'git:github.com/gpambrozio/bb-plugins@>=0.1.0' --plugin project-actions --tag-prefix project-actions/
```

Needs bb 0.49 or newer. Nothing to configure.

## Privacy and safety

The plugin runs only commands from the project's actions file, in the action's folder inside the
workspace (a folder that leads outside it, through a symlink say, is refused when the action starts). It
reads and writes no other file and sends nothing anywhere. The commands run with your permissions on the
machine that holds the workspace, as they would in a terminal you opened yourself, so treat a
repository's actions file like any script in it: read it before you run it.

The menu and the editor do their work through the plugin's RPCs (start an action, save the file). Like
every bb plugin's, those can also be called by any client bb already trusts: other plugins, and scripts
or agents with access to your bb (`bb plugin rpc call project-actions …`). The plugin does not tell the
app's clicks apart from those calls, so "only when you pick one" holds for the app, not as a lock: an
action starts, and the file is written, when you pick or save, or when something you have trusted with
your bb asks for it. The file is checked the same way either way, and a save still refuses an invalid
file or one that changed on disk.
