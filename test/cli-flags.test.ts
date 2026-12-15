import { artifactStem, gitArtifactEntries } from "../src/util/file-name.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test, type TestContext } from "node:test";
import { main as previewComment } from "../scripts/preview-comment.ts";
import { readFlexiPageResults, readResults } from "../src/ci/report-core.ts";
import { main as flowMain } from "../src/cli.ts";
import { main as flexipageMain } from "../src/flexipage-cli.ts";
import { main as flowGitLabMain } from "../src/ci/gitlab-report.ts";
import { main as flowGitHubMain } from "../src/ci/github-report.ts";
import { main as flexipageGitLabMain } from "../src/ci/flexipage-gitlab-report.ts";
import { main as flexipageGitHubMain } from "../src/ci/flexipage-github-report.ts";

const version = JSON.parse(await import("node:fs/promises").then(({ readFile }) => readFile("package.json", "utf8")))
  .version as string;
const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const decisionFixture = join(repoRoot, "fixtures/diff/modify_decision");

for (const [product, fixture, label] of [
  ["flow", "diff/add_node", "add_node"],
  ["flexipage", "flexipage-template/recordHomeSimpleViewTemplate", "YARP"],
] as const) {
  test(`Comment preview links the new ${product} metadata filename and displays its label`, async (t) => {
    const stdout = t.mock.method(console, "log", () => {});
    await previewComment([
      "--product",
      product,
      "--old",
      join(repoRoot, "fixtures", fixture, `before.${product}-meta.xml`),
      "--new",
      join(repoRoot, "fixtures", fixture, `after.${product}-meta.xml`),
    ]);

    assert.equal(stdout.mock.callCount(), 1);
    const comment = String(stdout.mock.calls[0].arguments[0]);
    const row = comment.split("\n").find((line) => line.startsWith(`| ${label} |`));
    assert.ok(row, `Expected a row for ${label} in:\n${comment}`);
    assert.ok(row.includes("[View](https://example.test/after.html)"), row);
  });
}

test("Flow CLI writes diff and snapshot artifacts using metadata filenames", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "flow-delta-cli-default-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const before = join(decisionFixture, "before.flow-meta.xml");
  const after = join(decisionFixture, "after.flow-meta.xml");
  const gitFile = "decision.flow-meta.xml";
  function git(...args: string[]) {
    const result = spawnSync("git", args, { cwd, encoding: "utf8" });
    assert.equal(result.status, 0, result.error?.message ?? result.stderr);
  }
  git("init", "-q");
  git("config", "user.name", "FlowDelta Tests");
  git("config", "user.email", "tests@example.com");
  copyFileSync(before, join(cwd, gitFile));
  git("add", gitFile);
  git("commit", "-qm", "before");
  copyFileSync(after, join(cwd, gitFile));
  git("commit", "-qam", "after");

  const diffSummary = "modify_decision: nodes 0 added, 0 deleted, 1 modified; edges 0 added, 0 deleted\n";
  const gitArgs = ["--from", "HEAD~", "--to", "HEAD", "--repo", cwd, "--path", gitFile, "--changed-only"];
  const golden = readFileSync(join(repoRoot, "test/goldens/modify_decision.diff.json"), "utf8").trimEnd();
  for (const [name, args, summary] of [
    ["file", ["--old", before, "--new", after], diffSummary],
    ["git", gitArgs, diffSummary],
    ["git-empty", ["--from", "HEAD", ...gitArgs.slice(2)], ""],
    ["snapshot", ["--as-built", "--file", after], "modify_decision: 7 elements, 7 connectors\n"],
  ] as const) {
    const out = join(cwd, name);
    const result = spawnSync(process.execPath, ["--import", "tsx", "src/cli.ts", ...args, "--out", out, "--json"], {
      cwd: repoRoot,
      encoding: "utf8",
    });
    assert.equal(result.status, 0, result.error?.message ?? result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, `${summary}Artifacts written to ${out}\n`);
    const stem = name === "git" ? "decision" : "after";
    assert.deepEqual(readdirSync(out).sort(), summary ? [`${stem}.diff.json`, `${stem}.html`] : []);
    if (name === "git-empty") continue;
    const html = readFileSync(join(out, `${stem}.html`), "utf8");
    if (summary === diffSummary) {
      assert.equal(readFileSync(join(out, `${stem}.diff.json`), "utf8"), golden);
      assert.match(html, /<svg id="flow-svg"/);
    }
    if (name === "snapshot") {
      const snapshot = JSON.parse(readFileSync(join(out, `${stem}.diff.json`), "utf8"));
      assert.equal(snapshot.mode, "snapshot");
      assert.equal(snapshot.snapshotMeta.source, `File ${after}`);
      assert.equal(snapshot.snapshotMeta.toolVersion, version);
      const { generatedAt } = snapshot.snapshotMeta;
      assert.equal(new Date(generatedAt).toISOString(), generatedAt);
      // Check the exact provenance before substituting values that vary across runs or checkouts.
      const escapedPath = after
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;");
      const provenance = `File ${escapedPath} · Generated ${generatedAt} · FlowDelta ${version}</footer>`;
      assert.ok(html.includes(provenance), "snapshot HTML includes the expected provenance");
    }
  }
});

