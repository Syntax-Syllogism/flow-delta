---
name: flow-delta
description: Compare or explain Salesforce Flow metadata from local XML, Git refs, or an authenticated org using FlowDelta.
---

# flow-delta

Use the input mode that matches the task.

```bash
flow-delta --old before/Case_Routing.flow-meta.xml --new after/Case_Routing.flow-meta.xml --format md
flow-delta --repo . --from origin/main --to HEAD --path 'force-app/**/*.flow-meta.xml' --changed-only --format json
flow-delta --org dev --flow Case_Routing --from-version 6 --to-version 7 --format json
```

For an execution outline, use a single version.

```bash
flow-delta --as-built --file force-app/main/default/flows/Case_Routing.flow-meta.xml --format md
flow-delta --as-built --repo . --at HEAD --path 'force-app/**/*.flow-meta.xml' --format md
flow-delta --as-built --org dev --flow Case_Routing --format md
```

The org snapshot defaults to the highest active version, falling back to the highest version. Add `--flow-version 7` to select one explicitly. Org comparisons with `--format` need both version numbers. Sign in with the Salesforce CLI before running org mode. `FLOW_DELTA_SF_CLI=auto` prefers `sfd` and falls back to `sf`. Set `FLOW_DELTA_DEBUG=1` for fallback details.

Use Markdown for reading and compact JSON (`flow-delta/compact@1`) for parsing. Walk the JSON snapshot's `edges` for control flow. A comparison can change only flow resources (formulas, variables, and so on), so read `resourceChanges` as well as `nodes` and `edges`. Omit `--out` and `--json` for stdout-only reports. Use `--out flow-delta-out --json` to produce the HTML and `*.diff.json` artifacts a CI reporter consumes.

Exit 0 includes successful comparisons with no changes. On exit 1, check stderr for invalid input or runtime errors. A Git run can emit some successful Flow results before failing. If no Git files match, check the refs and quoted glob. Keep `--interactive` for terminal use without `--format`.
