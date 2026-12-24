import { copyFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { parseArgs } from "node:util";
import { isMainModule } from "../src/util/is-main-module.ts";
import {
  DEFAULT_REPO_DIR,
  ROOT,
  SMOKE_TARBALL_NAME,
  buildAndPackLocal,
  buildRepoGitIgnore,
  buildSmokeReviewBody,
  cleanFlowDirectory,
  cleanFlexiPageDirectory,
  collectFlexiPageFixturePairs,
  collectFixturePairs,
  createBranch,
  ensureGitRepo,
  ensureRemote,
  pruneLocalSmokeBranches,
  pushBranch,
  readSmokePackageInfo,
  selectSupersededReviews,
  stageAndCommit,
  stringValue,
  stringValueOptional,
  timestamp,
  prepareRepoScaffold,
  writeFixtureFiles,
  writeFlexiPageFixtureFiles,
  writeText,
} from "./smoke-common.ts";

interface SmokeOptions {
  repoDir: string;
  remote: string;
  remoteUrl?: string;
  baseBranch: string;
  branchPrefix: string;
  titlePrefix: string;
}

const DEFAULT_BASE_BRANCH = "master";
const DEFAULT_BRANCH_PREFIX = "flow-delta-smoke/e2e";
const DEFAULT_TITLE_PREFIX = "FlowDelta smoke/e2e";

export async function main(argv = process.argv.slice(2)): Promise<void> {
  try {
    const parsed = parseArgs({
      args: argv,
      options: {
        "repo-dir": { type: "string" },
        remote: { type: "string" },
        "remote-url": { type: "string" },
        "base-branch": { type: "string" },
        "branch-prefix": { type: "string" },
        "title-prefix": { type: "string" },
        help: { type: "boolean", short: "h" },
      },
      allowPositionals: false,
    });

    if (parsed.values.help) {
      printUsage();
      return;
    }

    const options = resolveOptions(parsed.values);
    const flowFixtures = collectFixturePairs(join(ROOT, "fixtures", "diff"));
    const flexiPageFixtures = [
      ...collectFlexiPageFixturePairs(join(ROOT, "fixtures", "flexipage-diff"), "diff"),
      ...collectFlexiPageFixturePairs(join(ROOT, "fixtures", "flexipage-template"), "template"),
    ];
    if (flowFixtures.length === 0 || flexiPageFixtures.length === 0) {
      throw new Error("No Flow or FlexiPage fixture pairs found");
    }

    // Build + pack the current source so the pipeline renders with the latest
    // local code, not the last published release.
    const tarballPath = buildAndPackLocal(ROOT);

    prepareRepoScaffold(options.repoDir);
    ensureGitRepo(options.repoDir, options.baseBranch);
    ensureRemote(options.repoDir, options.remote, options.remoteUrl);
    copyFileSync(tarballPath, join(options.repoDir, SMOKE_TARBALL_NAME));

    const smokeRunId = timestamp();
    const smokeBranch = `${options.branchPrefix}-${smokeRunId}`;
    const smokeCommitMessage = `chore(smoke): ${options.titlePrefix} ${smokeRunId}`;
    const flowDir = join(options.repoDir, "force-app", "main", "default", "flows");
    const flexiPageDir = join(options.repoDir, "force-app", "main", "default", "flexipages");
    const gitIgnorePath = join(options.repoDir, ".gitignore");
    const ciPath = join(options.repoDir, ".gitlab-ci.yml");
    cleanFlowDirectory(flowDir);
    cleanFlexiPageDirectory(flexiPageDir);
    writeText(gitIgnorePath, buildRepoGitIgnore());
    writeText(ciPath, buildSmokeCi(SMOKE_TARBALL_NAME));
    writeFixtureFiles(flowDir, flowFixtures, "before");
    writeFlexiPageFixtureFiles(flexiPageDir, flexiPageFixtures, "before");
    stageAndCommit(options.repoDir, `smoke: seed fixture befores (${smokeRunId})`);
    pushBranch(options.repoDir, options.remote, options.baseBranch);

    createBranch(options.repoDir, smokeBranch);
    pruneLocalSmokeBranches(options.repoDir, options.branchPrefix, smokeBranch, options.baseBranch);
    cleanFlowDirectory(flowDir);
    cleanFlexiPageDirectory(flexiPageDir);
    writeText(gitIgnorePath, buildRepoGitIgnore());
    writeText(ciPath, buildSmokeCi(SMOKE_TARBALL_NAME));
    writeFixtureFiles(flowDir, flowFixtures, "after");
    writeFlexiPageFixtureFiles(flexiPageDir, flexiPageFixtures, "after");
    stageAndCommit(options.repoDir, smokeCommitMessage);
    pushBranch(options.repoDir, options.remote, smokeBranch);

    const closedMrs = closeSupersededMergeRequests({
      repoDir: options.repoDir,
      remote: options.remote,
      remoteUrl: options.remoteUrl,
      branchPrefix: options.branchPrefix,
      baseBranch: options.baseBranch,
      currentBranch: smokeBranch,
    });
    if (closedMrs.length > 0) {
      console.log(`Closed superseded merge requests: ${closedMrs.map((mr) => `!${mr.iid}`).join(", ")}`);
    }

    const reviewDescription = buildSmokeReviewBody({
      platform: "gitlab",
      fixtures: flowFixtures,
      baseBranch: options.baseBranch,
      branchPrefix: options.branchPrefix,
      smokeBranch,
      smokeRunId,
      ...readSmokePackageInfo(ROOT),
    });

    const mr = createMergeRequest({
      repoDir: options.repoDir,
      sourceBranch: smokeBranch,
      targetBranch: options.baseBranch,
      title: smokeCommitMessage,
      description: reviewDescription,
    });

    console.log(`Smoke repo: ${options.repoDir}`);
    console.log(`Base branch: ${options.baseBranch}`);
    console.log(`Smoke branch: ${smokeBranch}`);
    console.log(`Merge request: ${mr.web_url}`);
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  }
}

function resolveOptions(values: Record<string, string | boolean | undefined>): SmokeOptions {
  return {
    repoDir: resolve(
      stringValue(values["repo-dir"] ?? process.env.FLOW_DELTA_SMOKE_REPO_DIR ?? DEFAULT_REPO_DIR, "repo dir"),
    ),
    remote: stringValue(values.remote ?? process.env.FLOW_DELTA_SMOKE_REMOTE ?? "gitlab", "remote"),
    remoteUrl: stringValueOptional(values["remote-url"] ?? process.env.FLOW_DELTA_SMOKE_REMOTE_URL),
    baseBranch: stringValue(
      values["base-branch"] ?? process.env.FLOW_DELTA_SMOKE_BASE_BRANCH ?? DEFAULT_BASE_BRANCH,
      "base branch",
    ),
    branchPrefix: stringValue(
      values["branch-prefix"] ?? process.env.FLOW_DELTA_SMOKE_BRANCH_PREFIX ?? DEFAULT_BRANCH_PREFIX,
      "branch prefix",
    ),
    titlePrefix: stringValue(
      values["title-prefix"] ?? process.env.FLOW_DELTA_SMOKE_TITLE_PREFIX ?? DEFAULT_TITLE_PREFIX,
      "title prefix",
    ),
  };
}

function printUsage(): void {
  console.log(
    `
Usage:
  npm run smoke:gitlab -- [--remote-url <gitlab-repo-url>] [--repo-dir <path>]

Required:
  glab auth status must succeed for the target GitLab host

Optional:
  --repo-dir        local sample-project directory (default: ${DEFAULT_REPO_DIR})
  --remote          git remote name to push to (default: gitlab)
  --remote-url      add or update this remote URL before pushing
  --base-branch     base branch name (default: ${DEFAULT_BASE_BRANCH})
  --branch-prefix   smoke branch prefix (default: ${DEFAULT_BRANCH_PREFIX})
  --title-prefix    MR title prefix (default: ${DEFAULT_TITLE_PREFIX})
`.trimEnd(),
  );
}

// CI config for the smoke MR: install the packed local tarball and run its bins,
// instead of npx-installing the published package (which would be stale). Kept
// separate from examples/gitlab-ci.yml, which is the consumer-facing example.
function buildSmokeCi(tarballName: string): string {
  return [
    "FlowDelta:",
    "  image: node:24-alpine",
    "  rules:",
    '    - if: $CI_PIPELINE_SOURCE == "merge_request_event"',
    "  variables:",
    "    GIT_DEPTH: 0",
    "  before_script:",
    "    - apk add --no-cache git",
    `    - npm install --no-save "./${tarballName}"`,
    "  script:",
    "    - |",
    "      ./node_modules/.bin/flow-delta \\",
    "        --repo . \\",
    '        --from "$CI_MERGE_REQUEST_DIFF_BASE_SHA" \\',
    '        --to   "${CI_MERGE_REQUEST_SOURCE_BRANCH_SHA:-$CI_COMMIT_SHA}" \\',
    "        --path 'force-app/**/*.flow-meta.xml' \\",
    "        --changed-only \\",
    "        --out flow-delta-out --json",
    "    - |",
    "      ./node_modules/.bin/flexipage-delta \\",
    "        --repo . \\",
    '        --from "$CI_MERGE_REQUEST_DIFF_BASE_SHA" \\',
    '        --to   "${CI_MERGE_REQUEST_SOURCE_BRANCH_SHA:-$CI_COMMIT_SHA}" \\',
    "        --path 'force-app/**/*.flexipage-meta.xml' \\",
    "        --changed-only \\",
    "        --out flexipage-delta-out --json",
    "    - ./node_modules/.bin/flow-delta-gitlab --in flow-delta-out",
    "    - ./node_modules/.bin/flexipage-delta-gitlab --in flexipage-delta-out",
    "  artifacts:",
    "    paths: [flow-delta-out, flexipage-delta-out]",
    "    expire_in: 30 days",
    "  allow_failure: true",
    "",
  ].join("\n");
}

export function parseGitLabProjectPath(remoteUrl: string): { host: string; projectPath: string } {
  const trimmed = remoteUrl.trim();
  const scpMatch = trimmed.match(/^(?:[^@/\s]+@)?([^:/\s]+):([^/\s].*?)(?:\.git)?\/?$/);
  if (scpMatch && !trimmed.includes("://")) {
    return { host: scpMatch[1], projectPath: scpMatch[2] };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Could not parse GitLab remote URL");
  }
  const projectPath = parsed.pathname
    .replace(/^\/+/, "")
    .replace(/\/+$/, "")
    .replace(/\.git$/, "");
  if (!parsed.hostname || !projectPath) {
    throw new Error("Could not determine GitLab host and project path from remote URL");
  }
  return { host: parsed.hostname, projectPath };
}

export interface OpenMergeRequest {
  iid: number;
  source_branch: string;
  target_branch: string;
  source_project_id?: number;
  target_project_id?: number;
  web_url?: string;
}

export function isSameProjectMergeRequest(mr: OpenMergeRequest): boolean {
  return (
    typeof mr.source_project_id === "number" &&
    typeof mr.target_project_id === "number" &&
    mr.source_project_id === mr.target_project_id
  );
}

function resolveRemoteUrl(repoDir: string, remote: string, explicitUrl?: string): string {
  if (explicitUrl) {
    return explicitUrl;
  }
  return execFileSync("git", ["-C", repoDir, "remote", "get-url", remote], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

// Delete through the API rather than `git push`: it stays in the project whose
// MR was closed whatever the remote's push URL or rewrite rules say, and it
// cannot remove a same-named tag.
function deleteBranchIfPresent(glab: string, host: string, encodedPath: string, branch: string): void {
  try {
    execFileSync(
      glab,
      [
        "api",
        "--hostname",
        host,
        "--method",
        "DELETE",
        `projects/${encodedPath}/repository/branches/${encodeURIComponent(branch)}`,
      ],
      {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
  } catch (error) {
    // Already gone. Any other failure, including a missing project, surfaces.
    if (String((error as { stdout?: unknown }).stdout ?? "").includes("404 Branch Not Found")) {
      return;
    }
    throw error;
  }
}

export function closeSupersededMergeRequests(input: {
  repoDir: string;
  remote: string;
  remoteUrl?: string;
  branchPrefix: string;
  baseBranch: string;
  currentBranch: string;
}): OpenMergeRequest[] {
  const glab = resolveGlabCommand();
  const { host, projectPath } = parseGitLabProjectPath(resolveRemoteUrl(input.repoDir, input.remote, input.remoteUrl));
  const encodedPath = encodeURIComponent(projectPath);
  const openMrs: OpenMergeRequest[] = [];
  for (let page = 1; ; page += 1) {
    const output = execFileSync(
      glab,
      ["api", "--hostname", host, `projects/${encodedPath}/merge_requests?state=opened&per_page=100&page=${page}`],
      {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    const batch = JSON.parse(output) as OpenMergeRequest[];
    openMrs.push(...batch);
    if (batch.length < 100) {
      break;
    }
  }

  const superseded = selectSupersededReviews(
    openMrs
      .filter(isSameProjectMergeRequest)
      .map((mr) => ({ ...mr, headBranch: mr.source_branch, baseBranch: mr.target_branch })),
    input,
  );
  for (const mr of superseded) {
    execFileSync(
      glab,
      [
        "api",
        "--hostname",
        host,
        "--method",
        "POST",
        `projects/${encodedPath}/merge_requests/${mr.iid}/notes`,
        "-f",
        `body=Superseded by ${input.currentBranch}.`,
      ],
      {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    execFileSync(
      glab,
      [
        "api",
        "--hostname",
        host,
        "--method",
        "PUT",
        `projects/${encodedPath}/merge_requests/${mr.iid}`,
        "-f",
        "state_event=close",
      ],
      {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    deleteBranchIfPresent(glab, host, encodedPath, mr.source_branch);
  }
  return superseded;
}

function createMergeRequest(input: {
  repoDir: string;
  sourceBranch: string;
  targetBranch: string;
  title: string;
  description: string;
}): {
  web_url: string;
} {
  const glab = resolveGlabCommand();

  execFileSync(
    glab,
    [
      "mr",
      "create",
      "--source-branch",
      input.sourceBranch,
      "--target-branch",
      input.targetBranch,
      "--title",
      input.title,
      "--description",
      input.description,
      "--remove-source-branch",
      "--yes",
    ],
    {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      cwd: input.repoDir,
    },
  );

  const output = execFileSync(glab, ["mr", "view", "--output", "json", input.sourceBranch], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    cwd: input.repoDir,
  }).trim();

  const mr = JSON.parse(output) as { web_url?: string };
  if (!mr.web_url) {
    throw new Error("glab mr view did not return a web_url");
  }
  return { web_url: mr.web_url };
}

function resolveGlabCommand(): string {
  const explicit = process.env.GLAB_BIN;
  if (explicit) {
    return explicit;
  }
  return "glab";
}

if (isMainModule(import.meta.url)) {
  void main();
}