const bins = [
  ["flow-delta", flowMain],
  ["flexipage-delta", flexipageMain],
  ["flow-delta-gitlab", flowGitLabMain],
  ["flow-delta-github", flowGitHubMain],
  ["flexipage-delta-gitlab", flexipageGitLabMain],
  ["flexipage-delta-github", flexipageGitHubMain],
] as const;

test("each CLI prints its package version without creating output", async () => {
  const originalCwd = process.cwd();
  const cwd = mkdtempSync(join(tmpdir(), "flow-delta-cli-version-"));
  const originalLog = console.log;
  const lines: string[] = [];
  console.log = (line?: unknown) => lines.push(String(line ?? ""));

  try {
    process.chdir(cwd);
    for (const [bin, main] of bins) {
      lines.length = 0;
      await main(["--version"]);
      assert.deepEqual(lines, [`${bin} ${version}`]);
      lines.length = 0;
      await main(["--bogus", "--version"]);
      assert.deepEqual(lines, [`${bin} ${version}`]);
    }
    assert.equal(existsSync(join(cwd, "flow-delta-out")), false);
    assert.equal(existsSync(join(cwd, "flexipage-delta-out")), false);
  } finally {
    process.chdir(originalCwd);
    console.log = originalLog;
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("main CLIs report unknown options without throwing or printing a stack", async () => {
  const originalError = console.error;
  const originalExitCode = process.exitCode;
  const errors: string[] = [];
  console.error = (line?: unknown) => errors.push(String(line ?? ""));

  try {
    for (const [bin, main] of [
      ["flow-delta", flowMain],
      ["flexipage-delta", flexipageMain],
    ] as const) {
      errors.length = 0;
      process.exitCode = 0;
      await assert.doesNotReject(main(["--bogus"]));
      assert.equal(process.exitCode, 1);
      assert.match(errors.join("\n"), new RegExp(`Run ${bin} --help for usage\\.`));
      assert.doesNotMatch(errors.join("\n"), /\bat\s+.*\(.*:\d+:\d+\)/);
    }
  } finally {
    console.error = originalError;
    process.exitCode = originalExitCode;
  }
});

test("built CLIs print their package version", { skip: !existsSync("dist/cli.js") }, () => {
  const distBins = [
    ["flow-delta", "cli.js"],
    ["flexipage-delta", "flexipage-cli.js"],
    ["flow-delta-gitlab", "gitlab-report.js"],
    ["flow-delta-github", "github-report.js"],
    ["flexipage-delta-gitlab", "flexipage-gitlab-report.js"],
    ["flexipage-delta-github", "flexipage-github-report.js"],
  ];
  for (const [bin, file] of distBins) {
    const result = spawnSync(process.execPath, [join(repoRoot, "dist", file), "--version"], {
      cwd: repoRoot,
      encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, `${bin} ${version}\n`, `${bin} output: ${JSON.stringify(result)}`);
    assert.equal(result.stderr, "");
  }
});

function setupProject(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "flow delta setup "));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const project = join(root, "sample project");
  const tools = join(root, "fake tools");
  mkdirSync(project);
  mkdirSync(tools);
  const fake = `
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
const agents = "AGENTS.md";
fs.appendFileSync("npx.jsonl", JSON.stringify({ cwd: process.cwd(), args }) + "\\n");
if (process.env.TEST_SKILLS === "fail") process.exit(7);
if (process.env.TEST_SKILLS === "cancel") {
  console.log("Installation cancelled");
  process.exit(0);
}
const skill = args[args.indexOf("--skill") + 1];
if (process.env.TEST_SKILLS === "skipped") {
  console.log("Done!");
  process.exit(0);
}
const target = path.join(".agents", "skills", skill);
fs.mkdirSync(target, { recursive: true });
fs.copyFileSync(path.join(args[3], "SKILL.md"), path.join(target, "SKILL.md"));
if (process.env.TEST_SKILLS === "edit") fs.appendFileSync(agents, "\\r\\nEdited during install.\\r\\n");
if (process.env.TEST_SKILLS === "block-write") fs.mkdirSync(agents);
console.log(skill + " (copied)");
console.log("Done!");
`;
  if (process.platform === "win32") {
    const npm = join(tools, "node_modules", "npm", "bin");
    mkdirSync(npm, { recursive: true });
    writeFileSync(join(tools, "npx.cmd"), "@exit /b 99\r\n");
    writeFileSync(join(npm, "npx-cli.js"), fake);
  } else {
    writeFileSync(join(tools, "npx"), `#!/usr/bin/env node\n${fake}`, { mode: 0o755 });
  }
  const agents = join(project, "AGENTS.md");
  const installed = join(project, ".agents", "skills");
  const log = join(project, "npx.jsonl");
  const manifest = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")) as { bin: Record<string, string> };
  const env = {
    PATH: [tools, dirname(process.execPath)].join(delimiter),
    SystemRoot: process.env.SystemRoot,
  };
  return {
    project,
    agents,
    installed,
    log,
    bins: Object.keys(manifest.bin),
    run(bin: string, args: string[], scenario?: string, missingNpx = false) {
      return spawnSync(process.execPath, [join(repoRoot, manifest.bin[bin]), ...args], {
        cwd: project,
        encoding: "utf8",
        env: { ...env, PATH: missingNpx ? "" : env.PATH, TEST_SKILLS: scenario },
      });
    },
  };
}

test("packaged entry points install and refresh their own skill without runtime credentials", (t) => {
  const build = spawnSync(process.execPath, ["scripts/build.mjs"], { cwd: repoRoot, encoding: "utf8" });
  assert.equal(build.status, 0, build.stderr);
  const { project, agents, installed, log, bins: names, run } = setupProject(t);
  for (const bin of names) {
    const help = run(bin, ["--help"], undefined, true);
    assert.equal(help.status, 0, help.stderr);
    assert.ok(help.stdout.includes(`${bin} agents install`));
    const setupHelp = run(bin, ["agents", "install", "--help"], undefined, true);
    assert.equal(setupHelp.status, 0, setupHelp.stderr);
    assert.match(setupHelp.stdout, /current project/);
  }
  assert.deepEqual(readdirSync(project), []);
  for (const bin of names) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = run(bin, ["agents", "install", "--agent", "codex", "--yes"]);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stderr, "");
    }
    const source = realpathSync(join(repoRoot, "skills", bin));
    const skill = readFileSync(join(installed, bin, "SKILL.md"), "utf8");
    assert.ok(skill.startsWith(`---\nname: ${bin}\ndescription: `));
    assert.equal(skill, readFileSync(join(source, "SKILL.md"), "utf8"));
    assert.equal(readFileSync(agents, "utf8").split(`<!-- ${bin}:agents:start -->`).length, 2);
    const calls = readFileSync(log, "utf8")
      .trimEnd()
      .split("\n")
      .slice(-2)
      .map((line) => JSON.parse(line));
    for (const { cwd, args } of calls) {
      assert.equal(realpathSync(cwd), realpathSync(project));
      assert.deepEqual(args, [
        "--yes",
        "skills@1.11.0",
        "add",
        source,
        "--skill",
        bin,
        "--project",
        "--copy",
        "--no-lockfile",
        "--no-gitignore",
        "--agent",
        "codex",
        "--yes",
      ]);
    }
  }
  assert.deepEqual(readdirSync(installed).sort(), names.sort());
  assert.deepEqual(readdirSync(project).sort(), [".agents", "AGENTS.md", "npx.jsonl"]);
});

