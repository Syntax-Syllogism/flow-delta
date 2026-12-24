import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import {
  buildComment,
  findStickyNote,
  flexiPageReporter,
  flowReporter,
  isZeroSummary,
  loadArtifactUrls,
  readFlexiPageResults,
  readResults,
  resolveArtifactUrl,
  resolveInputDir,
  type FlowResult,
} from "../src/ci/report-core.ts";

test("buildComment renders a marker, table, escaped flow names, and commit footer", () => {
  const results: FlowResult[] = [
    {
      flowName: "TA | Case | InsertAuroraTag",
      summary: {
        addedNodes: 1,
        removedNodes: 0,
        modifiedNodes: 2,
        addedEdges: 3,
        removedEdges: 4,
        changedFlowAttributes: 0,
        addedResources: 0,
        removedResources: 0,
        modifiedResources: 0,
      },
      artifactUrl: "https://example.test/one",
    },
    {
      flowName: "Another Flow",
      summary: {
        addedNodes: 0,
        removedNodes: 1,
        modifiedNodes: 0,
        addedEdges: 0,
        removedEdges: 1,
        changedFlowAttributes: 0,
        addedResources: 0,
        removedResources: 0,
        modifiedResources: 0,
      },
      artifactUrl: "https://example.test/two",
    },
  ];

  const comment = buildComment(results, { commitSha: "abcdef1234567890" });

  assert.match(comment, /^<!-- FlowDelta:report -->/);
  assert.match(comment, /## 🔍 FlowDelta — 2 flows changed/);
  assert.match(
    comment,
    /\| Flow \| Nodes \(\+\/-\/~\) \| Edges \(\+\/-\) \| Flow Attributes \(\+\/-\/~\) \| Resources \(\+\/-\/~\) \| Diff \|/,
  );
  assert.match(
    comment,
    /TA \\| Case \\| InsertAuroraTag \| \+1 \/ −0 \/ ~2 \| \+3 \/ −4 \| \+0 \/ −0 \/ ~0 \| \+0 \/ −0 \/ ~0 \| \[View\]\(https:\/\/example\.test\/one\) \|/,
  );
  assert.match(
    comment,
    /Another Flow \| \+0 \/ −1 \/ ~0 \| \+0 \/ −1 \| \+0 \/ −0 \/ ~0 \| \+0 \/ −0 \/ ~0 \| \[View\]\(https:\/\/example\.test\/two\) \|/,
  );
  assert.match(comment, /Commit: `abcdef1`/);
});

test("buildComment renders the empty-state message when there are no changed flows", () => {
  const comment = buildComment([]);
  assert.match(comment, /No Flow changes in this MR/);
});

test("buildComment shows a Flow Attributes count when nodes and edges are unchanged", () => {
  const comment = buildComment([
    {
      flowName: "Header Only",
      summary: {
        addedNodes: 0,
        removedNodes: 0,
        modifiedNodes: 0,
        addedEdges: 0,
        removedEdges: 0,
        changedFlowAttributes: 1,
        addedResources: 0,
        removedResources: 0,
        modifiedResources: 0,
      },
      flowChanges: [{ path: "status", before: "Active", after: "Draft" }],
      artifactUrl: "https://example.test/header",
    },
  ]);

  assert.match(
    comment,
    /Header Only \| \+0 \/ −0 \/ ~0 \| \+0 \/ −0 \| \+0 \/ −0 \/ ~1 \| \+0 \/ −0 \/ ~0 \| \[View\]\(https:\/\/example\.test\/header\) \|/,
  );
});

test("buildComment defaults the Flow Attributes count to 0 when there are no flow-level changes", () => {
  const comment = buildComment([
    {
      flowName: "Nodes Only",
      summary: {
        addedNodes: 1,
        removedNodes: 0,
        modifiedNodes: 0,
        addedEdges: 0,
        removedEdges: 0,
        changedFlowAttributes: 0,
        addedResources: 0,
        removedResources: 0,
        modifiedResources: 0,
      },
      artifactUrl: "https://example.test/nodes-only",
    },
  ]);

  assert.match(
    comment,
    /Nodes Only \| \+1 \/ −0 \/ ~0 \| \+0 \/ −0 \| \+0 \/ −0 \/ ~0 \| \+0 \/ −0 \/ ~0 \| \[View\]\(https:\/\/example\.test\/nodes-only\) \|/,
  );
});

test("isZeroSummary treats flow-level attributes and resources as changes", () => {
  const zero = {
    addedNodes: 0,
    removedNodes: 0,
    modifiedNodes: 0,
    addedEdges: 0,
    removedEdges: 0,
    changedFlowAttributes: 0,
    addedResources: 0,
    removedResources: 0,
    modifiedResources: 0,
  };
  assert.equal(isZeroSummary(zero), true);
  assert.equal(isZeroSummary({ ...zero, changedFlowAttributes: 1 }), false);
  assert.equal(isZeroSummary({ ...zero, addedResources: 1 }), false);
  assert.equal(isZeroSummary({ ...zero, removedResources: 1 }), false);
  assert.equal(isZeroSummary({ ...zero, modifiedResources: 1 }), false);
});

test("loadArtifactUrls and resolveArtifactUrl use manifest URLs with fallback", () => {
  const dir = mkdtempSync(join(tmpdir(), "flow-delta-urls-"));
  const manifest = join(dir, "urls.json");
  writeFileSync(
    manifest,
    JSON.stringify({
      "Test_Flow.html": "https://artifacts.example/Test_Flow.html",
      "Other_Flow.html": "javascript:alert(1)",
      "Bad_Flow.html": 42,
    }),
    "utf8",
  );

  const urls = loadArtifactUrls(manifest);

  assert.deepEqual(loadArtifactUrls(), {});
  assert.deepEqual(loadArtifactUrls(join(dir, "missing.json")), {});
  assert.equal(
    resolveArtifactUrl("Test_Flow", urls, "https://github.example/run"),
    "https://artifacts.example/Test_Flow.html",
  );
  assert.equal(resolveArtifactUrl("Other_Flow", urls, "https://github.example/run"), "https://github.example/run");
  assert.equal(resolveArtifactUrl("Bad_Flow", urls, "https://github.example/run"), "https://github.example/run");
});

test("loadArtifactUrls falls back to an empty manifest for empty or malformed input", () => {
  const dir = mkdtempSync(join(tmpdir(), "flow-delta-bad-urls-"));
  const emptyManifest = join(dir, "empty.json");
  const malformedManifest = join(dir, "malformed.json");
  const arrayManifest = join(dir, "array.json");
  writeFileSync(emptyManifest, "", "utf8");
  writeFileSync(malformedManifest, "{", "utf8");
  writeFileSync(arrayManifest, "[]", "utf8");

  assert.deepEqual(loadArtifactUrls(emptyManifest), {});
  assert.deepEqual(loadArtifactUrls(malformedManifest), {});
  assert.deepEqual(loadArtifactUrls(arrayManifest), {});
});

test("findStickyNote matches marker notes only for the current author", () => {
  const notes = [
    { id: 1, body: "<!-- FlowDelta:report -->\nold", author: { id: 99 } },
    { id: 2, body: "<!-- FlowDelta:report -->\nother", author: { id: 10 } },
    { id: 3, body: "noise", author: { id: 99 } },
  ];

  assert.equal(findStickyNote(notes, "<!-- FlowDelta:report -->", 10)?.id, 2);
  assert.equal(findStickyNote(notes, "<!-- FlowDelta:report -->", 99)?.id, 1);
  assert.equal(findStickyNote(notes, "<!-- FlowDelta:report -->", 123), undefined);
});

test("findStickyNote matches by marker only when no author id is given", () => {
  const notes = [
    { id: 1, body: "noise" },
    { id: 2, body: "<!-- FlowDelta:report -->\nold" },
  ];

  assert.equal(findStickyNote(notes, "<!-- FlowDelta:report -->")?.id, 2);
});

const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));

