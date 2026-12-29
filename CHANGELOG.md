# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0/).

## [Unreleased]

## [0.14.2] - 2026-12-29

### Fixed

- Retry throttled GitHub PR artifact uploads (`429` and `403` secondary rate limits) with up to 2 minutes of waiting per reporter, so large pull requests keep their artifact links
- Reject conflicting mode flags on the FlexiPage CLI instead of silently choosing one
- Resolve seven outstanding tech-debt findings

## [0.14.1] - 2026-12-24

### Changed

- Internal maintenance and tooling updates

## [0.14.0] - 2026-12-24

### Added

- Report added, deleted, and modified flow resources across `formulas`, `constants`, `variables`, `choices`, `textTemplates`, `dynamicChoiceSets`, and `stages` in CLI summaries, compact Markdown/JSON (`flow-delta/compact@1`), `.diff.json`, HTML Artifacts (Resources tab and popover), and GitHub/GitLab CI comments
- Treat resource-only changes as non-zero in CI reporters and add a `Resources (+/-/~)` column between `Flow Attributes` and `Diff`; existing `.diff.json` files without the three resource summary counts are accepted as `0`

### Changed

- Lower the minimum Node.js version from 24 to 22
- Contributors are asked to open issues instead of pull requests

### Fixed

- Report a reordered `filters` list on an element whose `filterLogic` is numbered (for example `1 AND 2`), since the numbers refer to filters by position; filters under `and`, `or`, or no `filterLogic` are still sorted so a no-op save stays silent

### Security

- Patched vulnerable transitive dependencies

## [0.13.0] - 2026-12-16

### Added

- Publish FlowDelta renders as GitHub pull request artifacts

### Changed

- Copy bundled skills directly during `agents install` and confirm before replacing modified skills unless `--yes` is set
- Use `FLOW_DELTA_OUT_DIR` and `FLEXIPAGE_DELTA_OUT_DIR` for their respective CI reporters, with `FLOW_LENS_OUT_DIR` as a fallback for Flow reporters
- Install the pinned FlowDelta package once in the GitLab example and synchronize its version range alongside the GitHub example

### Fixed

- Match files at the base level of Git metadata globs containing `**/`
- Skip malformed and other-product diff files in CI reporters with a warning that names the file

## [0.12.1] - 2026-12-15

### Added

- Added an `agents install` command to the flow-delta and flexipage-delta CLIs that installs AGENTS.md guidance and bundled agent skills into a project

## [0.12.0] - 2026-12-01

### Changed

- **Breaking:** Require Node.js 24 or later, matching the Node version that CI and the OIDC trusted-publishing workflow use
- Name Flow and FlexiPage artifacts from metadata paths or API names; CI reporters use the artifact filename for links
- Validate Flow CLI mode flags and warn when Git comparison patterns match neither ref
- Git comparisons use repository-root paths and show renames as removals and additions
- Refresh existing GitHub and GitLab comments after changes are reverted
- Paginate comment lookup for GitHub and GitLab
- Require the HMAC signing secret in the example Worker before it reads private artifacts
- Bundle typed browser scripts and styles into offline Flow and FlexiPage artifacts

### Fixed

- Include wait event, scheduled, and fault connectors in Flow diffs, including edges reachable through those connectors
- Allow up to 64 MiB of subprocess output from Git and Salesforce CLIs
- Reject unsafe Salesforce CLI arguments on Windows
- Update the FlexiPage GitHub comment endpoint
- Keep the GitHub Actions example's version pin in sync with releases
- Check formatting, Markdown, and the built entrypoints in CI
- Pin the publish workflow's npm version

## [0.11.0] - 2026-11-29

### Added

- Added `--format md|json` to print compact Flow diffs and as-built snapshots to stdout
- Added Markdown outline output for explaining as-built Flows
- Added an agent guide, a generated `llms.txt` index for the docs site, and a quick reference in the packaged README

### Changed