test("agent setup validates instructions and preserves CRLF, mode and edits during installation", (t) => {
  const { agents, log, run } = setupProject(t);
  const bin = "flow-delta";
  const start = "<!-- flow-delta:agents:start -->";
  const end = "<!-- flow-delta:agents:end -->";
  const args = ["agents", "install"];
  for (const invalid of [
    start,
    `${end}\n${start}\n`,
    `${start}\n${end}\n${end}\n`,
    `${start}\n<!-- flexipage-delta:agents:start -->\n${end}\n`,
    Buffer.from([0xff]),
  ]) {
    writeFileSync(agents, invalid);
    const result = run(bin, args);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /markers|UTF-8/);
    assert.deepEqual(readFileSync(agents), Buffer.from(invalid));
  }
  const invalidAgent = run(bin, [...args, "--agent="]);
  assert.equal(invalidAgent.status, 1);
  assert.match(invalidAgent.stderr, /agent ID/);
  assert.equal(existsSync(log), false);

  rmSync(agents);
  writeFileSync(agents, `\uFEFF# My project\r\n\r\n${start}\r\nOld content\r\n${end}\r\n\r\nKeep this.\r\n`, {
    mode: 0o640,
  });
  const mode = statSync(agents).mode;
  const result = run(bin, args, "edit");
  assert.equal(result.status, 0, result.stderr);
  const content = readFileSync(agents, "utf8");
  assert.ok(content.startsWith(`\uFEFF# My project\r\n\r\n${start}\r\n### flow-delta`));
  assert.ok(content.endsWith(`${end}\r\n\r\nKeep this.\r\n\r\nEdited during install.\r\n`));
  assert.doesNotMatch(content, /(?<!\r)\n|Old content/);
  assert.equal(statSync(agents).mode, mode);
  assert.deepEqual(JSON.parse(readFileSync(log, "utf8")).args.slice(4), [
    "--skill",
    bin,
    "--project",
    "--copy",
    "--no-lockfile",
    "--no-gitignore",
  ]);
});

