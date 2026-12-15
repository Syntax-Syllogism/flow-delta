---
title: Using FlowDelta from an agent
description: Compact stdout output, explain outlines, exit codes, and output contracts for coding agents.
---

# Using FlowDelta from an agent

Use `--format md` for reports you want to read and `--format json` for data you want to parse. Leave off `--out` and `--json` for stdout-only reports.

## Install project guidance

From the project directory, run the setup command for each executable you use.

```bash
flow-delta agents install --agent codex --yes
flexipage-delta agents install --agent codex --yes
flow-delta-github agents install --agent codex --yes
flow-delta-gitlab agents install --agent codex --yes
flexipage-delta-github agents install --agent codex --yes
flexipage-delta-gitlab agents install --agent codex --yes
```

To target a different project, change into its directory first. Omit `--agent`
to use the skills CLI's agent selection, or choose an ID such as `codex` or
`claude-code`. Omit `--yes` for the skills CLI's normal confirmation prompts.
Setup uses Node.js 24 or newer and `npx` from npm. Install or reinstall Node.js
with npm if `npx` is missing from PATH. On the first run, npx may need registry
access to fetch the installer.

Setup copies the skill shipped with your installed package into the selected
agent's project skills directory. Codex discovers it at
`.agents/skills/<executable>/SKILL.md`. After the skill install succeeds, setup
adds or refreshes one managed block per executable in the local `AGENTS.md`.
It preserves surrounding instructions and leaves the skills lockfile and
`.gitignore` alone. Rerun after upgrading the package or after correcting a
reported failure. If the skill succeeded and writing `AGENTS.md` failed, the
copied skill is already available.

The installer pins `skills@1.11.0` in `src/util/agents-install.ts`. When bumping
the pin, verify that the version supports `--project --copy --no-lockfile
--no-gitignore` and check its completion and cancellation output. Pack the npm
package and test a fresh install and rerun from a disposable project.
See the [skills CLI command reference](https://github.com/vercel-labs/skills/blob/main/docs/commands.md).

## Quick reference

| Task                       | Command                                                                                                             |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Compare two local versions | `flow-delta --old before.flow-meta.xml --new after.flow-meta.xml --format json`                                     |
| Compare two Git refs       | `flow-delta --repo . --from origin/main --to HEAD --path 'force-app/**/*.flow-meta.xml' --changed-only --format md` |
| Compare two org versions   | `flow-delta --org dev --flow My_Flow --from-version 6 --to-version 7 --format json`                                 |
| Explain a local Flow       | `flow-delta --as-built --file My_Flow.flow-meta.xml --format md`                                                    |

## What changed between two Git refs?

```bash
flow-delta --repo . --from origin/main --to HEAD --path 'force-app/**/*.flow-meta.xml' --changed-only --format md
```

Use the base ref for the older version and `HEAD` for the current commit. Quote the path glob so FlowDelta can match paths in Git. With `--changed-only`, the report covers changed Flow files.

## What changed between the two latest org versions?

With an authenticated org, query the two highest version numbers by Flow developer name. Substitute your org alias and Flow name for `dev` and `My_Flow`.

```bash
sf data query --target-org dev --use-tooling-api --json \
  --query "SELECT VersionNumber FROM Flow WHERE Definition.DeveloperName = 'My_Flow' ORDER BY VersionNumber DESC LIMIT 2"
```

Pass the lower number as `--from-version` and the higher number as `--to-version`. Formatted org comparisons require both arguments. The interactive picker defaults to the latest two versions.

```bash
flow-delta --org dev --flow My_Flow --from-version 6 --to-version 7 --format json
```

## Explain a Flow

`--as-built --format md` prints an execution outline starting at the trigger. Use the form that matches your input.

```bash
flow-delta --as-built --file My_Flow.flow-meta.xml --format md
flow-delta --as-built --org dev --flow My_Flow --format md
flow-delta --as-built --repo . --at HEAD --path 'force-app/**/*.flow-meta.xml' --format md
```

The org form uses the highest active version, or the highest version if none is active. Add `--flow-version 7` to select a specific version.

## Output contracts

- `--format json` prints one document with schema ID `flow-delta/compact@1`. In an as-built snapshot, walk `edges` to follow control flow. See [CLI output for scripts and agents](cli.md#output-for-scripts-and-agents---format).
- `--json` writes a `<stem>.diff.json` artifact in the [FlowDiff](data-model.md#flowdiff) format used by the CI reporters.
- `--format md` prints a readable change report or execution outline. Use compact JSON for parsing.

## Streams and exit codes

With `--format`, stdout carries only the report. Progress, summaries, and errors go to stderr. Exit code `0` means success, including a successful comparison with no changes. Exit code `1` means invalid usage or a runtime error. Mixed input-mode flags count as errors. A Git comparison warns on stderr if its pattern matches neither ref. A Git run can report successful Flows on stdout and still exit `1` if another Flow failed.

## Org access

FlowDelta reuses your Salesforce CLI login. `FLOW_DELTA_SF_CLI=auto` is the default and uses `sfd` when available, with fallback to `sf`. Set it to `sf` or `sfd` to select one explicitly. Set `FLOW_DELTA_DEBUG=1` to see fallback reasons on stderr. See [CLI org mode](cli.md#org-mode-compare-two-versions-from-salesforce).

## Avoid in automation

- Skip `--interactive` when stdin is a pipe or another non-TTY. It requires a TTY and is incompatible with `--format`.
- Use compact stdout for agent tasks. Open the HTML artifact in a browser when you need the visual diff.
- Keep `--out flow-delta-out --json` in CI jobs that run a reporter. Reporters read the artifact files from the selected directory. See [CI integration](ci.md).
