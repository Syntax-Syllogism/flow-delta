import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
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
  githubRepo: string;
}

const DEFAULT_BASE_BRANCH = "main";
const DEFAULT_BRANCH_PREFIX = "flow-delta-smoke/e2e";
const DEFAULT_TITLE_PREFIX = "FlowDelta smoke/e2e";
const DEFAULT_GITHUB_REPO = "Syntax-Syllogism/flow-delta-example";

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
        "github-repo": { type: "string" },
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

    ensureGithubRepo(options.githubRepo);
    const remoteUrl = options.remoteUrl ?? `https://github.com/${options.githubRepo}.git`;
    const tarballPath = buildAndPackLocal(ROOT);

    prepareRepoScaffold(options.repoDir);
    ensureGitRepo(options.repoDir, options.baseBranch);
    ensureRemote(options.repoDir, options.remote, remoteUrl);
    copyFileSync(tarballPath, join(options.repoDir, SMOKE_TARBALL_NAME));

    const smokeRunId = timestamp();
    const smokeBranch = `${options.branchPrefix}-${smokeRunId}`;
    const smokeCommitMessage = `chore(smoke): ${options.titlePrefix} ${smokeRunId}`;
    const flowDir = join(options.repoDir, "force-app", "main", "default", "flows");
    const flexiPageDir = join(options.repoDir, "force-app", "main", "default", "flexipages");
    const workflowDir = join(options.repoDir, ".github", "workflows");
    cleanFlowDirectory(flowDir);
    cleanFlexiPageDirectory(flexiPageDir);
    mkdirSync(workflowDir, { recursive: true });
    writeText(join(options.repoDir, ".gitignore"), buildRepoGitIgnore());
    writeText(join(workflowDir, "flowdelta.yml"), buildSmokeWorkflow(SMOKE_TARBALL_NAME));
    writeFixtureFiles(flowDir, flowFixtures, "before");
    writeFlexiPageFixtureFiles(flexiPageDir, flexiPageFixtures, "before");
    stageAndCommit(options.repoDir, `smoke: seed fixture befores (${smokeRunId})`);
    pushBranch(options.repoDir, options.remote, options.baseBranch);

    createBranch(options.repoDir, smokeBranch);
    pruneLocalSmokeBranches(options.repoDir, options.branchPrefix, smokeBranch, options.baseBranch);
    cleanFlowDirectory(flowDir);
    cleanFlexiPageDirectory(flexiPageDir);
    writeText(join(options.repoDir, ".gitignore"), buildRepoGitIgnore());
    writeText(join(workflowDir, "flowdelta.yml"), buildSmokeWorkflow(SMOKE_TARBALL_NAME));
    writeFixtureFiles(flowDir, flowFixtures, "after");
    writeFlexiPageFixtureFiles(flexiPageDir, flexiPageFixtures, "after");
    stageAndCommit(options.repoDir, smokeCommitMessage);
    pushBranch(options.repoDir, options.remote, smokeBranch);

    const closedPrs = closeSupersededPullRequests({
      githubRepo: options.githubRepo,
      branchPrefix: options.branchPrefix,
      baseBranch: options.baseBranch,
      currentBranch: smokeBranch,
    });
    if (closedPrs.length > 0) {
      console.log(`Closed superseded pull requests: ${closedPrs.map((pr) => `#${pr.number}`).join(", ")}`);
    }

    const reviewBody = buildSmokeReviewBody({
      platform: "github",
      fixtures: flowFixtures,
      baseBranch: options.baseBranch,
      branchPrefix: options.branchPrefix,
      smokeBranch,
      smokeRunId,
      ...readSmokePackageInfo(ROOT),
    });

    const prUrl = createPullRequest({
      repoDir: options.repoDir,
      title: smokeCommitMessage,
      body: reviewBody,
      baseBranch: options.baseBranch,
      headBranch: smokeBranch,
    });

    console.log(`Smoke repo: ${options.repoDir}`);
    console.log(`Base branch: ${options.baseBranch}`);
    console.log(`Smoke branch: ${smokeBranch}`);
    console.log(`Pull request: ${prUrl}`);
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
    remote: stringValue(values.remote ?? process.env.FLOW_DELTA_SMOKE_REMOTE ?? "github", "remote"),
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
    githubRepo: stringValue(
      values["github-repo"] ?? process.env.FLOW_DELTA_SMOKE_GITHUB_REPO ?? DEFAULT_GITHUB_REPO,
      "GitHub repo",
    ),
  };
}

