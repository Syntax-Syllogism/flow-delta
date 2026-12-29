import { artifactStem, gitArtifactEntries } from "../src/util/file-name.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { spawn } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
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

let packagedRootDir: string | undefined;

function packagedRoot(): string {
  if (packagedRootDir) return packagedRootDir;
  const root = mkdtempSync(join(tmpdir(), "flow-delta-build-"));
  process.once("exit", () => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "scripts"));
  copyFileSync(join(repoRoot, "scripts/build.mjs"), join(root, "scripts/build.mjs"));
  copyFileSync(join(repoRoot, "package.json"), join(root, "package.json"));
  const linkType = process.platform === "win32" ? "junction" : "dir";
  symlinkSync(join(repoRoot, "src"), join(root, "src"), linkType);
  symlinkSync(join(repoRoot, "skills"), join(root, "skills"), linkType);
  symlinkSync(join(repoRoot, "node_modules"), join(root, "node_modules"), linkType);
  const build = spawnSync(process.execPath, [join(root, "scripts/build.mjs")], { cwd: root, encoding: "utf8" });
  assert.equal(build.status, 0, build.stderr);
  packagedRootDir = root;
  return root;
}

const { default: ElkLibrary } = await import("elkjs/lib/elk.bundled.js");
const Elk = ElkLibrary as unknown as new () => { layout(graph: unknown): Promise<unknown> };
await new Elk().layout({
  id: "warmup",
  layoutOptions: { "elk.algorithm": "layered", "elk.direction": "DOWN" },
  children: [{ id: "node", width: 10, height: 10 }],
  edges: [],
});
const packagedManifest = JSON.parse(readFileSync(join(packagedRoot(), "package.json"), "utf8")) as {
  bin: Record<string, string>;
};
const packagedFlowMain = (
  (await import(pathToFileURL(join(packagedRoot(), packagedManifest.bin["flow-delta"])).href)) as {
    main: (argv: string[]) => Promise<void>;
  }
).main;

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

