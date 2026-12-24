# FlowDelta

![Flow diff with element cards, an added fault path, and a modified decision](docs/assets/flow-element-cards-diff.png)

[![npm](https://img.shields.io/npm/v/@syntax-syllogism/flow-delta.svg)](https://www.npmjs.com/package/@syntax-syllogism/flow-delta)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**Stop reviewing Salesforce Flow changes as raw XML.** FlowDelta compares two versions of a `.flow-meta.xml` file by stable node name. It produces a self-contained interactive HTML page and an optional `.diff.json`, named using the metadata filename or Flow API name, showing which nodes and edges were added, deleted, modified, or left alone, with per-property changes.

It's inspired by Google's [Flow Lens](https://github.com/google/flow-lens) and built for CI review of GitLab merge requests and GitHub pull requests. We render our own HTML instead of using PlantUML, Graphviz, or Mermaid.

Lightning pages get the same treatment. The package also ships [FlexiPageDelta](docs/flexipage.md), which diffs `.flexipage-meta.xml` files: regions, components, and facets, shown as an interactive outline with an optional wireframe so you can see _where_ on the page something changed. The `flexipage-delta`, `flexipage-delta-gitlab`, and `flexipage-delta-github` binaries install alongside the Flow ones.

See it in action:

- [Sample GitLab project with artifacts](https://gitlab.com/j.p.richter/flow-delta-example/-/merge_requests/)
- [Sample GitHub project with artifacts](https://github.com/Syntax-Syllogism/flow-delta-example/pulls)

## Quick start

Run it without installing:

```bash
npx @syntax-syllogism/flow-delta --old before.flow-meta.xml --new after.flow-meta.xml --out ./flow-delta-out
```

Open the generated `.html` file in a browser.

To render a single Flow as it is now, use an as-built snapshot:

```bash
npx @syntax-syllogism/flow-delta --as-built --file My_Flow.flow-meta.xml --out ./flow-delta-out
```

To install it permanently:

```bash
npm install -g @syntax-syllogism/flow-delta
flow-delta --old before.flow-meta.xml --new after.flow-meta.xml --out ./flow-delta-out
```

For Lightning pages:

```bash
npx flexipage-delta --old before.flexipage-meta.xml --new after.flexipage-meta.xml --out ./flexipage-delta-out
```

![As-built Flow snapshot in dark mode with type-colored element cards](docs/assets/flow-element-cards-snapshot.png)

## Usage

[docs/cli.md](docs/cli.md) lists every option for diff mode and as-built snapshots. [docs/flexipage.md](docs/flexipage.md) covers the FlexiPage CLI, its outline and wireframe output, and CI reporting.

All six CLI binaries support `--help` and `--version` (which prints the binary name and package version).

```bash
# File mode: compare two local files
npx @syntax-syllogism/flow-delta --old before.flow-meta.xml --new after.flow-meta.xml --out ./flow-delta-out --json

# Git mode: compare two refs in a repo
npx @syntax-syllogism/flow-delta --repo /path/to/sfdx-repo --from main --to feature-branch --path 'force-app/**/*.flow-meta.xml' --out ./flow-delta-out

# FlexiPage, with JSON output
npx flexipage-delta --old before.flexipage-meta.xml --new after.flexipage-meta.xml --out ./flexipage-delta-out --json
```

### CI reporting

The CI reporters read the `flow-delta-out/*.diff.json` files and post a sticky review comment. Install the package first. These binaries don't match the package name, so plain `npx` can't find them:

```bash
npm install @syntax-syllogism/flow-delta
npx flow-delta-gitlab --in flow-delta-out
npx flow-delta-github --in flow-delta-out
```

FlexiPageDelta has matching reporters. Use `flexipage-delta-gitlab` or `flexipage-delta-github` and point `--in` at `flexipage-delta-out`.

When changes are reverted, the CI reporters update the existing sticky comment with the current empty state. The GitHub reporters publish interactive diffs to the PR's **Artifacts** tab and accept `--artifact-urls <manifest.json>` for links you host yourself. The CI guide covers the GitHub preview settings, workflow recipes, and smoke tests. [Reviewer setup](docs/ci.md#reviewer-setup)

## For agents

Run `flow-delta agents install --agent codex --yes` from your project directory
to add usage guidance to `AGENTS.md` and copy the bundled skill. The same
`agents install` command is available on `flexipage-delta` and all four CI
reporters. Change into another project's directory to target it. Setup needs no
`npx` or network access: it copies the bundled skill itself and prompts for
agent selection and confirmation when you omit `--agent` and `--yes`.

Use one input mode per command. Conflicting mode flags exit with code `1`. Git comparisons warn when a pattern matches neither ref.

Use `--format md` for a readable report or `--format json` for structured output (`flow-delta/compact@1`). Both print to stdout without writing report files by default. In compact JSON, a comparison can change only flow resources (formulas, variables, and so on), so read `resourceChanges` as well as `nodes` and `edges`.

```bash
flow-delta --repo . --from origin/main --to HEAD --path 'force-app/**/*.flow-meta.xml' --changed-only --format md
flow-delta --as-built --file force-app/main/default/flows/My_Flow.flow-meta.xml --format md
```

[Agent guide](https://syntax-syllogism.com/flow-delta/docs/agents/) · [Documentation index (llms.txt)](https://syntax-syllogism.com/flow-delta/docs/llms.txt)

## Development

From a clone, FlowDelta runs as a TypeScript CLI through `tsx`. There's no build step:

```bash
npm install
npm test                 # parser, semantic diff, render, and CLI suites
npm run render:fixtures  # render all Flow and FlexiPage fixtures
npm run render:fixtures -- flow       # Flow only
npm run render:fixtures -- flexipage  # FlexiPage only
npx tsx src/cli.ts --old before.flow-meta.xml --new after.flow-meta.xml --out ./flow-delta-out --json
```

For architecture, testing, and the vendored-parser policy, start with [docs/architecture.md](docs/architecture.md). The full index is in [docs/](docs/).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md).

## Security

See [SECURITY.md](SECURITY.md) to report a vulnerability.

## License

[MIT](LICENSE) © Jacob Richter. This covers the code FlowDelta's authors wrote.

FlowDelta also vendors the Flow parser (`src/parser/`) from Google's [Flow Lens](https://github.com/google/flow-lens), which is licensed under the [Apache License 2.0](LICENSE-APACHE). Those files keep their original headers. See [`NOTICE`](NOTICE) for attribution and provenance, and [docs/vendoring.md](docs/vendoring.md) for the policy.
