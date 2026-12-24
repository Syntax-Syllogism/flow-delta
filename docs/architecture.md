---
title: Architecture
description: FlowDelta pipeline, module responsibilities, and invariants.
---

# Architecture

FlowDelta turns Salesforce Flow metadata into a semantic visual diff or an as-built snapshot. The pipeline is a straight line:

```
XML (old) ─┐
           ├─► parser ─► GraphModel ─┐
XML (new) ─┘     ├─► header ──────────┤─► FlowDiff ─► layout ─► HTML + optional diff.json
                 └─► resources ───────┘
                          (build-model)         (diff-model)  (render)
```

Snapshot mode takes one XML input through the same model, layout, and HTML steps. `buildSnapshotDiff` produces the present nodes and edges before rendering.

FlexiPageDelta is a sibling pipeline in the same package. It parses `.flexipage-meta.xml` with `xml2js`, builds an ordered `PageModel` tree, diffs regions and components into a `PageDiff`, and renders an offline outline with an optional template wireframe. Its module map and invariants are in [flexipage.md](flexipage.md).

**The core principle:** work on the _normalized model_, never the rendered diagram or the raw XML. A cosmetic save (moved coordinates, reordered elements) must produce zero diff. Comparison mode shows logic changes, and snapshot mode keeps the current normalized state.

## Modules (`src/`)