test("Flow CLI writes diff and snapshot artifacts using metadata filenames", async (t) => {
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
  function runCli(args: string[]) {
    return new Promise<{ status: number; stdout: string; stderr: string }>((resolve) => {
      const child = spawn(process.execPath, ["--import", "tsx", "src/cli.ts", ...args], {
        cwd: repoRoot,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        stdout += chunk;
      });
      child.stderr.on("data", (chunk: string) => {
        stderr += chunk;
      });
      child.on("error", (error) => {
        resolve({ status: 1, stdout, stderr: `${stderr}${String(error)}` });
      });
      child.on("close", (status) => {
        resolve({ status: status ?? 1, stdout, stderr });
      });
    });
  }
  const cases = [
    ["file", ["--old", before, "--new", after], diffSummary],
    ["git", gitArgs, diffSummary],
    ["git-empty", ["--from", "HEAD", ...gitArgs.slice(2)], ""],
    ["snapshot", ["--as-built", "--file", after], "modify_decision: 7 elements, 7 connectors\n"],
  ] as const;
  const results = await Promise.all(
    cases.map(async ([name, args]) => {
      const out = join(cwd, name);
      const result = await runCli([...args, "--out", out, "--json"]);
      return [name, out, result] as const;
    }),
  );
  for (const [name, out, result] of results) {
    const summary = cases.find(([caseName]) => caseName === name)?.[2] ?? "";
    assert.equal(result.status, 0, result.stderr);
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

function setupProject(t: TestContext, packageRoot = repoRoot) {
  const root = mkdtempSync(join(tmpdir(), "flow delta setup "));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const project = join(root, "sample project");
  const home = join(root, "home");
  mkdirSync(project);
  mkdirSync(home);
  const agents = join(project, "AGENTS.md");
  const installed = join(project, ".agents", "skills");
  const manifest = JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8")) as {
    bin: Record<string, string>;
  };
  return {
    project,
    home,
    agents,
    installed,
    bins: Object.keys(manifest.bin),
    run(bin: string, args: string[]) {
      return spawnSync(process.execPath, [join(packageRoot, manifest.bin[bin]), ...args], {
        cwd: project,
        encoding: "utf8",
        env: {
          PATH: "",
          HOME: home,
          USERPROFILE: home,
          SystemRoot: process.env.SystemRoot,
        },
      });
    },
    runAsync(bin: string, args: string[], cwd = project) {
      return new Promise<{ status: number; stdout: string; stderr: string }>((resolve) => {
        const child = spawn(process.execPath, [join(packageRoot, manifest.bin[bin]), ...args], {
          cwd,
          stdio: ["ignore", "pipe", "pipe"],
          env: {
            PATH: "",
            HOME: home,
            USERPROFILE: home,
            SystemRoot: process.env.SystemRoot,
          },
        });
        let stdout = "";
        let stderr = "";
        child.stdout.setEncoding("utf8");
        child.stderr.setEncoding("utf8");
        child.stdout.on("data", (chunk: string) => {
          stdout += chunk;
        });
        child.stderr.on("data", (chunk: string) => {
          stderr += chunk;
        });
        child.on("error", (error) => resolve({ status: 1, stdout, stderr: `${stderr}${String(error)}` }));
        child.on("close", (status) => resolve({ status: status ?? 1, stdout, stderr }));
      });
    },
  };
}

test("packaged entry points install and refresh their own skill without runtime credentials or npm", async (t) => {
  const { project, agents, installed, bins: names, run, runAsync } = setupProject(t, packagedRoot());
  const installArgs = ["agents", "install", "--agent", "codex", "--yes"];
  const helpProject = join(dirname(project), "help project");
  mkdirSync(helpProject);
  // Help output is read-only, so all bins can report it concurrently in an
  // empty project while the sequential installs run in the shared project.
  const helpRunsPromise = Promise.all(
    names.map(async (bin) => {
      const [help, setupHelp] = await Promise.all([
        runAsync(bin, ["--help"], helpProject),
        runAsync(bin, ["agents", "install", "--help"], helpProject),
      ]);
      return { bin, help, setupHelp };
    }),
  );
  assert.deepEqual(readdirSync(project), []);
  // First installs share one project, so they stay sequential; the second
  // install refreshes each bin against an independent copy of that project.
  for (const bin of names) {
    const result = run(bin, installArgs);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, "");
  }
  const helpRuns = await helpRunsPromise;
  for (const { bin, help, setupHelp } of helpRuns) {
    assert.equal(help.status, 0, help.stderr);
    assert.ok(help.stdout.includes(`${bin} agents install`));
    assert.equal(setupHelp.status, 0, setupHelp.stderr);
    assert.match(setupHelp.stdout, /current project/);
  }
  assert.deepEqual(readdirSync(helpProject), []);
  assert.deepEqual(readdirSync(project), [".agents", "AGENTS.md"]);
  const refreshes = await Promise.all(
    names.map(async (bin) => {
      const clone = join(dirname(project), `refresh-${bin}`);
      cpSync(project, clone, { recursive: true });
      const result = await runAsync(bin, installArgs, clone);
      return { bin, clone, result };
    }),
  );
  for (const { bin, clone, result } of refreshes) {
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, "");
    const skill = readFileSync(join(clone, ".agents", "skills", bin, "SKILL.md"), "utf8");
    assert.ok(skill.startsWith(`---\nname: ${bin}\ndescription: `));
    assert.equal(skill, readFileSync(join(repoRoot, "skills", bin, "SKILL.md"), "utf8"));
    assert.equal(readFileSync(join(clone, "AGENTS.md"), "utf8").split(`<!-- ${bin}:agents:start -->`).length, 2);
    assert.deepEqual(readdirSync(join(clone, ".agents", "skills")).sort(), [...names].sort());
    assert.deepEqual(readdirSync(clone).sort(), [".agents", "AGENTS.md"]);
  }
  for (const bin of names) {
    const skill = readFileSync(join(installed, bin, "SKILL.md"), "utf8");
    assert.ok(skill.startsWith(`---\nname: ${bin}\ndescription: `));
    assert.equal(skill, readFileSync(join(repoRoot, "skills", bin, "SKILL.md"), "utf8"));
    assert.equal(readFileSync(agents, "utf8").split(`<!-- ${bin}:agents:start -->`).length, 2);
  }
  assert.deepEqual(readdirSync(installed).sort(), names.sort());
  assert.deepEqual(readdirSync(project).sort(), [".agents", "AGENTS.md"]);
});