function tempBuildRoot(t: TestContext): string {
  const root = mkdtempSync(join(tmpdir(), "flow-delta-build-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "scripts"));
  copyFileSync(join(repoRoot, "scripts/build.mjs"), join(root, "scripts/build.mjs"));
  copyFileSync(join(repoRoot, "package.json"), join(root, "package.json"));
  const linkType = process.platform === "win32" ? "junction" : "dir";
  symlinkSync(join(repoRoot, "src"), join(root, "src"), linkType);
  symlinkSync(join(repoRoot, "skills"), join(root, "skills"), linkType);
  symlinkSync(join(repoRoot, "node_modules"), join(root, "node_modules"), linkType);
  return root;
}

test("package metadata keeps the published bins and build artifacts aligned", async (t) => {
  const buildRoot = tempBuildRoot(t);
  await import(pathToFileURL(join(buildRoot, "scripts/build.mjs")).href);

  const packageJson = JSON.parse(readFileSync(join(buildRoot, "package.json"), "utf8")) as {
    bin?: Record<string, string>;
    files?: string[];
  };
  assert.deepEqual(packageJson.bin, {
    "flow-delta": "dist/cli.js",
    "flow-delta-gitlab": "dist/gitlab-report.js",
    "flow-delta-github": "dist/github-report.js",
    "flexipage-delta": "dist/flexipage-cli.js",
    "flexipage-delta-gitlab": "dist/flexipage-gitlab-report.js",
    "flexipage-delta-github": "dist/flexipage-github-report.js",
  });
  assert.ok(packageJson.files?.includes("dist"));
  assert.ok(packageJson.files?.includes("NOTICE"));
  assert.ok(packageJson.files?.includes("LICENSE"));
  assert.ok(packageJson.files?.includes("LICENSE-APACHE"));

  const cliBundle = readFileSync(join(buildRoot, "dist", "cli.js"), "utf8");
  const gitlabBundle = readFileSync(join(buildRoot, "dist", "gitlab-report.js"), "utf8");
  const githubBundle = readFileSync(join(buildRoot, "dist", "github-report.js"), "utf8");
  assert.ok(cliBundle.startsWith("#!/usr/bin/env node"));
  assert.ok(gitlabBundle.startsWith("#!/usr/bin/env node"));
  assert.ok(githubBundle.startsWith("#!/usr/bin/env node"));

  const originalLog = console.log;
  const logs: string[] = [];
  console.log = (...args: unknown[]) => logs.push(args.join(" "));
  try {
    const { main: cliMain } = await import(pathToFileURL(join(buildRoot, "dist", "cli.js")).href);
    const { main: gitlabMain } = await import(pathToFileURL(join(buildRoot, "dist", "gitlab-report.js")).href);
    const { main: githubMain } = await import(pathToFileURL(join(buildRoot, "dist", "github-report.js")).href);
    await cliMain(["--help"]);
    await gitlabMain(["--help"]);
    await githubMain(["--help"]);
  } finally {
    console.log = originalLog;
  }

  assert.ok(logs.some((line) => line.includes("flow-delta --old")));
  assert.ok(logs.some((line) => line.includes("flow-delta-gitlab --in")));
  assert.ok(logs.some((line) => line.includes("flow-delta-github --in")));
});

test("published bins execute through npm-style symlinks", async (t) => {
  const buildRoot = tempBuildRoot(t);
  await import(pathToFileURL(join(buildRoot, "scripts/build.mjs")).href);

  const binDir = mkdtempSync(join(tmpdir(), "flow-delta-bin-"));
  const cliBin = join(binDir, "flow-delta");
  const gitlabBin = join(binDir, "flow-delta-gitlab");
  const githubBin = join(binDir, "flow-delta-github");
  linkBin(join(buildRoot, "dist", "cli.js"), cliBin);
  linkBin(join(buildRoot, "dist", "gitlab-report.js"), gitlabBin);
  linkBin(join(buildRoot, "dist", "github-report.js"), githubBin);

  assert.match(execFileSync(process.execPath, [cliBin, "--help"], { encoding: "utf8" }), /flow-delta --old/);
  assert.match(execFileSync(process.execPath, [gitlabBin, "--help"], { encoding: "utf8" }), /flow-delta-gitlab --in/);
  assert.match(execFileSync(process.execPath, [githubBin, "--help"], { encoding: "utf8" }), /flow-delta-github --in/);
});

function linkBin(target: string, linkPath: string): void {
  try {
    symlinkSync(target, linkPath, "file");
    return;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (process.platform !== "win32" || (code !== "EPERM" && code !== "EACCES")) {
      throw error;
    }
  }

  writeFileSync(
    linkPath,
    `#!/usr/bin/env node\nimport { main } from ${JSON.stringify(pathToFileURL(target).href)};\nvoid main();\n`,
    "utf8",
  );
}

test("reporters skip invalid and other-product diffs in shared output", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "flow-delta-mixed-report-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const warning = t.mock.method(console, "warn", () => {});
  const flow = {
    flowName: "Flow",
    summary: {
      addedNodes: 1,
      removedNodes: 0,
      modifiedNodes: 0,
      addedEdges: 0,
      removedEdges: 0,
      changedFlowAttributes: 0,
    },
  };
  const page = {
    pageName: "Page",
    summary: {
      addedComponents: 0,
      removedComponents: 0,
      modifiedComponents: 0,
      addedRegions: 0,
      removedRegions: 0,
      modifiedRegions: 0,
      changedPageAttributes: 1,
    },
  };
  for (const [file, value] of Object.entries({
    flow,
    page,
    "flow-noop": { ...flow, summary: { ...flow.summary, addedNodes: 0 } },
    "page-noop": { ...page, summary: { ...page.summary, changedPageAttributes: 0 } },
    "wrong-summary": { flowName: "Flow", summary: page.summary },
    "invalid-count": { ...flow, summary: { ...flow.summary, addedNodes: "1" } },
    "missing-summary": { pageName: "Broken" },
    "invalid-name": { ...page, pageName: 7 },
    "null-document": null,
  })) {
    writeFileSync(join(directory, `${file}.diff.json`), JSON.stringify(value));
  }
  writeFileSync(join(directory, "bad-json.diff.json"), "{");

  assert.deepEqual(
    readResults(directory).map(({ stem, flowName }) => [stem, flowName]),
    [["flow", "Flow"]],
  );
  const flowWarnings = warning.mock.calls.map(({ arguments: [message] }) => String(message));
  for (const file of ["page", "wrong-summary", "invalid-count", "null-document", "bad-json"]) {
    assert.ok(
      flowWarnings.some((message) => message.includes(join(directory, `${file}.diff.json`))),
      file,
    );
  }
  assert.ok(flowWarnings.every((message) => !message.includes("flow-noop.diff.json")));

  warning.mock.resetCalls();
  assert.deepEqual(
    readFlexiPageResults(directory).map(({ stem, pageName }) => [stem, pageName]),
    [["page", "Page"]],
  );
  const pageWarnings = warning.mock.calls.map(({ arguments: [message] }) => String(message));
  for (const file of ["flow", "missing-summary", "invalid-name", "null-document", "bad-json"]) {
    assert.ok(
      pageWarnings.some((message) => message.includes(join(directory, `${file}.diff.json`))),
      file,
    );
  }
  assert.ok(pageWarnings.every((message) => !message.includes("page-noop.diff.json")));
});

test("readResults accepts 0.13.0 diff files without resource counts and reports resource-only diffs", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "flow-delta-legacy-report-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const warning = t.mock.method(console, "warn", () => {});
  writeFileSync(
    join(directory, "legacy.diff.json"),
    JSON.stringify({
      flowName: "Legacy Flow",
      summary: {
        addedNodes: 1,
        removedNodes: 0,
        modifiedNodes: 0,
        addedEdges: 0,
        removedEdges: 0,
        changedFlowAttributes: 0,
      },
    }),
  );
  writeFileSync(
    join(directory, "resource-only.diff.json"),
    JSON.stringify({
      flowName: "Resource Only",
      summary: {
        addedNodes: 0,
        removedNodes: 0,
        modifiedNodes: 0,
        addedEdges: 0,
        removedEdges: 0,
        changedFlowAttributes: 0,
        addedResources: 0,
        removedResources: 0,
        modifiedResources: 1,
      },
    }),
  );
  writeFileSync(
    join(directory, "bad-resource.diff.json"),
    JSON.stringify({
      flowName: "Bad Resource",
      summary: {
        addedNodes: 1,
        removedNodes: 0,
        modifiedNodes: 0,
        addedEdges: 0,
        removedEdges: 0,
        changedFlowAttributes: 0,
        modifiedResources: "1",
      },
    }),
  );

  const results = readResults(directory).sort((a, b) => a.stem.localeCompare(b.stem));
  assert.deepEqual(
    results.map(({ stem, summary }) => ({ stem, summary })),
    [
      {
        stem: "legacy",
        summary: {
          addedNodes: 1,
          removedNodes: 0,
          modifiedNodes: 0,
          addedEdges: 0,
          removedEdges: 0,
          changedFlowAttributes: 0,
          addedResources: 0,
          removedResources: 0,
          modifiedResources: 0,
        },
      },
      {
        stem: "resource-only",
        summary: {
          addedNodes: 0,
          removedNodes: 0,
          modifiedNodes: 0,
          addedEdges: 0,
          removedEdges: 0,
          changedFlowAttributes: 0,
          addedResources: 0,
          removedResources: 0,
          modifiedResources: 1,
        },
      },
    ],
  );
  assert.equal(warning.mock.callCount(), 1);
  assert.match(String(warning.mock.calls[0].arguments[0]), /bad-resource\.diff\.json/);
});

