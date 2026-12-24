import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { main } from "../src/cli.ts";
import { diffModel } from "../src/diff/diff-model.ts";
import type { SfRunner } from "../src/io/read-flow-from-org.ts";
import { buildModel } from "../src/model/build-model.ts";
import { extractFlowHeader } from "../src/model/flow-header.ts";
import { extractFlowResources } from "../src/model/flow-resources.ts";
import { FlowParser } from "../src/parser/flow_parser.ts";
import { buildCompact, renderCompactJson, renderCompactMarkdown, type CompactDocument } from "../src/render/compact.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const fixtures = join(root, "fixtures", "diff");
const before = join(fixtures, "modify_decision", "before.flow-meta.xml");
const after = join(fixtures, "modify_decision", "after.flow-meta.xml");
const fileArgs = ["--old", before, "--new", after];
const snapshotArgs = ["--as-built", "--file", after];

async function fixtureDiff(name: string) {
  const [oldModel, newModel] = await Promise.all(
    ["before", "after"].map(async (side) => {
      const xml = readFileSync(join(fixtures, name, `${side}.flow-meta.xml`), "utf8");
      const model = buildModel(await new FlowParser(xml).generateFlowDefinition());
      model.header = await extractFlowHeader(xml);
      model.resources = await extractFlowResources(xml);
      return model;
    }),
  );
  return diffModel(oldModel, newModel);
}