| Module                                                          | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `parser/flow_parser.ts`, `parser/flow_types.ts`                 | **Vendored** parser (Apache-2.0). Turns `.flow-meta.xml` into a `ParsedFlow` with typed node collections, a `nameToNode` map, and `transitions` (BFS from start). Don't edit. See [vendoring.md](vendoring.md).                                                                                                                                                                                                                                      |
| `io/read-metadata.ts`                                           | Synchronous XML reader for local paths and Git refs. Returns `null` when a path is absent at a ref (added or deleted metadata). See [metadata-io.md](metadata-io.md).                                                                                                                                                                                                                                                                                |
| `io/git.ts`                                                     | Injectable `GitRunner`, the default `execFileSync("git", ...)` adapter, and missing-at-ref error classification. See [metadata-io.md](metadata-io.md).                                                                                                                                                                                                                                                                                               |
| `io/discover-git-metadata.ts`                                   | Shared Git discovery (full-tree or changed-only), separator normalization, literal and glob matching, and sorted, de-duplicated output. See [metadata-io.md](metadata-io.md).                                                                                                                                                                                                                                                                        |
| `io/read-flow-from-org.ts`                                      | Lists Flow versions and retrieves chosen historical versions as metadata XML through one temporary project scaffold. Uses `sfd` when available and falls back to the Salesforce CLI (`sf`), per `FLOW_DELTA_SF_CLI`. See [cli.md](cli.md#org-mode-compare-two-versions-from-salesforce). Never handles credentials.                                                                                                                                  |
| `model/graph-model.ts`                                          | Our normalized types: `GraphNode`, `GraphEdge`, `GraphModel`, `NodeType`. `GraphModel.header` holds curated flow-root attributes and `GraphModel.resources` holds flow resources when raw XML is available.                                                                                                                                                                                                                                          |
| `model/flow-header.ts`                                          | A thin, non-vendored extractor for selected `<Flow>` root scalars: `status`, `processType`, `runInMode`, `apiVersion`, `triggerOrder`, `description`, `interviewLabel`, `isTemplate`. Parses raw XML with `xml2js`. Malformed or headerless XML gives `{}`.                                                                                                                                                                                          |
| `model/flow-resources.ts`                                       | Non-vendored extractor for seven `<Flow>` resource collections: `formulas`, `constants`, `variables`, `choices`, `textTemplates`, `dynamicChoiceSets`, `stages`. Parses raw XML with `xml2js`, normalizes singleton and nested lists, canonicalizes properties, and lets parse errors throw.                                                                                                                                                         |
| `model/build-model.ts`                                          | `ParsedFlow → GraphModel`. **Canonicalization lives here.**                                                                                                                                                                                                                                                                                                                                                                                          |
| `diff/deep-diff.ts`                                             | Generic recursive `{path, before, after}` diff of two values.                                                                                                                                                                                                                                                                                                                                                                                        |
| `model/node-summary.ts`                                         | Element display names and one-line summaries for node properties and changes.                                                                                                                                                                                                                                                                                                                                                                        |
| `diff/diff-model.ts`                                            | `GraphModel × GraphModel → FlowDiff`, plus `buildSnapshotDiff` for one-model snapshots with present nodes and edges and provenance metadata. The model summary helpers populate `NodeDiff.summary` in `diff.json`.                                                                                                                                                                                                                                   |
| `render/layout.ts`                                              | Deterministic layered, top-down layout with `elkjs`. Positions are computed at build time and baked into the artifact. Element card sizes (`cardSize`) come from the label and caption.                                                                                                                                                                                                                                                              |
| `render/section-schemas.ts`                                     | Per-node-type schemas that group property changes into semantic sections (such as "Outcomes" for decisions) and say how to render them: lines, table, or grouped table.                                                                                                                                                                                                                                                                              |
| `render/render-html.ts`                                         | The Flow SVG canvas, element cards (glyph tiles, labels, captions, status badges), and semantic detail content, handed to the shared shell. Embeds a compact client DTO with pre-rendered detail HTML and geometry-only layouts, and uses section schemas while rendering. No network or runtime dependencies. See [render.md](render.md).                                                                                                           |
| `render/compact.ts`                                             | Agent-facing compact report for `--format`: changed nodes, edges, Flow attributes, and flow resources only, with `buildCompact` and Markdown or JSON serializers (`flow-delta/compact@1`). Markdown for as-built snapshots delegates to `outline.ts`. A separate shape from `FlowDiff`, which is unchanged. See [cli.md](cli.md#output-for-scripts-and-agents---format).                                                                             |
| `render/outline.ts`                                             | Execution outline for `--as-built --format md`. Walks the `GraphModel` from the start element (decisions, loops, waits, fault paths, merge points) and renders indented Markdown, reusing connector details from the parsed Flow without changing `GraphEdge`. Not a parse contract. See [cli.md](cli.md#explain-a-flow).                                                                                                                            |
| `ci/report-core.ts`                                             | Reporting core shared by both products and platforms: vocabulary-driven comment rendering, result loading, zero-summary checks, sticky-note helpers, artifact URLs, and path and table utilities. See [ci.md](ci.md) and [flexipage.md](flexipage.md).                                                                                                                                                                                               |
| `ci/gitlab-adapter.ts`, `ci/github-adapter.ts`                  | Platform API code for the reporters: auth headers, paginated note or comment listing (100 per page), sticky-note upserts, and artifact URLs. GitLab finds the token user with `/user`, then uses `PUT` or `POST`. GitHub matches on the marker only, then uses `PATCH` or `POST`. See [ci.md](ci.md).                                                                                                                                                |
| `ci/github-pr-artifacts.ts`                                     | Publishes each changed HTML render to the PR's **Artifacts** tab through the GitHub artifacts API, named by label and file and bound to the PR head SHA when known. Returns the PR artifact URL per file. A 409, 413, or 422 skips that file. Any other failure stops publishing for the run, and affected rows fall back to the workflow run. See [ci.md](ci.md#artifact-link).                                                                     |
| `ci/gitlab-report.ts`                                           | Reads `*.diff.json` (through `report-core`), builds the sticky GitLab MR comment, and hands it to `gitlab-adapter.ts`. See [ci.md](ci.md).                                                                                                                                                                                                                                                                                                           |
| `ci/github-report.ts`                                           | The same core, shaped for GitHub. Hands the sticky PR comment to `github-adapter.ts`, which matches on the marker only (no `/user` call). See [ci.md](ci.md).                                                                                                                                                                                                                                                                                        |
| `render/browser/`, `render/browser-assets.ts`                   | Client scripts and CSS for the artifacts: `flow.ts` (node selection and the detail panel), `flexipage.ts`, and `shell.ts`, `shell-head.ts`, and `settings.ts` (theme, view, and filter controls, with storage keys). esbuild bundles them at build time, and `browserAsset(name)` inlines them, so artifacts stay offline. See [render.md](render.md).                                                                                               |
| `render/artifact-geometry.ts`, `render/artifact-client-data.ts` | Shared SVG geometry (`edgePath`, `measureVisibleBounds`, `fitViewBoxRect`) used by the initial render and the browser client. `artifact-client-data.ts` builds the client DTO embedded in each Flow artifact.                                                                                                                                                                                                                                        |
| `util/file-name.ts`                                             | `artifactStem` and `gitArtifactEntries`: output file stems for metadata paths, with sanitization, a short hash when the name changes, and a collision check. Other helpers: `version.ts`, `escape-html.ts`, `is-main-module.ts`. See [cli.md](cli.md#output).                                                                                                                                                                                        |
| `util/agents-install.ts`                                        | `agents install` setup shared by all six executables. Copies `skills/<bin>/SKILL.md` natively into the selected project skill directories, asking first unless `--yes` is passed, then writes the managed block in the target `AGENTS.md`. Dispatched before each CLI parses its other arguments. See [agents.md](agents.md).                                                                                                                        |
| `util/agent-skill-paths.ts`                                     | The agent ID to project-skill-directory table (for example `codex` to `.agents/skills`, `claude-code` to `.claude/skills`), plus the home-directory markers and project checks used for agent detection.                                                                                                                                                                                                                                             |
| `cli.ts`                                                        | Entry point and `main()`. Flag parsing lives in `cli/options.ts`, which returns a `RunMode` union and rejects conflicting modes before reading input. `cli/file-mode.ts`, `git-mode.ts`, `org-mode.ts`, and `snapshot-mode.ts` run each mode, and `cli/artifacts.ts` writes the output. `cli-prompt.ts` is the interactive Flow and version picker. With `--format`, the compact report goes to stdout and progress to stderr. See [cli.md](cli.md). |

FlexiPage modules:

| Module                                                                    | What it does                                                                                                                                                                                                                                                                         |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `flexipage/parse.ts`                                                      | XML adapter that builds a raw `PageModel` and applies canonicalization.                                                                                                                                                                                                              |
| `flexipage/canonicalize-page.ts`                                          | Pure transformation: stable facet-path canonicalization (transitive), GUID-free identity, and unique region names.                                                                                                                                                                   |
| `flexipage/page-model.ts`                                                 | Ordered-tree types for page headers, regions, items, and recursive property values.                                                                                                                                                                                                  |
| `flexipage/diff-page.ts`                                                  | Collision-free canonical-region matching, identifier-aware LCS item matching, breadcrumbs, and header and region metadata diffs.                                                                                                                                                     |
| `flexipage/component-schemas.ts`                                          | Hand-curated component-name registry that turns high-signal property changes into labeled groups, with humanized and generic fallbacks.                                                                                                                                              |
| `flexipage/render-outline.ts`, `render/render-html.ts`, `render/shell.ts` | The two renderers supply product-specific canvases and client state to one offline artifact shell. The shell owns filters, theme controls, panel chrome, and wireframe view switching. FlexiPage schema enrichment is presentation-only and stays out of `PageDiff` and `diff.json`. |
| `flexipage/render-wireframe.ts`, `template-geometry.ts`                   | Registry-driven template placement, nested stacks, slot reconciliation, handling of removed and unplaced content, and top-level change rollups.                                                                                                                                      |
| `flexipage-cli.ts`                                                        | File and git orchestration for `flexipage-delta`.                                                                                                                                                                                                                                    |

Delivery extras:

- `scripts/build.mjs` emits the published entrypoints: `dist/cli.js`, `dist/gitlab-report.js`, `dist/github-report.js`, `dist/flexipage-cli.js`, `dist/flexipage-gitlab-report.js`, and `dist/flexipage-github-report.js`.
- `examples/gitlab-ci.yml` and `examples/github-actions.yml` are the documented recipes for MR and PR pipelines.
- [`publishing.md`](publishing.md) covers the npm package shape and release checks.

## Shared artifact shell

`src/render/shell.ts` is the single source of truth for the document chrome both products use. The browser code it inlines lives in `src/render/browser/`. The shell owns:

- the doctype;
- the inline theme and view bootstrap (`browser/shell-head.ts`), which reads and persists the theme (`flow-delta-theme`);
- the four filter controls and their `flowdelta:view-mode` event contract (`browser/shell.ts`);
- the collapsible, resizable detail panel;
- the optional Outline/Wireframe preference (`flow-delta-view`), stored by `browser/settings.ts`.

It contains no Flow- or FlexiPage-specific canvas logic. `src/render/render-html.ts` supplies the Flow SVG, the semantic panel content, the flow-level banner, and Flow-specific styles. `src/render/browser/flow.ts` is the Flow graph interaction client. The FlexiPage outline renderer supplies its outline and wireframe content and its own client, `src/render/browser/flexipage.ts`. Both share one offline shell and keep independent canvas behavior.

## Invariants that must hold

These rules carry the product's behavior. Changing one changes what FlowDelta does. `test/semantic-diff.test.ts` covers them.

### 1. Node identity is the Flow element `<name>`

Nodes match across versions by `name`, the stable API name, not by position. A renamed element therefore reads as a delete plus an add. Rename detection is out of scope. `build-model` synthesizes a `start` node (`FLOW_START`) and a single `END` node so terminal edges have a target. The model follows connector fields in the parser’s node map from Start, including wait events, scheduled paths, and faults. Scheduled and wait branches carry their branch names in edge IDs, with a positional fallback for unnamed branches.

### 2. Canonicalization (in `build-model.ts`)

A node's diff-able `properties` come from a `structuredClone` followed by a strip pass:

- **`TOP_LEVEL_KEYS`** are removed from the node root: `name`, `label`, `locationX`, `locationY`, `elementSubtype`, `diffStatus`. Coordinates are the main cosmetic noise, and stripping them is what makes a no-op save produce zero diff.
- **`EDGE_KEYS`** are removed at every level: `connector`, `faultConnector`, `defaultConnector`, `nextValueConnector`, `noMoreValuesConnector`. Connectors are graph **edges**, not node properties.
- **`UNORDERED_ARRAY_KEYS`** are sorted with a stable stringify, so order-insensitive collections don't read as changes: `capabilityTypes`, `choiceReferences`, `dataTypeMappings`, `filters`, `inputParameters`, `outputParameters`, `processMetadataValues`. This is an **allowlist**. Order-sensitive arrays (decision `rules`, `assignmentItems`, `conditions`) stay positional. If a real no-op save shows a spurious `modified` on a reordered array, add its key here.
- **`filters` with a numbered `filterLogic`** such as `1 AND 2` stay in document order instead of being sorted. The numbers refer to filters by position, so reordering them changes the meaning; the exception applies to elements and flow resources alike. A bare `and`, `or`, or an absent `filterLogic` (whose default is `and`) does not depend on order, so those filters are still sorted.

### 3. Edge identity includes `kind`

An edge id is `` `${from}->${to}#${kind}#${label}` ``, where `kind` is `fault` or `normal`. Without `kind`, a fault connector and a normal connector between the same two nodes would collide, and one would be lost.

### 4. Flow-level header attributes are diffed separately

The vendored parser stays untouched. It parses many Flow-root fields, but `build-model.ts` works on the parser's element graph and stays focused on nodes and edges. The CLI already has the raw XML, so it attaches `GraphModel.header` by calling `extractFlowHeader(xml)` after the model is built.

Only a curated set of scalars is compared: `status`, `processType`, `runInMode`, `apiVersion`, `triggerOrder`, `description`, `interviewLabel`, and `isTemplate`. Changes show up in `FlowDiff.flowChanges` and increase `summary.changedFlowAttributes`. If one side has no header (the whole flow was added or deleted), header diffing is skipped, because the node-level add or delete already carries the signal.

### 5. Flow resources are diffed separately

The vendored parser does not keep Flow resources on `ParsedFlow`. The CLI and comment preview attach `GraphModel.resources` by calling `extractFlowResources(xml)` on the raw XML. Seven collections are compared: `formulas`, `constants`, `variables`, `choices`, `textTemplates`, `dynamicChoiceSets`, and `stages`.

Resources match on `(kind, name)`, with `name` removed from `properties` and `description` preserved. Singleton collections and nested `filters`, `outputAssignments`, and `processMetadataValues` are normalized to arrays. Canonicalization reuses `stripNodeProperties` from `build-model.ts`, keeping `filters` in document order when `filterLogic` is anything other than `and` or `or`. Unlike `extractFlowHeader`, `extractFlowResources` throws on malformed XML rather than swallowing errors and reporting zero changes.

Changes appear in `FlowDiff.resourceChanges` and in `summary.addedResources`, `summary.removedResources`, and `summary.modifiedResources`. Whole-flow adds and deletes in Git mode compare against `emptyModel()` (`resources: []`), so all resources are listed as added or removed.

### 6. Per-property deltas are generic

`deepDiff` recurses through the structure and reports each changed leaf as `{path, before, after}`, for example `rules[0].conditions[1]`. There's no per-node-type mapping. It works the same on every element type.

### 7. The artifact is offline-safe

`render-html.ts` emits one HTML file with inline SVG, CSS, and JS, and **no** external URLs (a test asserts this). Layout is precomputed. The browser only pans, zooms, and fills the side panel.

The HTML embeds a client-oriented DTO, not the full `FlowDiff`: node and edge status and identity, server-rendered node detail HTML, and baked geometry for the `union`, `after`, and `before` views. The optional neighboring `*.diff.json` is the full, machine-readable `FlowDiff` that CI reporters and debugging tools use.

## What's out of scope

- Only the curated flow-level scalars and seven resource collections above are diffed. Root `processMetadataValues` and `startElementReference` stay out.
- Flow-level headers aren't rendered for whole-flow adds and deletes. The graph-level add or delete is the signal reviewers see (resources are still listed for whole-flow adds and deletes).
- Resources are not marked on referencing graph elements, and resources are not included in as-built snapshots or outlines.
- Subflows are opaque nodes, and there's no rename detection.

For rationale and roadmap, see the work items `fl-semantic-diff-render-mvp` and `fl-gitlab-ci-mr-comment`, and the topic docs in `docs/`.
