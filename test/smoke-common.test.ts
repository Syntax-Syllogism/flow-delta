import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import {
  buildRepoGitIgnore,
  buildSmokeReviewBody,
  checkoutOrCreateBranch,
  collectFlexiPageFixturePairs,
  isSmokeBranch,
  pruneLocalSmokeBranches,
  renameFlexiPageMetadata,
  renameFlowMetadata,
  resolveNpmCommand,
  resolveNpmInvocation,
  selectSupersededReviews,
  stageAndCommit,
} from "../scripts/smoke-common.ts";
import {
  closeSupersededMergeRequests,
  isSameProjectMergeRequest,
  parseGitLabProjectPath,
} from "../scripts/smoke-gitlab.ts";

test("renameFlowMetadata changes only the Flow identity labels", () => {
  const xml = readFileSync(join(process.cwd(), "fixtures", "diff", "add_node", "after.flow-meta.xml"), "utf8");

  const renamed = renameFlowMetadata(xml, "smoke-01-add_node");

  assert.match(renamed, /<interviewLabel>smoke-01-add_node \{!\$Flow\.CurrentDateTime\}<\/interviewLabel>/);
  assert.match(renamed, /<label>smoke-01-add_node<\/label>/);
  assert.match(renamed, /<label>Includes Jawn<\/label>/);
  assert.match(renamed, /<label>Yes<\/label>/);
  assert.match(renamed, /<label>Jawnify<\/label>/);
  assert.doesNotMatch(renamed, /<decisions>\s*<name>Includes_Jawn<\/name>\s*<label>smoke-01-add_node<\/label>/);
});

test("renameFlowMetadata handles top-level labels when interviewLabel is absent", () => {
  const xml = readFileSync(join(process.cwd(), "fixtures", "diff", "bump_api_version", "after.flow-meta.xml"), "utf8");

  const renamed = renameFlowMetadata(xml, "smoke-03-bump_api_version");

  assert.match(renamed, /<label>smoke-03-bump_api_version<\/label>/);
  assert.match(renamed, /<label>Populate Tag<\/label>/);
  assert.match(renamed, /<label>Insert Tag<\/label>/);
  assert.doesNotMatch(renamed, /<interviewLabel>/);
});

test("FlexiPage smoke fixtures include semantic and template pairs", () => {
  const semantic = collectFlexiPageFixturePairs(join(process.cwd(), "fixtures", "flexipage-diff"), "diff");
  const templates = collectFlexiPageFixturePairs(join(process.cwd(), "fixtures", "flexipage-template"), "template");

  assert.ok(semantic.length > 0);
  assert.ok(templates.length > 0);
  assert.ok(semantic.every((fixture) => fixture.name.startsWith("diff-")));
  assert.ok(templates.every((fixture) => fixture.name.startsWith("template-")));
});

test("renameFlexiPageMetadata changes only the top-level page label", () => {
  const xml = readFileSync(
    join(process.cwd(), "fixtures", "flexipage-template", "recordHomeTemplateDesktop", "after.flexipage-meta.xml"),
    "utf8",
  );

  const renamed = renameFlexiPageMetadata(xml, "smoke-template-record-home");

  assert.match(renamed, /<masterLabel>smoke-template-record-home<\/masterLabel>/);
  assert.match(renamed, /<name>flexipage:recordHomeTemplateDesktop<\/name>/);
});

test("resolveNpmCommand uses the Windows command shim", () => {
  assert.equal(resolveNpmCommand("win32"), "npm.cmd");
  assert.equal(resolveNpmCommand("linux"), "npm");
});

test("resolveNpmInvocation prefers npm_execpath to avoid Windows cmd shim spawning", () => {
  const invocation = resolveNpmInvocation({ npm_execpath: "C:\\node\\npm-cli.js" } as NodeJS.ProcessEnv, "win32");

  assert.equal(invocation.command, process.execPath);
  assert.deepEqual(invocation.prefixArgs, ["C:\\node\\npm-cli.js"]);
  assert.deepEqual(resolveNpmInvocation({} as NodeJS.ProcessEnv, "linux"), { command: "npm", prefixArgs: [] });
});

test("checkoutOrCreateBranch creates the requested branch when it is missing", () => {
  const repoDir = mkdtempSync(join(tmpdir(), "flow-delta-smoke-git-"));
  execFileSync("git", ["-C", repoDir, "init", "-b", "master"], { stdio: "ignore" });

  checkoutOrCreateBranch(repoDir, "main");

  const branch = execFileSync("git", ["-C", repoDir, "branch", "--show-current"], { encoding: "utf8" }).trim();
  assert.equal(branch, "main");
});

