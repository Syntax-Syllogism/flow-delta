---
name: flexipage-delta
description: Review semantic changes to Salesforce Lightning pages from local FlexiPage XML or Git refs using FlexiPageDelta.
---

# flexipage-delta

Compare a pair of local Lightning page metadata files or review changed pages between two Git refs.

```bash
flexipage-delta --old before/Account_Record_Page.flexipage-meta.xml --new after/Account_Record_Page.flexipage-meta.xml --json
flexipage-delta --repo . --from origin/main --to HEAD --path 'force-app/**/*.flexipage-meta.xml' --changed-only --json
```

Open the HTML in `flexipage-delta-out` to review changes to page attributes, regions, and components. Use `--out` to choose another directory. `--json` also writes a `*.diff.json` file per page for structured analysis and use by FlexiPage CI reporters.

Exit 0 includes successful comparisons with no changes. On exit 1, inspect stderr for the affected file or invalid input. If a Git run produces no files, check the refs and the metadata glob. Retrieve org metadata to local XML first if your inputs are in Salesforce.
