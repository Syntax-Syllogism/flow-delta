import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSmokeWorkflow, closeSupersededPullRequests } from "../scripts/smoke-github.ts";

test("GitHub smoke script invokes main when run through tsx", () => {
  const output = execFileSync(process.execPath, ["--import", "tsx", "scripts/smoke-github.ts", "--help"], {
    cwd: process.cwd(),
    encoding: "utf8",
  });

  assert.match(output, /npm run smoke:github/);
});

test("GitHub smoke workflow runs and reports both metadata products", () => {
  const workflow = buildSmokeWorkflow("flow-delta.tgz");

  assert.match(workflow, /\.\/node_modules\/\.bin\/flow-delta/);
  assert.match(workflow, /--path 'force-app\/\*\*\/\*\.flow-meta\.xml'/);
  assert.match(workflow, /--out flow-delta-out --json/);
  assert.match(workflow, /\.\/node_modules\/\.bin\/flexipage-delta/);
  assert.match(workflow, /--path 'force-app\/\*\*\/\*\.flexipage-meta\.xml'/);
  assert.match(workflow, /--out flexipage-delta-out --json/);

  assert.match(workflow, /name: flow-delta-out[\s\S]*path: flow-delta-out/);
  assert.match(workflow, /name: flexipage-delta-out[\s\S]*path: flexipage-delta-out/);
  assert.match(workflow, /name: Publish to R2 \+ sign\n[\s\S]*?env:\n\s+AWS_DEFAULT_REGION: auto\n/);
  assert.match(workflow, /r2-publish\.mjs flow-delta-out/);
  assert.match(workflow, /r2-publish\.mjs flexipage-delta-out/);
  assert.match(workflow, /flow-delta-github --in flow-delta-out --artifact-urls flow-delta-out\/urls\.json/);
  assert.match(
    workflow,
    /flexipage-delta-github --in flexipage-delta-out --artifact-urls flexipage-delta-out\/urls\.json/,
  );
});

test("GitHub smoke workflow is the shipped example with only the install line changed", () => {
  const example = readFileSync("examples/github-actions.yml", "utf8").replace(/\r\n/g, "\n").split("\n");
  const workflow = buildSmokeWorkflow("flow-delta.tgz").split("\n");

  assert.equal(workflow.length, example.length);
  const changed = workflow.flatMap((line, index) => (line === example[index] ? [] : [[example[index], line]]));
  assert.equal(changed.length, 1);
  assert.match(changed[0][0], /^ +- run: npm install --no-save @syntax-syllogism\/flow-delta@\S+$/);
  assert.equal(changed[0][1].trim(), "- run: npm install --no-save ./flow-delta.tgz");
});

test("GitHub smoke workflow fails loudly when the install line cannot be substituted", () => {
  const install = "- run: npm install --no-save @syntax-syllogism/flow-delta@^0.14\n";
  assert.throws(() => buildSmokeWorkflow("flow-delta.tgz", "name: FlowDelta\n"), /install line .* found 0/);
  assert.throws(() => buildSmokeWorkflow("flow-delta.tgz", install + install), /install line .* found 2/);
});

test(
  "closeSupersededPullRequests leaves a fork PR with a matching branch name open",
  { skip: process.platform === "win32" },
  () => {
    const binDir = mkdtempSync(join(tmpdir(), "flow-delta-smoke-gh-bin-"));
    const logPath = join(binDir, "gh-calls.jsonl");
    const fakeGh = join(binDir, "gh");
    writeFileSync(
      fakeGh,
      `#!/usr/bin/env node
import { appendFileSync } from "node:fs";
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(logPath)}, JSON.stringify(args) + "\\n");
if (args[1] === "list") {
  const pr = (number, isCrossRepository) => ({
    number,
    headRefName: "flow-delta-smoke/e2e-old",
    baseRefName: "master",
    isCrossRepository,
  });
  process.stdout.write(JSON.stringify([pr(7, false), pr(8, true)]));
}
`,
      { mode: 0o755 },
    );

    const prevGhBin = process.env.GH_BIN;
    process.env.GH_BIN = fakeGh;
    try {
      const closed = closeSupersededPullRequests({
        githubRepo: "owner/repo",
        branchPrefix: "flow-delta-smoke/e2e",
        baseBranch: "master",
        currentBranch: "flow-delta-smoke/e2e-new",
      });
      assert.deepEqual(
        closed.map((pr) => pr.number),
        [7],
      );
    } finally {
      if (prevGhBin === undefined) {
        delete process.env.GH_BIN;
      } else {
        process.env.GH_BIN = prevGhBin;
      }
    }

    const calls = readFileSync(logPath, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as string[]);
    assert.match(calls[0].join(" "), /--json number,headRefName,baseRefName,isCrossRepository,url/);
    assert.deepEqual(
      calls.slice(1).map((args) => args.slice(0, 3)),
      [["pr", "close", "7"]],
    );
  },
);
