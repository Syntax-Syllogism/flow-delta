---
name: flexipage-delta-github
description: Publish Lightning page semantic diffs as a sticky GitHub pull request comment with flexipage-delta-github.
---

# flexipage-delta-github

Generate the HTML and `*.diff.json` artifacts before running the reporter in CI.

```bash
flexipage-delta --repo . --from origin/main --to HEAD --path 'force-app/**/*.flexipage-meta.xml' --changed-only --out flexipage-delta-out --json
flexipage-delta-github --in flexipage-delta-out
```

The reporter reads `*.diff.json` from `--in` and creates or updates the comment on the pull request. Run it when the task calls for publishing the report.

Run on a pull request event or pass `--pr 42`. Set `GITHUB_REPOSITORY`, `GITHUB_RUN_ID`, and `GITHUB_TOKEN` with `pull-requests: write` permission. GitHub Actions provides the repository and run IDs. The reporter publishes one HTML artifact per changed page to the pull request. Reviewers enable **Pull Request Artifacts** and **Show preview by default** in GitHub. Upload `flexipage-delta-out` as a workflow artifact for downloads. With `--artifact-urls manifest.json`, matching rows show the hosted **View** link and a **PR artifact** link when publishing succeeds.

A missing PR number skips the comment. On exit 1, check stderr for malformed artifacts, missing inputs, or API errors. For an authorization error, check the token permissions and whether the PR came from a fork.