test("agent setup reports missing npx, cancellation, child failure and a write failure, then retries", (t) => {
  const { agents, installed, run } = setupProject(t);
  const bin = "flow-delta";
  const args = ["agents", "install", "--agent", "codex", "--yes"];
  const missing = run(bin, args, undefined, true);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /Install Node\.js with npm/);
  for (const [scenario, message] of [
    ["fail", /code 7/],
    ["cancel", /cancelled/],
    ["skipped", /did not confirm completion/],
  ] as const) {
    const result = run(bin, args, scenario);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, message);
    assert.equal(existsSync(agents), false);
  }
  const partial = run(bin, args, "block-write");
  assert.equal(partial.status, 1);
  assert.match(partial.stderr, /skill installed successfully/);
  assert.ok(existsSync(join(installed, bin, "SKILL.md")));
  rmSync(agents, { recursive: true });
  writeFileSync(agents, "# Existing project\n");
  const retry = run(bin, args);
  assert.equal(retry.status, 0, retry.stderr);
  assert.ok(readFileSync(agents, "utf8").startsWith("# Existing project\n\n<!-- flow-delta:agents:start -->"));
  assert.deepEqual(readdirSync(installed), [bin]);
});

test("agent setup preserves symlinked instructions", { skip: process.platform === "win32" }, (t) => {
  const { project, agents, log, run } = setupProject(t);
  const target = join(project, "existing.md");
  writeFileSync(target, "# Existing project\n");
  symlinkSync(target, agents);
  const result = run("flow-delta", ["agents", "install"]);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /regular file/);
  assert.equal(readFileSync(target, "utf8"), "# Existing project\n");
  assert.equal(existsSync(log), false);
});

