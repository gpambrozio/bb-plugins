# bb-plugins

Plugins for [bb](https://getbb.app). One folder per plugin, each self-contained.

Most are ports of the plugins in [`gpambrozio/paseo-plugins`](https://github.com/gpambrozio/paseo-plugins),
each tracked by its own issue; `screen-sharing`, `diff-review`, `terminals`, `learning-exercises`, `codex-realtime`, `phone-rail`, `dream`, `project-actions`, `duo-rail`, `code-mode` and `voice-pilot` are new here.

| Plugin | What it does | Status |
| --- | --- | --- |
| [`skills`](skills) | Lists the skills a thread's agent can use, renders each `SKILL.md`, and invokes it. | [Ported — 0.1.0 (#1)](https://github.com/gpambrozio/bb-plugins/issues/1) |
| [`github-board`](github-board) | Your GitHub issues, pull requests and discussions on one sidebar board. | [Ported — 0.1.0 (#2)](https://github.com/gpambrozio/bb-plugins/issues/2) |
| [`launchd-jobs`](launchd-jobs) | Schedules shell commands on your Mac through launchd. | [Ported — 0.1.0 (#3)](https://github.com/gpambrozio/bb-plugins/issues/3) |
| [`herald`](herald) | Speaks one sentence when an agent needs you, and lists what is waiting. | [Ported — 0.1.0 (#4)](https://github.com/gpambrozio/bb-plugins/issues/4) |
| [`model-pricing`](model-pricing) | What every model costs, across five providers, in one table. | [Ported — 0.1.0 (#5)](https://github.com/gpambrozio/bb-plugins/issues/5) |
| [`firstmate-crew`](firstmate-crew) | Talk to one first mate; it runs a crew of agents in their own worktrees. | [Ported — 0.1.0 (#6)](https://github.com/gpambrozio/bb-plugins/issues/6) |
| [`screen-sharing`](screen-sharing) | See and control the bb server Mac's screen from inside bb, at home or through getbb.app. | New — 0.1.0 |
| [`diff-review`](diff-review) | Comment on a thread's changes line by line and send the comments to its agent, which answers each one. | New — 0.1.0 |
| [`terminals`](terminals) | Tabs of shells on any machine connected to bb, each in its home folder, with no project needed. | New — 0.1.0 |
| [`learning-exercises`](learning-exercises) | Offers a short exercise on work you just did, and runs it in a side thread with an answer card. Adapted from Dr. Cat Hicks's Learning Opportunities (CC BY 4.0). | New — 0.1.0 |
| [`codex-realtime`](codex-realtime) | Runs Voice Mode on your ChatGPT subscription, from the sign-in `codex login` keeps; read-only, undocumented, could stop working. | New — 0.1.0 |
| [`phone-rail`](phone-rail) | bb's icon rail with its own, smaller set of icons on phone-sized screens. | New — 0.1.0 |
| [`duo-rail`](duo-rail) | A column of your chosen bb buttons at the bottom of the empty strip beside the screen, on both of the iPhone Duo's displays. | New — 0.1.0 |
| [`dream`](dream) | Consolidates each Claude Code project's memory overnight, as Claude Code's auto-dream does, in a hidden thread that can write only that memory. Schedule off until you turn it on. | New — 0.1.0 |
| [`project-actions`](project-actions) | A menu of the project's named commands (dev server, tests, scripts) in each thread's header; each runs in a terminal of that thread, in its worktree. An editor for the list beside the thread. | New — 0.1.0 |
| [`code-mode`](code-mode) | Runs the Claude Code threads you choose in Claude Code's experimental Code Mode, per thread, from the Send menu or a project default; no bb restart. | New — 0.1.0 |
| [`voice-pilot`](voice-pilot) | Runs bb by voice: greets you with the running threads, answers bb's questions with your spoken choice, reads approvals aloud for you to approve in bb (it can deny one by voice), sends messages, and runs a hook script per machine. OpenAI realtime, on an API key or the ChatGPT subscription. | New — 0.1.0 |

## Install

Each plugin releases from its own tags, `<id>/vX.Y.Z`. Install one and follow its releases:

```bash
bb plugin install 'git:github.com/gpambrozio/bb-plugins@>=0.7.0' --plugin firstmate-crew --tag-prefix firstmate-crew/
```

The range has a floor and no ceiling: a caret range such as `^0.7.0` never offers 0.8.0, while `>=0.7.0`
follows every release, and bb skips any that needs a newer bb than yours. Each plugin's README gives
its floor.
Every plugin is also listed in the BB Community marketplace: install it from bb's Plugins page, or with
`bb plugin install <id>@bb-community`. Each plugin's README has its details.

## Releases

A plugin is released by merging a pull request that bumps its `version` and adds the matching
`## X.Y.Z` section to its `CHANGELOG.md`. After the merge, the
[Release workflow](.github/workflows/release.yml) builds and tests the plugin, tags the commit that
introduced the version `<id>/vX.Y.Z` and publishes a GitHub release with that changelog section as
its notes. Installs that follow a compatible range, including the Community marketplace's, pick up
the new version on their next update check, and the marketplace lists it within about 30 minutes.

Every pull request must pass [Checks](.github/workflows/checks.yml): manifests that agree with each
other, a version bump for every changelog change, and, per plugin, a production-only build the way bb
installs it, the typecheck and the tests.

See [`AGENTS.md`](AGENTS.md) for how the plugins are built and released.

## License

[MIT](LICENSE), except text adapted from other works, which keeps its licence; see each plugin's
notices (`learning-exercises/NOTICE.md`: CC BY 4.0).