for (const name of readdirSync(fixtures, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)) {
  test(`compact document preserves changed items and counts for ${name}`, async () => {
    const diff = await fixtureDiff(name);
    const [flow] = buildCompact([diff], new Map(), "test").flows;
    assert.deepEqual(flow.summary, diff.summary);
    assert.deepEqual(flow.flowChanges, diff.flowChanges ?? []);
    assert.deepEqual(flow.resourceChanges, diff.resourceChanges ?? []);
    assert.deepEqual(
      flow.nodes.map(({ id }) => id),
      diff.nodes.filter(({ status }) => status !== "unchanged").map(({ id }) => id),
    );
    const edges = diff.edges.filter(({ status }) => status !== "unchanged").map(({ id: _id, ...edge }) => edge);
    assert.deepEqual(flow.edges, edges);
    for (const node of flow.nodes) {
      assert.equal("before" in node || "after" in node, false);
      if (node.status === "modified") {
        assert.ok(node.changes?.length);
        assert.ok(node.changeSummary);
      } else {
        assert.ok(node.summary);
        assert.equal(node.changes, undefined);
      }
    }

    const markdown = renderCompactMarkdown(buildCompact([diff], new Map(), "test"));
    if (["modify_decision", "add_node", "bump_api_version"].includes(name)) {
      assert.equal(markdown, readFileSync(join(root, "test", "goldens", `${name}.compact.md`), "utf8"));
    }
    if (name === "noop_save") {
      assert.deepEqual(flow.nodes, []);
      assert.match(markdown, /: no changes\n$/);
    }
    if (name === "fault_path") {
      assert.deepEqual(
        flow.edges.filter(({ kind }) => kind === "fault").map(({ status }) => status),
        ["added"],
      );
      assert.match(markdown, /\(fault\)/);
    }
    if (name === "rewire_connector") {
      assert.equal(flow.edges.filter(({ status }) => status === "added").length, 3);
      assert.equal(flow.edges.filter(({ status }) => status === "deleted").length, 3);
    }
    if (name === "modify_resources") {
      assert.equal(flow.resourceChanges.length, 9);
      assert.match(markdown, /· resources \+1 −1 ~7\n/);
      assert.match(markdown, /### Resources\n/);
      assert.match(markdown, /- \*\*DueDate\*\* \(formula, modified\)/);
      assert.match(markdown, /`expression`: `TODAY\(\) \+ 7` → `TODAY\(\) \+ 30`/);
      assert.match(markdown, /- \*\*AddedConst\*\* \(constant, added\)/);
      assert.match(markdown, /- \*\*RemovedVar\*\* \(variable, deleted\)/);
    }
  });
}

test("Markdown truncates long scalar values and JSON preserves them in full", async () => {
  const diff = await fixtureDiff("modify_decision");
  const value = "x".repeat(2003);
  const node = diff.nodes.find(({ status }) => status === "modified")!;
  node.changes = [{ path: "formula", before: null, after: value }];
  const document = buildCompact([diff], new Map(), "test");
  assert.ok(renderCompactMarkdown(document).includes(`\`${"x".repeat(2000)}…[truncated 3 chars]\``));
  assert.equal(
    (JSON.parse(renderCompactJson(document)) as CompactDocument).flows[0].nodes[0].changes?.[0].after,
    value,
  );
});

test("Markdown truncates nested strings in object-valued changes and JSON preserves them in full", async () => {
  const diff = await fixtureDiff("modify_decision");
  const oldFormula = "x".repeat(2003);
  const newFormula = "y".repeat(2005);
  const node = diff.nodes.find(({ status }) => status === "modified")!;
  node.changes = [
    {
      path: "rules[0]",
      before: { formula: oldFormula },
      after: { conditions: [{ formula: newFormula, enabled: true }] },
    },
  ];
  const document = buildCompact([diff], new Map(), "test");
  const markdown = renderCompactMarkdown(document);
  assert.ok(
    markdown.includes(
      `\`{"formula":"${"x".repeat(2000)}…[truncated 3 chars]"}\` → ` +
        `\`{"conditions":[{"formula":"${"y".repeat(2000)}…[truncated 5 chars]","enabled":true}]}\``,
    ),
  );
  assert.deepEqual(
    (JSON.parse(renderCompactJson(document)) as CompactDocument).flows[0].nodes[0].changes,
    node.changes,
  );
});

function tempDir(t: { after: (cleanup: () => void) => void }) {
  const cwd = mkdtempSync(join(tmpdir(), "flow-delta-compact-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  return cwd;
}

async function run(args: string[], cwd: string, runner?: SfRunner) {
  const originalCwd = process.cwd();
  const originalExitCode = process.exitCode;
  const originalLog = console.log;
  const originalError = console.error;
  let stdout = "";
  let stderr = "";
  try {
    process.chdir(cwd);
    process.exitCode = 0;
    console.log = (line) => {
      stdout += `${line}\n`;
    };
    console.error = (line) => {
      stderr += `${line}\n`;
    };
    await main(args, runner);
    return { stdout, stderr, exitCode: process.exitCode };
  } finally {
    process.chdir(originalCwd);
    process.exitCode = originalExitCode;
    console.log = originalLog;
    console.error = originalError;
  }
}

function parseCompact(result: Awaited<ReturnType<typeof run>>) {
  assert.equal(result.exitCode, 0, result.stderr);
  const document = JSON.parse(result.stdout) as CompactDocument;
  assert.equal(document.schema, "flow-delta/compact@1");
  return document;
}

test("file mode emits compact stdout within the size budget and skips artifacts", async (t) => {
  const cwd = tempDir(t);
  const result = await run([...fileArgs, "--format", "json"], cwd);
  const [flow] = parseCompact(result).flows;
  assert.equal(flow.nodes.length, 1);
  assert.deepEqual(
    flow.nodes[0].changes?.map(({ path }) => path),
    ["rules[0].conditions[1]"],
  );
  assert.ok(Buffer.byteLength(result.stdout) < 1200);
  assert.match(result.stderr, /^modify_decision: nodes 0 added, 0 deleted, 1 modified/);
  assert.deepEqual(readdirSync(cwd), []);

  const markdown = await run([...fileArgs, "--format", "md"], cwd);
  assert.equal(markdown.exitCode, 0, markdown.stderr);
  assert.equal(markdown.stdout, readFileSync(join(root, "test/goldens/modify_decision.compact.md"), "utf8"));
});

test("explicit output options preserve the existing HTML and JSON artifacts", async (t) => {
  const cwd = tempDir(t);
  const defaultOut = join(cwd, "flow-delta-out");
  const plain = await run([...fileArgs, "--json"], cwd);
  assert.equal(plain.exitCode, 0, plain.stderr);
  const files = ["after.diff.json", "after.html"];
  assert.deepEqual(readdirSync(defaultOut).sort(), files);
  const originals = files.map((file) => readFileSync(join(defaultOut, file)));
  rmSync(defaultOut, { recursive: true });

  const formatted = await run([...fileArgs, "--format", "json", "--json"], cwd);
  parseCompact(formatted);
  assert.match(formatted.stderr, /Artifacts written to /);
  assert.deepEqual(readdirSync(defaultOut).sort(), files);
  assert.deepEqual(
    files.map((file) => readFileSync(join(defaultOut, file))),
    originals,
  );

  const explicit = await run([...fileArgs, "--format", "json", "--out", "custom"], cwd);
  parseCompact(explicit);
  const customOut = join(cwd, "custom");
  assert.deepEqual(readdirSync(customOut), ["after.html"]);
  assert.deepEqual(readFileSync(join(customOut, "after.html")), originals[1]);
});

test("format validation keeps stdout empty and creates no artifacts", async (t) => {
  const cwd = tempDir(t);
  for (const [args, expected] of [
    [["--format", "xml"], "--format must be md or json.\nRun flow-delta --help for usage.\n"],
    [["--format", "md", "--interactive"], "--format cannot be combined with --interactive\n"],
    [
      ["--format", "json", "--org", "dev"],
      "Org mode with --format requires --flow, --from-version, and --to-version.\n",
    ],
  ] as const) {
    assert.deepEqual(await run([...args], cwd), { stdout: "", stderr: expected, exitCode: 1 });
  }
  assert.deepEqual(readdirSync(cwd), []);
});

test("Git mode aggregates flows in one document and handles an empty changed-only run", async (t) => {
  const cwd = tempDir(t);
  const git = (...args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe" });
  git("init", "-q");
  git("config", "user.name", "FlowDelta Tests");
  git("config", "user.email", "tests@example.com");
  for (const file of ["a.flow-meta.xml", "b.flow-meta.xml"]) copyFileSync(before, join(cwd, file));
  git("add", ".");
  git("commit", "-qm", "before");
  for (const file of ["a.flow-meta.xml", "b.flow-meta.xml"]) copyFileSync(after, join(cwd, file));
  git("commit", "-qam", "after");
  const gitArgs = ["--repo", cwd, "--path", "*.flow-meta.xml", "--changed-only", "--to", "HEAD"];
  const args = [...gitArgs, "--from", "HEAD~"];
  const { flows } = parseCompact(await run([...args, "--format", "json"], cwd));
  assert.deepEqual(
    flows.map(({ source }) => source),
    ["a.flow-meta.xml", "b.flow-meta.xml"].map((path) => ({
      kind: "git",
      from: "HEAD~",
      to: "HEAD",
      path,
    })),
  );
  const markdown = await run([...args, "--format", "md"], cwd);
  assert.equal(markdown.exitCode, 0, markdown.stderr);
  assert.equal(markdown.stdout.match(/^## modify_decision:/gm)?.length, 2);

  const asBuiltGit = ["--as-built", "--repo", cwd, "--at", "HEAD", "--path", "*.flow-meta.xml", "--format"];
  const snapshot = parseCompact(await run([...asBuiltGit, "json"], cwd));
  assert.equal(snapshot.flows.length, 2);
  assert.ok(snapshot.flows.every(({ mode }) => mode === "snapshot"));
  copyFileSync(join(root, "fixtures", "parse", "loop_wait.flow-meta.xml"), join(cwd, "b.flow-meta.xml"));
  git("commit", "-qam", "distinct outlines");
  const outlines = await run([...asBuiltGit, "md"], cwd);
  const fileOutline = await run([...snapshotArgs, "--format", "md"], cwd);
  const loopOutline = readFileSync(join(root, "test", "goldens", "outline", "loop_wait.md"), "utf8");
  assert.equal(outlines.exitCode, 0, outlines.stderr);
  assert.equal(outlines.stdout, fileOutline.stdout + "\n" + loopOutline);

  const emptyArgs = [...gitArgs, "--from", "HEAD", "--format"];
  assert.deepEqual(parseCompact(await run([...emptyArgs, "json"], cwd)).flows, []);
  assert.deepEqual(await run([...emptyArgs, "md"], cwd), { stdout: "No Flow changes.\n", stderr: "", exitCode: 0 });
  assert.equal(existsSync(join(cwd, "flow-delta-out")), false);
});

test("as-built file mode reports present nodes and connectors", async (t) => {
  const cwd = tempDir(t);
  const [flow] = parseCompact(await run([...snapshotArgs, "--format", "json"], cwd)).flows;
  assert.equal(flow.mode, "snapshot");
  assert.equal(flow.nodes.length, 7);
  assert.equal(flow.edges.length, 7);
  assert.ok(flow.nodes.every(({ status, summary }) => status === "present" && summary));
  assert.ok(flow.edges.every(({ status }) => status === "present"));
  assert.deepEqual(flow.source, { kind: "file", new: after });

  const md = await run([...snapshotArgs, "--format", "md"], cwd);
  assert.equal(md.exitCode, 0, md.stderr);
  assert.match(md.stdout, /^## modify_decision \(Record-Triggered Flow, InvalidDraft\)\n\n```text\nTrigger: Account/);
  assert.match(md.stdout, /^1\. Get Children — Get records:/m);
  assert.match(md.stdout, /^  On error:\n    \d+\. Error on Get Children — Custom Error:/m);
  assert.deepEqual(readdirSync(cwd), []);
});

test("org diffs and snapshots keep Salesforce progress off stdout", async (t) => {
  const cwd = tempDir(t);
  const retrieveDirs: string[] = [];
  t.after(() => retrieveDirs.forEach((dir) => rmSync(dir, { force: true, recursive: true })));
  const runner: SfRunner = (args, workDir) => {
    if (args[0] === "data") {
      const records = [1, 2].map((VersionNumber) => ({
        Definition: { DeveloperName: "My_Flow" },
        VersionNumber,
        Status: "Active",
      }));
      return JSON.stringify({ status: 0, result: { records } });
    }
    assert.ok(workDir);
    retrieveDirs.push(workDir);
    const files = args
      .filter((arg) => arg.startsWith("Flow:"))
      .map((metadata) => {
        const fullName = metadata.slice("Flow:".length);
        const filePath = `force-app/${fullName}.flow-meta.xml`;
        copyFileSync(fullName.endsWith("-1") ? before : after, resolve(workDir, filePath));
        return { fullName, filePath };
      });
    return JSON.stringify({ status: 0, result: { files } });
  };

  const org = ["--org", "dev", "--flow", "My_Flow"];
  const diff = [...org, "--from-version", "1", "--to-version", "2"];
  const json = await run([...diff, "--format", "json", "--keep"], cwd, runner);
  const [flow] = parseCompact(json).flows;
  assert.deepEqual(flow.source, { kind: "org", org: "dev", fromVersion: 1, toVersion: 2 });
  assert.match(json.stderr, /Retrieved Flow versions kept in /);
  const markdown = await run([...diff, "--format", "md"], cwd, runner);
  assert.equal(markdown.exitCode, 0, markdown.stderr);
  assert.match(markdown.stdout, /^## modify_decision: 1 modified/);

  const snapshot = await run(["--as-built", ...org, "--format", "json"], cwd, runner);
  const [current] = parseCompact(snapshot).flows;
  assert.equal(current.mode, "snapshot");
  assert.deepEqual(current.source, { kind: "org", org: "dev", toVersion: 2 });
  const outline = await run(["--as-built", ...org, "--format", "md"], cwd, runner);
  assert.equal(outline.exitCode, 0, outline.stderr);
  assert.match(
    outline.stdout,
    /^## modify_decision \(Record-Triggered Flow, v2, InvalidDraft\)\n\n```text\nTrigger: Account/,
  );
  assert.match(outline.stderr, /retrieving Flow My_Flow version 2/);
  assert.ok(retrieveDirs.slice(1).every((dir) => !existsSync(dir)));
  assert.deepEqual(readdirSync(cwd), []);
});
