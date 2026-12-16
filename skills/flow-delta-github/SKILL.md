---
name: flow-delta-github
description: Publish Salesforce Flow semantic diffs as a sticky GitHub pull request comment with flow-delta-github.
---

# flow-delta-github

Generate the HTML and `*.diff.json` artifacts before running the reporter in CI.

```bash
flow-delta --repo . --from origin/main --to HEAD --path 'force-app/**/*.flow-meta.xml' --changed-only --out flow-delta-out --json
flow-delta-github --in flow-delta-out
```

The reporter reads `*.diff.json` from `--in` and creates or updates the comment on the pull request. Run it when the task calls for publishing the report.

Run on a pull request event or pass `--pr 42`. Set `GITHUB_REPOSITORY`, `GITHUB_RUN_ID`, and `GITHUB_TOKEN` with `pull-requests: write` permission. GitHub Actions provides the repository and run IDs. The reporter publishes one HTML artifact per changed flow to the pull request. Reviewers enable **Pull Request Artifacts** and **Show preview by default** in GitHub. Upload `flow-delta-out` as a workflow artifact for downloads. With `--artifact-urls manifest.json`, matching rows show the hosted **View** link and a **PR artifact** link when publishing succeeds.

A missing PR number skips the comment. On exit 1, check stderr for malformed artifacts, missing inputs, or API errors. For an authorization error, check the token permissions and whether the PR came from a fork.