test("agent setup validates instructions and preserves CRLF and mode", async (t) => {
  const { project, home, agents, installed } = setupProject(t, packagedRoot());
  const start = "<!-- flow-delta:agents:start -->";
  const end = "<!-- flow-delta:agents:end -->";
  const args = ["agents", "install", "--agent", "codex", "--yes"];
  const main = packagedFlowMain;
  async function runCli(argv: string[]): Promise<{ status: number; stdout: string; stderr: string }> {
    const stdout: string[] = [];
    const stderr: string[] = [];
    const originalCwd = process.cwd();
    const originalLog = console.log;
    const originalError = console.error;
    const originalExitCode = process.exitCode;
    const originalEnv = { PATH: process.env.PATH, HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
    process.chdir(project);
    process.env.PATH = "";
    process.env.HOME = home;
    process.env.USERPROFILE = home;
    process.exitCode = 0;
    console.log = (line?: unknown) => stdout.push(String(line ?? ""));
    console.error = (line?: unknown) => stderr.push(String(line ?? ""));
    try {
      await main(argv);
    } finally {
      process.chdir(originalCwd);
      process.env.PATH = originalEnv.PATH;
      process.env.HOME = originalEnv.HOME;
      process.env.USERPROFILE = originalEnv.USERPROFILE;
      console.log = originalLog;
      console.error = originalError;
    }
    const status = process.exitCode ?? 0;
    process.exitCode = originalExitCode;
    return { status, stdout: `${stdout.join("\n")}\n`, stderr: `${stderr.join("\n")}\n` };
  }
  for (const invalid of [
    start,
    `${end}\n${start}\n`,
    `${start}\n${end}\n${end}\n`,
    `${start}\n<!-- flexipage-delta:agents:start -->\n${end}\n`,
    Buffer.from([0xff]),
  ]) {
    writeFileSync(agents, invalid);
    const result = await runCli(args);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /markers|UTF-8/);
    assert.deepEqual(readFileSync(agents), Buffer.from(invalid));
  }
  for (const agent of ["", "unknown-agent"]) {
    const invalidAgent = await runCli(["agents", "install", `--agent=${agent}`, "--yes"]);
    assert.equal(invalidAgent.status, 1);
    assert.match(invalidAgent.stderr, /agent ID/);
  }
  assert.equal(existsSync(installed), false);

  rmSync(agents);
  writeFileSync(agents, `\uFEFF# My project\r\n\r\n${start}\r\nOld content\r\n${end}\r\n\r\nKeep this.\r\n`, {
    mode: 0o640,
  });
  const mode = statSync(agents).mode;
  const result = await runCli(args);
  assert.equal(result.status, 0, result.stderr);
  const content = readFileSync(agents, "utf8");
  assert.ok(content.startsWith(`\uFEFF# My project\r\n\r\n${start}\r\n### flow-delta`));
  assert.ok(content.endsWith(`${end}\r\n\r\nKeep this.\r\n`));
  assert.doesNotMatch(content, /(?<!\r)\n|Old content/);
  assert.equal(statSync(agents).mode, mode);
});

test("agent setup uses the selected project directory and requires approval to replace a modified skill", (t) => {
  const { project, home, agents, installed, run } = setupProject(t, packagedRoot());
  const bin = "flow-delta";
  const args = ["agents", "install", "--agent", "claude-code"];
  const directory = join(project, ".claude", "skills", bin);
  const skill = join(directory, "SKILL.md");
  mkdirSync(skill, { recursive: true });
  const blocked = run(bin, [...args, "-y"]);
  assert.equal(blocked.status, 1);
  assert.match(blocked.stderr, /regular file/);
  assert.equal(existsSync(agents), false);

  rmSync(skill, { recursive: true });
  writeFileSync(skill, "Local edits\n");
  writeFileSync(join(directory, "notes.md"), "Local notes\n");
  const unconfirmed = run(bin, args);
  assert.equal(unconfirmed.status, 1);
  assert.match(unconfirmed.stderr, /confirmation.*--yes/);
  assert.equal(readFileSync(skill, "utf8"), "Local edits\n");
  assert.equal(existsSync(agents), false);

  const forced = run(bin, [...args, "-y"]);
  assert.equal(forced.status, 0, forced.stderr);
  assert.equal(readFileSync(skill, "utf8"), readFileSync(join(repoRoot, "skills", bin, "SKILL.md"), "utf8"));
  assert.equal(readFileSync(join(directory, "notes.md"), "utf8"), "Local notes\n");
  assert.match(readFileSync(agents, "utf8"), /^<!-- flow-delta:agents:start -->/);
  assert.equal(existsSync(installed), false);
  assert.deepEqual(readdirSync(home), []);
});