test("reporters resolve explicit input, product overrides, Flow legacy override, then defaults", () => {
  const env = {
    FLOW_DELTA_OUT_DIR: "flow-product",
    FLEXIPAGE_DELTA_OUT_DIR: "page-product",
    FLOW_LENS_OUT_DIR: "legacy",
  };
  assert.equal(resolveInputDir(flowReporter, "explicit", env), "explicit");
  assert.equal(resolveInputDir(flexiPageReporter, "explicit", env), "explicit");
  assert.equal(resolveInputDir(flowReporter, undefined, env), "flow-product");
  assert.equal(resolveInputDir(flexiPageReporter, undefined, env), "page-product");
  assert.equal(
    resolveInputDir(flowReporter, undefined, { FLEXIPAGE_DELTA_OUT_DIR: "page", FLOW_LENS_OUT_DIR: "legacy" }),
    "legacy",
  );
  assert.equal(resolveInputDir(flowReporter, undefined, { FLEXIPAGE_DELTA_OUT_DIR: "page" }), "./flow-delta-out");
  assert.equal(
    resolveInputDir(flexiPageReporter, undefined, { FLOW_DELTA_OUT_DIR: "flow", FLOW_LENS_OUT_DIR: "legacy" }),
    "./flexipage-delta-out",
  );
});
