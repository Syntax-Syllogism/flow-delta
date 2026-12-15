---
name: flexipage-delta-gitlab
description: Publish Lightning page semantic diffs as a sticky GitLab merge request comment with flexipage-delta-gitlab.
---

# flexipage-delta-gitlab

Generate the HTML and `*.diff.json` artifacts before running the reporter in CI.

```bash
flexipage-delta --repo . --from origin/main --to HEAD --path 'force-app/**/*.flexipage-meta.xml' --changed-only --out flexipage-delta-out --json
flexipage-delta-gitlab --in flexipage-delta-out
```

The reporter reads `*.diff.json` from `--in` and creates or updates the comment on the merge request. Run it when the task calls for publishing the report.

Run in a merge request pipeline. Provide `CI_API_V4_URL`, `CI_PROJECT_ID`, `CI_MERGE_REQUEST_IID`, `CI_PROJECT_URL`, and `CI_JOB_ID`. Store a project or group access token with `api` scope in the CI variable `FlowDelta_GITLAB_TOKEN`. Publish `flexipage-delta-out` as job artifacts so the comment's HTML links resolve.

On exit 1, check stderr for malformed artifacts, missing CI variables, or API errors. For an authorization error, verify the token scope and availability in the merge request pipeline.