test("agent setup can target a detected agent and the shared project skills directory", (t) => {
  const { project, home, installed, run } = setupProject(t, packagedRoot());
  mkdirSync(join(home, ".claude"));
  const result = run("flow-delta", ["agents", "install", "-y"]);
  assert.equal(result.status, 0, result.stderr);
  const expected = readFileSync(join(repoRoot, "skills", "flow-delta", "SKILL.md"), "utf8");
  assert.equal(readFileSync(join(installed, "flow-delta", "SKILL.md"), "utf8"), expected);
  assert.equal(readFileSync(join(project, ".claude", "skills", "flow-delta", "SKILL.md"), "utf8"), expected);
  assert.deepEqual(readdirSync(join(home, ".claude")), []);
});

test("agent setup preserves symlinked instructions", { skip: process.platform === "win32" }, (t) => {
  const { project, agents, installed, run } = setupProject(t, packagedRoot());
  const target = join(project, "existing.md");
  writeFileSync(target, "# Existing project\n");
  symlinkSync(target, agents);
  const result = run("flow-delta", ["agents", "install", "--yes"]);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /regular file/);
  assert.equal(readFileSync(target, "utf8"), "# Existing project\n");
  assert.equal(existsSync(installed), false);
});

test("Flow CLI rejects flags belonging to other input modes before creating output", async (t) => {
  const out = mkdtempSync(join(tmpdir(), "flow-delta-conflicting-"));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const target = join(out, "artifacts");
  const cases = [
    [["--old", "old.xml", "--new", "new.xml", "--org", "dev"], /Conflicting mode flags/],
    [["--from", "before", "--to", "after", "--repo", ".", "--path", "*.xml", "--keep"], /Conflicting mode flags/],
    [["--old", "old.xml", "--new", "new.xml", "--changed-only"], /Conflicting mode flags/],
    [["--org", "dev", "--flow-version", "1"], /--flow-version requires --as-built/],
    [["--as-built", "--file", "flow.xml", "--at", "HEAD"], /exactly one input form/],
  ] as const;
  const results = await Promise.all(
    cases.map(async ([args, expected]) => {
      const result = await new Promise<{ status: number; stdout: string; stderr: string }>((resolve) => {
        const child = spawn(process.execPath, ["--import", "tsx", "src/cli.ts", ...args, "--out", target], {
          cwd: repoRoot,
          stdio: ["ignore", "pipe", "pipe"],
        });
        let stdout = "";
        let stderr = "";
        child.stdout.setEncoding("utf8");
        child.stderr.setEncoding("utf8");
        child.stdout.on("data", (chunk: string) => {
          stdout += chunk;
        });
        child.stderr.on("data", (chunk: string) => {
          stderr += chunk;
        });
        child.on("error", (error) => resolve({ status: 1, stdout, stderr: `${stderr}${String(error)}` }));
        child.on("close", (status) => resolve({ status: status ?? 1, stdout, stderr }));
      });
      return [result, expected] as const;
    }),
  );
  for (const [result, expected] of results) {
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, expected);
    assert.equal(result.stdout, "");
    assert.equal(existsSync(target), false);
  }
});

test("Flow and FlexiPage Git artifacts preserve same-label, Unicode and repeated basenames", async (t) => {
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
  for (const [bin, main, metadata] of [
    ["cli", flowMain, "flow"],
    ["flexipage-cli", flexipageMain, "flexipage"],
  ] as const) {
    const out = join(cwd, bin);
    const errors: string[] = [];
    const originalLog = console.log;
    const originalError = console.error;
    const originalExitCode = process.exitCode;
    console.log = () => {};
    console.error = (line?: unknown) => errors.push(String(line ?? ""));
    process.exitCode = 0;
    try {
      await main([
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
      ]);
    } finally {
      console.log = originalLog;
      console.error = originalError;
    }
    const status = process.exitCode ?? 0;
    process.exitCode = originalExitCode;
    assert.equal(status, 0, errors.join("\n"));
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
