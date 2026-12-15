---
name: flow-delta-gitlab
description: Publish Salesforce Flow semantic diffs as a sticky GitLab merge request comment with flow-delta-gitlab.
---

# flow-delta-gitlab

Generate the HTML and `*.diff.json` artifacts before running the reporter in CI.

```bash
flow-delta --repo . --from origin/main --to HEAD --path 'force-app/**/*.flow-meta.xml' --changed-only --out flow-delta-out --json
flow-delta-gitlab --in flow-delta-out
```

The reporter reads `*.diff.json` from `--in` and creates or updates the comment on the merge request. Run it when the task calls for publishing the report.

Run in a merge request pipeline. Provide `CI_API_V4_URL`, `CI_PROJECT_ID`, `CI_MERGE_REQUEST_IID`, `CI_PROJECT_URL`, and `CI_JOB_ID`. Store a project or group access token with `api` scope in the CI variable `FlowDelta_GITLAB_TOKEN`. Publish `flow-delta-out` as job artifacts so the comment's HTML links resolve.

On exit 1, check stderr for malformed artifacts, missing CI variables, or API errors. For an authorization error, verify the token scope and availability in the merge request pipeline.