test("Flow CLI rejects flags belonging to other input modes before creating output", (t) => {
  const out = mkdtempSync(join(tmpdir(), "flow-delta-conflicting-"));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const target = join(out, "artifacts");
  for (const [args, expected] of [
    [["--old", "old.xml", "--new", "new.xml", "--org", "dev"], /Conflicting mode flags/],
    [["--from", "before", "--to", "after", "--repo", ".", "--path", "*.xml", "--keep"], /Conflicting mode flags/],
    [["--old", "old.xml", "--new", "new.xml", "--changed-only"], /Conflicting mode flags/],
    [["--org", "dev", "--flow-version", "1"], /--flow-version requires --as-built/],
    [["--as-built", "--file", "flow.xml", "--at", "HEAD"], /exactly one input form/],
  ] as const) {
    const result = spawnSync(process.execPath, ["--import", "tsx", "src/cli.ts", ...args, "--out", target], {
      cwd: repoRoot,
      encoding: "utf8",
    });
    assert.equal(result.status, 1, result.error?.message ?? result.stderr);
    assert.match(result.stderr, expected);
    assert.equal(result.stdout, "");
    assert.equal(existsSync(target), false);
  }
});

test("Flow and FlexiPage Git artifacts preserve same-label, Unicode and repeated basenames", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "flow-delta-colliding-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) => {
    const result = spawnSync("git", args, { cwd, encoding: "utf8" });
    assert.equal(result.status, 0, result.error?.message ?? result.stderr);
  };
  git("init", "-q");
  git("config", "user.name", "FlowDelta Tests");
  git("config", "user.email", "tests@example.com");
  for (const dir of ["one", "two"]) mkdirSync(join(cwd, "metadata", dir), { recursive: true });
  const flow = readFileSync(join(decisionFixture, "before.flow-meta.xml"), "utf8").replace(
    /<label>[^<]+<\/label>/,
    "<label>同じ名前</label>",
  );
  const page = "<FlexiPage><masterLabel>同じ名前</masterLabel><type>RecordPage</type></FlexiPage>";
  const names = ["one/Échéance", "two/Échéance", "two/期限"];
  for (const name of names) {
    writeFileSync(join(cwd, "metadata", `${name}.flow-meta.xml`), flow);
    writeFileSync(join(cwd, "metadata", `${name}.flexipage-meta.xml`), page);
  }
  git("add", ".");
  git("commit", "-qm", "before");
  const changedFlow = readFileSync(join(decisionFixture, "after.flow-meta.xml"), "utf8").replace(
    /<label>[^<]+<\/label>/,
    "<label>同じ名前</label>",
  );
  writeFileSync(join(cwd, "metadata", "one/Échéance.flow-meta.xml"), changedFlow);
  writeFileSync(join(cwd, "metadata", "one/Échéance.flexipage-meta.xml"), page.replace("RecordPage", "AppPage"));
  git("commit", "-qam", "after");
  for (const [bin, metadata] of [
    ["cli", "flow"],
    ["flexipage-cli", "flexipage"],
  ]) {
    const out = join(cwd, bin);
    const result = spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        `src/${bin}.ts`,
        "--from",
        "HEAD~",
        "--to",
        "HEAD",
        "--repo",
        cwd,
        "--path",
        `metadata/**/*.${metadata}-meta.xml`,
        "--out",
        out,
        "--json",
      ],
      { cwd: repoRoot, encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.error?.message ?? result.stderr);
    const files = readdirSync(out);
    const diffs = files.filter((file) => file.endsWith(".diff.json"));
    assert.equal(diffs.length, names.length);
    assert.equal(files.length, names.length * 2);
    for (const diff of diffs) assert.ok(files.includes(diff.replace(/\.diff\.json$/, ".html")));
    const results = metadata === "flow" ? readResults(out) : readFlexiPageResults(out);
    assert.equal(results.length, 1);
    assert.ok(files.includes(`${results[0].stem}.html`));
  }
});

test("Git artifact planning rejects deterministic filename collisions before writing", () => {
  const nested = "metadata/Shared.flow-meta.xml";
  const conflicting = `${artifactStem(nested, true)}.flow-meta.xml`;
  assert.throws(() => gitArtifactEntries([nested, conflicting]), /Artifact filename collision/);
});
