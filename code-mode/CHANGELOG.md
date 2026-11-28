# Changelog

Notable changes to `code-mode`. The other plugins in this repository version separately.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the version numbers
follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## 0.2.0

### Added

- **A `</>` button in the New thread composer's toolbar**, filled when the next thread you start there
  will run in Code Mode. It starts from the project's default; a click flips it for that project and
  remembers your choice, without changing the project's default, so threads agents and plugins start
  keep following that. Its tooltip, shown on hover and on keyboard focus in every state, says where its state comes from and what a click does. Where Code
  Mode can't run (another agent, a model without Code Mode, a machine where Code Mode is off or not
  ready), it shows off and can't be clicked, and its tooltip says why. It is shown on phones too.
- **A Code Mode pill** above the composer of a thread that runs in Code Mode, always in view.
- **`bb code-mode spawn`**, so agents and scripts can start a Code Mode thread on purpose. It is refused,
  with the reason and nothing started, for a model without Code Mode or a machine where Code Mode is off
  or not ready.
- **A skill for agents** on how to start a Code Mode thread, tell one, and recover one that fails to
  resume.
- **Haiku 5.5** can run Code Mode threads.

### Changed

- The wrapper also finds Claude Code installed in `~/.claude/local` or by Homebrew when bb's PATH lacks
  it, and its log names the model of each launch.

### Removed

- **Send in Code Mode** and **Send without Code Mode** in the Send button's menu: the `</>` button does
  both, on every layout.

The button, the pill, the spawn command, the skill and the wrapper's extra places to look are adapted
from [Claude Code Mode](https://github.com/jonnik-bb-plugins/bb-plugin-claude-code-mode) by JonniK (MIT).

## 0.1.0

### Added

- **Send in Code Mode**, in the menu beside the Send button of a new thread: the thread starts in Claude
  Code's experimental Code Mode, and keeps it for good. No environment variable to set and no bb restart.
- **Projects that start in Code Mode**, on the plugin's settings page: a new Claude Code thread starts
  in Code Mode without the menu when its project is on there and its machine is on. Projects are listed
  once per name, and projects with the same name, including ones you add later, share the switch.
- **A setting for threads that agents and plugins start**: follow the project, never, or the same as the
  thread that started them. Forks keep the choice of the thread they came from.
- **Machines that may run Code Mode**, all off until you turn them on, each showing whether it is ready.
- **Select all and Select none** for both lists. Select all on machines turns on only the machines
  that are ready, and shows why the others stay off.
- **Send without Code Mode**, offered when a new thread would start in Code Mode by its project's default.
- **Send in Code Mode follows the chosen machine**: it is greyed out where Code Mode is off or not ready,
  and a send there is refused with the machine's name, so a thread is never left half in Code Mode.
- **A Code badge** on a Code Mode thread's row, and a **Code Mode: on** line in its thread menu.
- **A model guard**: a message that would move a Code Mode thread to a model that can't run Code Mode is
  refused, with the reason, instead of leaving the thread unable to resume.
