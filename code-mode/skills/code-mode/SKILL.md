---
name: code-mode
description: Start a bb Claude Code thread in Claude Code's experimental Code Mode with `bb code-mode spawn`, tell whether a thread runs in Code Mode, and recover a Code Mode thread that fails to resume. Use when asked for a Code Mode thread or crewmate, or when a thread fails with "This session was started in Code Mode".
---

# Code Mode

In Code Mode, Claude writes a short script that reads files, runs commands and calls tools in one go,
instead of one tool call per step. It suits work with many or noisy tool calls: broad file scans,
test-and-fix loops with long output. The Code Mode plugin runs the threads that choose it through a
small wrapper; every other thread is untouched.

## Start a thread in Code Mode

From an agent or a script:

```sh
bb code-mode spawn --model claude-opus-5-5 --prompt-file brief.md --parent-self
```

- Prints the new thread's id (`--json` prints the thread).
- `--model` is required: a plain model id that runs Code Mode (Opus 5.5, Sonnet 5.5, Haiku 5.5,
  Fable 5.2 or later, such as `claude-sonnet-5-5`). An alias such as `opus` is refused.
- Exactly one of `--prompt <text>` or `--prompt-file <path>` (UTF-8, up to 256 KiB, read on the calling
  thread's machine; no stdin `-`).
- `--project <id>` outside a bb thread; inside one, the calling thread's project.
- Where it runs: the project's default environment, `--environment <id>`, or `--new-environment
  personal|worktree` (with `--base-branch`, and `--machine <id-or-name>`; by default the calling
  thread's machine, else the bb server's).
- Also `--parent-thread`, `--title`, `--reasoning-level`, `--permission-mode`. `bb code-mode spawn --help`
  lists them.

It is refused, with the reason and nothing started, for a model that can't run Code Mode and on a
machine where Code Mode is off or its wrapper isn't ready ("Code Mode is off on Work Laptop"). Only the
owner turns machines on (Settings → Plugins → Code Mode → Machines); never try to work around a refusal.
With the project's default environment the machine is known only once bb places the thread; the
refusal comes back the same way and no thread is left behind. Start it with `bb thread spawn` instead if
Code Mode isn't needed.

Plain `bb thread spawn` follows the owner's "Threads that agents and plugins start" setting (the
project's default, never, or the same as the thread that started it). Use `bb code-mode spawn` when the
thread should be in Code Mode on purpose.

In the app, a person uses the `</>` button in the New thread composer's toolbar: filled when their next
thread in the selected project runs in Code Mode. It starts from the project's default (Settings →
Plugins → Code Mode), and a click sets their own choice for that project without changing the default,
so it never affects threads agents start.

## Tell whether a thread runs in Code Mode

- In the app: a **Code Mode** pill above the thread's composer, a **Code** badge on its row, and **Code
  Mode: on · Fixed for this thread** in its thread menu.
- In the thread's transcript (`~/.claude/projects/<folder>/<session id>.jsonl` on its machine): a
  `"type":"repl-mode","replMode":true` line, and `REPL` tool calls.
- In the wrapper's log, `wrapper.log` in the plugin's host-data folder on the thread's machine
  (`~/.bb/plugins/code-mode/host-data/` on the bb server's Mac): one JSON line per launch with the time,
  the thread and session ids, the model, the decision and the reason. It never holds arguments or
  environment values.
- `bb plugin logs code-mode` shows each thread's decision ("Thread thr_…: Code Mode on (…)").

## Rules a Code Mode thread lives by

- **The choice is fixed.** A thread decides on its first message and keeps it: a session started in
  Code Mode can only resume in Code Mode, and one started without it only without. There is no way to
  switch an existing thread; start a new one.
- **Models.** A message that would move a Code Mode thread to a model that can't run Code Mode is
  refused, with the reason. Switch the thread back to a supported model and send again.
- **Machines.** Code Mode runs only on the machines the owner turned on. A thread already in Code Mode
  keeps it after its machine is turned off.
- Code Mode is experimental, in Claude Code and in the bb plugin APIs the plugin uses.

## Recover a thread that fails to resume

"This session was started in Code Mode (experimental), which is off in this run, so it can't be
resumed" means the thread ran without the wrapper: the plugin was off, removed or failed to load, or
the wrapper couldn't be written on that machine. Once the plugin is back:

1. Stop the thread: `bb thread stop <id>`. bb keeps the executable a running thread started with until
   it stops, so turning the plugin back on alone is not enough.
2. Send a new message (`bb thread send <id> …`). **Try again** on the failed message sends "Please
   continue." rather than the message, so send the message again.

A Code Mode thread moved to an older model outside bb's send (`bb thread update --model`) fails the
same way: set a supported model, stop the thread, and send a new message.