function printUsage(): void {
  console.log(
    `
Usage:
  npm run smoke:github -- [--github-repo <owner/repo>] [--repo-dir <path>]

Required:
  gh auth status must succeed for the target GitHub host
  The target repo must have the R2/Worker secrets and ARTIFACT_BASE_URL variable from docs/ci.md

Optional:
  --repo-dir        local sample-project directory (default: ${DEFAULT_REPO_DIR})
  --remote          git remote name to push to (default: github)
  --remote-url      add or update this remote URL before pushing
  --base-branch     base branch name (default: ${DEFAULT_BASE_BRANCH})
  --branch-prefix   smoke branch prefix (default: ${DEFAULT_BRANCH_PREFIX})
  --title-prefix    PR title prefix (default: ${DEFAULT_TITLE_PREFIX})
  --github-repo     demo repo (default: ${DEFAULT_GITHUB_REPO})
`.trimEnd(),
  );
}

const EXAMPLE_WORKFLOW = join(ROOT, "examples", "github-actions.yml");
const EXAMPLE_INSTALL_LINE = /npm install --no-save @syntax-syllogism\/flow-delta@\S+/g;

/**
 * The shipped example workflow, installing the local tarball instead of the published package.
 * Everything else must stay as shipped, so the smoke run exercises what consumers copy.
 */
export function buildSmokeWorkflow(tarballName: string, example = readFileSync(EXAMPLE_WORKFLOW, "utf8")): string {
  const found = example.match(EXAMPLE_INSTALL_LINE)?.length ?? 0;
  if (found !== 1) {
    throw new Error(`Expected one package install line in examples/github-actions.yml, found ${found}.`);
  }
  return example.replace(/\r\n/g, "\n").replace(EXAMPLE_INSTALL_LINE, () => `npm install --no-save ./${tarballName}`);
}

function ensureGithubRepo(repo: string): void {
  const gh = resolveGhCommand();
  try {
    execFileSync(gh, ["repo", "view", repo], { stdio: ["ignore", "ignore", "pipe"] });
  } catch {
    execFileSync(gh, ["repo", "create", repo, "--public"], { stdio: "inherit" });
  }
}

interface OpenPullRequest {
  number: number;
  headRefName: string;
  baseRefName: string;
  isCrossRepository: boolean;
  url?: string;
}

export function closeSupersededPullRequests(input: {
  githubRepo: string;
  branchPrefix: string;
  baseBranch: string;
  currentBranch: string;
}): OpenPullRequest[] {
  const gh = resolveGhCommand();
  const output = execFileSync(
    gh,
    [
      "pr",
      "list",
      "--repo",
      input.githubRepo,
      "--state",
      "open",
      "--limit",
      "200",
      "--json",
      "number,headRefName,baseRefName,isCrossRepository,url",
    ],
    {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const openPrs = JSON.parse(output) as OpenPullRequest[];
  // headRefName is unqualified, so a fork PR can carry a matching branch name.
  const superseded = selectSupersededReviews(
    openPrs
      .filter((pr) => pr.isCrossRepository === false)
      .map((pr) => ({ ...pr, headBranch: pr.headRefName, baseBranch: pr.baseRefName })),
    input,
  );
  for (const pr of superseded) {
    execFileSync(
      gh,
      [
        "pr",
        "close",
        String(pr.number),
        "--repo",
        input.githubRepo,
        "--comment",
        `Superseded by ${input.currentBranch}.`,
        "--delete-branch",
      ],
      {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
  }
  return superseded;
}

function createPullRequest(input: {
  repoDir: string;
  title: string;
  body: string;
  baseBranch: string;
  headBranch: string;
}): string {
  const gh = resolveGhCommand();
  return execFileSync(
    gh,
    [
      "pr",
      "create",
      "--title",
      input.title,
      "--body",
      input.body,
      "--base",
      input.baseBranch,
      "--head",
      input.headBranch,
    ],
    {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      cwd: input.repoDir,
    },
  ).trim();
}

function resolveGhCommand(): string {
  const explicit = process.env.GH_BIN;
  if (explicit) {
    return explicit;
  }
  return "gh";
}

if (isMainModule(import.meta.url)) {
  void main();
}