test("stageAndCommit skips committing when the working tree is already clean", () => {
  const repoDir = mkdtempSync(join(tmpdir(), "flow-delta-smoke-git-"));
  execFileSync("git", ["-C", repoDir, "init", "-b", "master"], { stdio: "ignore" });
  execFileSync("git", ["-C", repoDir, "config", "user.name", "FlowDelta Smoke"], { stdio: "ignore" });
  execFileSync("git", ["-C", repoDir, "config", "user.email", "flowdelta-smoke@example.com"], { stdio: "ignore" });
  writeFileSync(join(repoDir, "seed.txt"), "seed\n", "utf8");
  stageAndCommit(repoDir, "smoke: seed fixture befores (initial)");

  const beforeLog = execFileSync("git", ["-C", repoDir, "log", "--oneline"], { encoding: "utf8" }).trim();
  assert.equal(beforeLog.split("\n").length, 1);

  // Same content, nothing new to stage: must not throw despite a clean tree.
  assert.doesNotThrow(() => stageAndCommit(repoDir, "smoke: seed fixture befores (repeat)"));

  const afterLog = execFileSync("git", ["-C", repoDir, "log", "--oneline"], { encoding: "utf8" }).trim();
  assert.equal(afterLog.split("\n").length, 1, "no new commit should be created when nothing changed");
});