- Org mode uses `sfd` when available and falls back to `sf` automatically
- The docs site `llms.txt` now comes from the shared docs theme (0.5.0) instead of a project script. Its content is unchanged

### Fixed

- Fixed the GitHub Actions example's version pin, which now targets `^0.10`

## [0.10.0] - 2026-11-21

### Added

- Added type-aware element cards to Flow HTML artifacts, so each element is shown as a card that reflects its type

### Fixed

- Fixed the docs site build on Windows, where the docs content path was misread as a URL

## [0.9.4] - 2026-11-17

### Changed

- Internal maintenance and tooling updates

## [0.9.3] - 2026-10-30

### Changed

- Internal maintenance and tooling updates

## [0.9.2] - 2026-10-30

### Added

- Version output via `--version` on all six CLI binaries

### Fixed

- Crashes when passing an unknown command-line flag

### Security

- Updated `nanoid` in the docs site to resolve a high-severity Dependabot alert

## [0.9.1] - 2026-09-30

### Changed

- Documentation rewritten in plain language for improved clarity

## [0.9.0] - 2026-09-02

### Added

- Add as-built flow snapshots

### Fixed

- Fix snapshot rendering issues

## [0.8.1] - 2026-08-31

### Changed

- Updated documentation theme to 0.3.0 with blue accent styling

### Added

- As-built Flow snapshot artifacts from local files, Salesforce org versions,
  and git refs

## [0.8.0] - 2026-08-04

### Added

- FlexiPage component detail schemas for high-signal property changes
- FlexiPage facet canonicalization with stable paths and unique names
- FlowDelta documentation site

### Changed

- Internal release tooling and repository guidance updates

## [0.7.1] - 2026-07-20

### Added

- Share metadata and Git IO across CLIs
- Reduce Flow artifact client payload

### Fixed

- System theme handling
- Restore Flow node keyboard activation
- Align Flow shell with client DTO

## [0.7.0] - 2026-07-19

### Added

- Salesforce org flow mode

### Changed

- Improved CI report previews

## [0.6.2] - 2026-07-18

### Added

- Add FlexiPage wireframe rollups
- Support nested Dynamic Forms diffs

## [0.6.0] - 2026-07-16

### Added

- Restored project typechecking
- Extended smoke test pipelines with FlexiPage metadata support
- Template-aware wireframe rendering for FlexiPage
- Selective fixture rendering for Flow and FlexiPage
- FlexiPage semantic diff pipeline

### Fixed

- FlexiPage side panel hide and show behavior now matches Flow artifacts

## [0.5.1] - 2026-07-13

### Changed

- Internal maintenance and tooling updates

## [0.5.0] - 2026-07-10

### Added

- Floating changes tab (replaces flow-level banner)
- Dark mode for rendered artifacts

## [0.4.3] - 2026-07-08

### Fixed

- Fixed npm issues

## [0.4.2] - 2026-07-08

### Changed

- Internal maintenance and tooling updates

## [0.4.1] - 2026-07-08

### Changed

- Internal maintenance and tooling updates

## [0.4.0] - 2026-07-08

### Added

- GitHub live artifact rendering
- GitHub PR-comment reporting
- Flow-level attribute diffs

## [0.3.0] - 2026-06-30

### Added

- Schema hints for snapshot panels
- Rendering of added and deleted node snapshots
- Comprehensive documentation guides

### Changed

- Grouping of generic scalar settings

### Fixed

- GitLab report tests now work on Windows

## [0.2.0] - 2026-06-13

### Added

- Collapsible Side Panel
- Tables for changes in nodes

### Changed

- Made start and end nodes a little more recognizable as such.

## [0.1.1] - 2026-06-08

### Fixed

- Fixed npm-style symlinks

## [0.1.0] - 2026-06-08

### Added

- FlowLens MVP: Semantic visual diff for Salesforce Flows
- GitLab MR reporting integration
- glab CLI integration
- Package publishing support with build script
- --changed-only filter to git mode

### Changed

- Updated guidance and documentation

### Fixed

- glab CLI prompt handling