test("buildRepoGitIgnore works when the sample ignore template is absent", () => {
  const ignore = buildRepoGitIgnore();

  assert.match(ignore, /# FlowDelta smoke output/);
  assert.match(ignore, /flow-delta-out\//);
  assert.match(ignore, /flexipage-delta-out\//);
});

test("buildSmokeReviewBody lists fixtures, platform-specific checks, and handles empty lists", () => {
  const fixtures = [
    { name: "modify_filter_logic", before: "", after: "" },
    { name: "modify_resources", before: "", after: "" },
  ];
  const gh = buildSmokeReviewBody({
    platform: "github",
    fixtures,
    baseBranch: "main",
    branchPrefix: "flow-delta-smoke/e2e",
    smokeBranch: "flow-delta-smoke/e2e-20261224",
    smokeRunId: "20261224",
    packageName: "@syntax-syllogism/flow-delta",
    packageVersion: "0.14.0",
  });
  assert.match(gh, /smoke-01-modify_filter_logic/);
  assert.match(gh, /smoke-02-modify_resources/);
  assert.match(gh, /PR artifact/);
  assert.match(gh, /Resources \(\+\/-\/~\)/);
  assert.match(gh, /do not merge/i);

  const gl = buildSmokeReviewBody({
    platform: "gitlab",
    fixtures,
    baseBranch: "master",
    branchPrefix: "flow-delta-smoke/e2e",
    smokeBranch: "flow-delta-smoke/e2e-20261224",
    smokeRunId: "20261224",
  });
  assert.match(gl, /smoke-01-modify_filter_logic/);
  assert.match(gl, /smoke-02-modify_resources/);
  assert.doesNotMatch(gl, /PR artifact/);

  const empty = buildSmokeReviewBody({
    platform: "gitlab",
    fixtures: [],
    baseBranch: "master",
    branchPrefix: "flow-delta-smoke/e2e",
    smokeBranch: "flow-delta-smoke/e2e-20261224",
    smokeRunId: "20261224",
  });
  assert.ok(empty.length > 0);
  assert.match(empty, /No flow fixtures collected/);
});

test("isSmokeBranch and selectSupersededReviews match only prefix-dashed branches on the base branch", () => {
  assert.equal(isSmokeBranch("flow-delta-smoke/e2e-20261224", "flow-delta-smoke/e2e"), true);
  assert.equal(isSmokeBranch("flow-delta-smoke/e2e", "flow-delta-smoke/e2e"), false);
  assert.equal(isSmokeBranch("flow-delta-smoke/other-20261224", "flow-delta-smoke/e2e"), false);
  assert.equal(isSmokeBranch("feat/something", "flow-delta-smoke/e2e"), false);

  const selected = selectSupersededReviews(
    [
      { id: 1, headBranch: "flow-delta-smoke/e2e-old", baseBranch: "main" },
      { id: 2, headBranch: "flow-delta-smoke/e2e-current", baseBranch: "main" },
      { id: 3, headBranch: "flow-delta-smoke/e2e-other-base", baseBranch: "develop" },
      { id: 4, headBranch: "flow-delta-smoke/other-1", baseBranch: "main" },
      { id: 5, headBranch: "flow-delta-smoke/e2e", baseBranch: "main" },
    ],
    {
      branchPrefix: "flow-delta-smoke/e2e",
      baseBranch: "main",
      currentBranch: "flow-delta-smoke/e2e-current",
    },
  );
  assert.deepEqual(
    selected.map((item) => item.id),
    [1],
  );
});

test("pruneLocalSmokeBranches deletes only stale local branches matching the prefix", () => {
  const repoDir = mkdtempSync(join(tmpdir(), "flow-delta-smoke-prune-"));
  execFileSync("git", ["-C", repoDir, "init", "-b", "main"], { stdio: "ignore" });
  execFileSync("git", ["-C", repoDir, "config", "user.name", "FlowDelta Smoke"], { stdio: "ignore" });
  execFileSync("git", ["-C", repoDir, "config", "user.email", "flowdelta-smoke@example.com"], { stdio: "ignore" });
  writeFileSync(join(repoDir, "seed.txt"), "seed\n", "utf8");
  stageAndCommit(repoDir, "seed");
  execFileSync("git", ["-C", repoDir, "branch", "flow-delta-smoke/e2e-old"], { stdio: "ignore" });
  execFileSync("git", ["-C", repoDir, "branch", "flow-delta-smoke/other-keep"], { stdio: "ignore" });
  execFileSync("git", ["-C", repoDir, "switch", "-c", "flow-delta-smoke/e2e-current"], { stdio: "ignore" });

  const pruned = pruneLocalSmokeBranches(repoDir, "flow-delta-smoke/e2e", "flow-delta-smoke/e2e-current", "main");
  assert.deepEqual(pruned, ["flow-delta-smoke/e2e-old"]);

  const remaining = execFileSync("git", ["-C", repoDir, "branch", "--format=%(refname:short)"], {
    encoding: "utf8",
  })
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .sort();
  assert.deepEqual(remaining, ["flow-delta-smoke/e2e-current", "flow-delta-smoke/other-keep", "main"]);
});

test("pruneLocalSmokeBranches preserves a base branch matching the smoke prefix", () => {
  const repoDir = mkdtempSync(join(tmpdir(), "flow-delta-smoke-prune-base-"));
  const baseBranch = "flow-delta-smoke/e2e-base";
  execFileSync("git", ["-C", repoDir, "init", "-b", baseBranch], { stdio: "ignore" });
  execFileSync("git", ["-C", repoDir, "config", "user.name", "FlowDelta Smoke"], { stdio: "ignore" });
  execFileSync("git", ["-C", repoDir, "config", "user.email", "flowdelta-smoke@example.com"], { stdio: "ignore" });
  writeFileSync(join(repoDir, "seed.txt"), "seed\n", "utf8");
  stageAndCommit(repoDir, "seed");
  execFileSync("git", ["-C", repoDir, "branch", "flow-delta-smoke/e2e-old"], { stdio: "ignore" });
  execFileSync("git", ["-C", repoDir, "switch", "-c", "flow-delta-smoke/e2e-current"], { stdio: "ignore" });

  const pruned = pruneLocalSmokeBranches(repoDir, "flow-delta-smoke/e2e", "flow-delta-smoke/e2e-current", baseBranch);
  assert.deepEqual(pruned, ["flow-delta-smoke/e2e-old"]);

  const remaining = execFileSync("git", ["-C", repoDir, "branch", "--format=%(refname:short)"], {
    encoding: "utf8",
  })
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .sort();
  assert.deepEqual(remaining, [baseBranch, "flow-delta-smoke/e2e-current"]);
});

test("isSameProjectMergeRequest requires matching numeric source and target project IDs", () => {
  assert.equal(
    isSameProjectMergeRequest({
      iid: 1,
      source_branch: "flow-delta-smoke/e2e-old",
      target_branch: "master",
      source_project_id: 42,
      target_project_id: 42,
    }),
    true,
  );
  assert.equal(
    isSameProjectMergeRequest({
      iid: 2,
      source_branch: "flow-delta-smoke/e2e-old",
      target_branch: "master",
      source_project_id: 99,
      target_project_id: 42,
    }),
    false,
  );
  assert.equal(
    isSameProjectMergeRequest({
      iid: 3,
      source_branch: "flow-delta-smoke/e2e-old",
      target_branch: "master",
    }),
    false,
  );
  assert.equal(
    isSameProjectMergeRequest({
      iid: 4,
      source_branch: "flow-delta-smoke/e2e-old",
      target_branch: "master",
      source_project_id: 42,
    }),
    false,
  );
});

test("parseGitLabProjectPath parses SCP, ssh, and https URLs without credentials", () => {
  assert.deepEqual(parseGitLabProjectPath("git@gitlab.com:j.p.richter/flow-delta-example.git"), {
    host: "gitlab.com",
    projectPath: "j.p.richter/flow-delta-example",
  });
  assert.deepEqual(parseGitLabProjectPath("ssh://git@gitlab.example.com/group/sub/repo.git"), {
    host: "gitlab.example.com",
    projectPath: "group/sub/repo",
  });
  assert.deepEqual(parseGitLabProjectPath("https://oauth2:secret@gitlab.com/j.p.richter/flow-delta-example.git"), {
    host: "gitlab.com",
    projectPath: "j.p.richter/flow-delta-example",
  });
  assert.throws(() => parseGitLabProjectPath("not a url"), /Could not parse GitLab remote URL/);
});

test(
  "closeSupersededMergeRequests lists, notes, closes, and deletes in the target host and project",
  { skip: process.platform === "win32" },
  () => {
    const repoDir = mkdtempSync(join(tmpdir(), "flow-delta-smoke-gl-local-"));
    const binDir = mkdtempSync(join(tmpdir(), "flow-delta-smoke-gl-bin-"));
    const logPath = join(binDir, "glab-calls.jsonl");
    const fakeGlab = join(binDir, "glab");
    const targetUrl = "https://target.example.com/group/sub/target-project.git";

    execFileSync("git", ["-C", repoDir, "init", "-b", "master"], { stdio: "ignore" });
    // The checkout default and the push destination both differ from the target project.
    execFileSync("git", ["-C", repoDir, "remote", "add", "origin", "https://default.example.com/other/default.git"], {
      stdio: "ignore",
    });
    execFileSync("git", ["-C", repoDir, "remote", "add", "gitlab", targetUrl], { stdio: "ignore" });
    execFileSync(
      "git",
      ["-C", repoDir, "config", "url.https://other.example.com/.pushInsteadOf", "https://target.example.com/"],
      { stdio: "ignore" },
    );

    // FAKE_DELETE_ERROR makes every branch deletion fail the way glab reports an HTTP error.
    writeFileSync(
      fakeGlab,
      `#!/usr/bin/env node
import { appendFileSync } from "node:fs";
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(logPath)}, JSON.stringify(args) + "\\n");
const project = "projects/group%2Fsub%2Ftarget-project/";
if (args[3].startsWith(project + "merge_requests?state=opened")) {
  const mr = (iid, branch, sourceProject) => ({
    iid,
    source_branch: branch,
    target_branch: "master",
    source_project_id: sourceProject,
    target_project_id: 42,
  });
  process.stdout.write(JSON.stringify([
    mr(17, "flow-delta-smoke/e2e-old", 42),
    mr(18, "flow-delta-smoke/e2e-fork", 99),
  ]));
} else if (args.includes("DELETE") && process.env.FAKE_DELETE_ERROR) {
  process.stdout.write(JSON.stringify({ message: process.env.FAKE_DELETE_ERROR }));
  process.exit(1);
} else {
  process.stdout.write("{}");
}
`,
      { mode: 0o755 },
    );

    const close = () =>
      closeSupersededMergeRequests({
        repoDir,
        remote: "gitlab",
        branchPrefix: "flow-delta-smoke/e2e",
        baseBranch: "master",
        currentBranch: "flow-delta-smoke/e2e-new",
      });
    const prevGlabBin = process.env.GLAB_BIN;
    process.env.GLAB_BIN = fakeGlab;
    try {
      assert.deepEqual(
        close().map((mr) => mr.iid),
        [17],
      );
      const calls = readFileSync(logPath, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as string[]);
      const api = ["api", "--hostname", "target.example.com"];
      const project = "projects/group%2Fsub%2Ftarget-project";
      assert.deepEqual(calls, [
        [...api, `${project}/merge_requests?state=opened&per_page=100&page=1`],
        [
          ...api,
          "--method",
          "POST",
          `${project}/merge_requests/17/notes`,
          "-f",
          "body=Superseded by flow-delta-smoke/e2e-new.",
        ],
        [...api, "--method", "PUT", `${project}/merge_requests/17`, "-f", "state_event=close"],
        [...api, "--method", "DELETE", `${project}/repository/branches/flow-delta-smoke%2Fe2e-old`],
      ]);

      process.env.FAKE_DELETE_ERROR = "404 Branch Not Found";
      assert.doesNotThrow(close);
      process.env.FAKE_DELETE_ERROR = "404 Project Not Found";
      assert.throws(close);
      process.env.FAKE_DELETE_ERROR = "403 Forbidden";
      assert.throws(close);
    } finally {
      delete process.env.FAKE_DELETE_ERROR;
      if (prevGlabBin === undefined) {
        delete process.env.GLAB_BIN;
      } else {
        process.env.GLAB_BIN = prevGlabBin;
      }
    }
  },
);
