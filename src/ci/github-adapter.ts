import { agentsUsage } from "../util/agents-install.ts";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { versionLine } from "../util/version.ts";
import { githubHeaders, publishPrArtifacts } from "./github-pr-artifacts.ts";
import { findStickyNote, type ReporterProduct, resolveInputDir, loadArtifactUrls } from "./report-core.ts";

export interface GitHubComment {
  id: number;
  body: string;
  user?: {
    login?: string;
  };
}

export interface GitHubReporterEnv {
  apiUrl: string;
  owner: string;
  repo: string;
  prNumber: string;
  serverUrl: string;
  runId: string;
  token: string;
  commitSha?: string;
  marker?: string;
}

export function artifactUrl(env: Pick<GitHubReporterEnv, "serverUrl" | "owner" | "repo" | "runId">): string {
  const base = env.serverUrl.replace(/\/+$/, "");
  return `${base}/${env.owner}/${env.repo}/actions/runs/${env.runId}`;
}

export async function upsertComment(
  env: GitHubReporterEnv & { marker: string },
  body: string,
  fetchImpl: typeof fetch,
  updateOnly = false,
): Promise<void> {
  const headers = githubHeaders(env.token);
  const marker = env.marker;
  const comments = await listComments(fetchImpl, env, headers);
  const sticky = findStickyNote(
    comments.map((comment) => ({ id: comment.id, body: comment.body })),
    marker,
  );

  if (sticky) {
    await requestJson(fetchImpl, `${env.apiUrl}/repos/${env.owner}/${env.repo}/issues/comments/${sticky.id}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ body }),
    });
  } else if (!updateOnly) {
    await requestJson(fetchImpl, `${env.apiUrl}/repos/${env.owner}/${env.repo}/issues/${env.prNumber}/comments`, {
      method: "POST",
      headers,
      body: JSON.stringify({ body }),
    });
  }
}

export async function runReporter<T extends { stem: string }>(
  product: ReporterProduct<T>,
  argv: string[],
): Promise<void> {
  const bin = `${product.bin}-github`;
  if (argv.includes("--version")) {
    console.log(versionLine(bin));
    return;
  }
  try {
    const parsed = parseArgs({
      args: argv,
      options: {
        in: { type: "string" },
        "api-url": { type: "string" },
        repo: { type: "string" },
        pr: { type: "string" },
        "server-url": { type: "string" },
        "run-id": { type: "string" },
        token: { type: "string" },
        "commit-sha": { type: "string" },
        "artifact-urls": { type: "string" },
        marker: { type: "string" },
        help: { type: "boolean", short: "h" },
        version: { type: "boolean" },
      },
      allowPositionals: false,
    });

    if (parsed.values.help) {
      console.log(`Usage:
  ${bin} --in <${product.inputDir}> [--api-url <url>] [--repo <owner/repo>] [--pr <number>]
    [--server-url <url>] [--run-id <id>] [--token <token>] [--commit-sha <sha>]
    [--artifact-urls <manifest.json>] [--marker <marker>]
  ${agentsUsage(bin)}
  ${bin} --version`);
      return;
    }

    const inputDir = resolveInputDir(product, parsed.values.in);
    const records = product.readResults(inputDir);

    const eventPr = readEventPr();
    const prNumber = stringValueOptional(parsed.values.pr) ?? eventPr?.number;
    if (prNumber === undefined) {
      console.error("No pull request number resolved (not a pull_request event); skipping GitHub comment.");
      return;
    }

    const env = resolveEnv(parsed.values, product.marker, prNumber);
    const urls = loadArtifactUrls(stringValueOptional(parsed.values["artifact-urls"]));
    const fallbackUrl = artifactUrl(env);
    const published = await publishPrArtifacts(
      {
        env,
        inputDir,
        label: product.artifactLabel,
        stems: records.map(({ stem }) => stem),
        headSha: eventPr?.number === prNumber ? eventPr.headSha : undefined,
      },
      fetch,
    );
    let downloadUrl: string | undefined;
    const results = records.map((record) => {
      const key = `${record.stem}.html`;
      const manifestUrl = urls[key];
      const prArtifactUrl = published[key];
      if (prArtifactUrl && !manifestUrl) downloadUrl = fallbackUrl;
      return {
        ...record,
        artifactUrl: manifestUrl ?? prArtifactUrl ?? fallbackUrl,
        prArtifactUrl: manifestUrl ? prArtifactUrl : undefined,
      };
    });

    const body = product.buildComment(results, {
      marker: env.marker,
      commitSha: env.commitSha,
      downloadUrl,
    });
    await upsertComment(env, body, fetch, records.length === 0);
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  }
}

function readEventPr(): { number: string; headSha?: string } | undefined {
  const eventPath = process.env.GITHUB_EVENT_PATH;
  if (!eventPath) {
    return undefined;
  }

  try {
    const event = JSON.parse(readFileSync(eventPath, "utf8")) as {
      pull_request?: { number?: unknown; head?: { sha?: unknown } };
    };
    const pr = event.pull_request;
    if (typeof pr?.number === "number") {
      const sha = pr.head?.sha;
      return { number: String(pr.number), headSha: typeof sha === "string" && sha.length > 0 ? sha : undefined };
    }
  } catch {
    return undefined;
  }
}

function resolveEnv(
  values: Record<string, string | boolean | undefined>,
  defaultMarker: string,
  prNumber: string,
): GitHubReporterEnv & { marker: string } {
  const apiUrl = stringValueOptional(values["api-url"] ?? process.env.GITHUB_API_URL) ?? "https://api.github.com";
  const repoFull = stringValue(values.repo ?? process.env.GITHUB_REPOSITORY, "GITHUB_REPOSITORY");
  const [owner, repo] = repoFull.split("/");
  if (!owner || !repo || repoFull.split("/").length !== 2) {
    throw new Error(`Invalid repo (expected owner/repo): ${repoFull}`);
  }
  const serverUrl = stringValueOptional(values["server-url"] ?? process.env.GITHUB_SERVER_URL) ?? "https://github.com";
  const runId = stringValue(values["run-id"] ?? process.env.GITHUB_RUN_ID, "GITHUB_RUN_ID");
  const token = stringValue(values.token ?? process.env.GITHUB_TOKEN, "GITHUB_TOKEN");
  const commitSha = stringValueOptional(values["commit-sha"] ?? process.env.GITHUB_SHA);
  const marker = stringValueOptional(values.marker) ?? defaultMarker;

  return { apiUrl, owner, repo, prNumber, serverUrl, runId, token, commitSha, marker };
}

function stringValue(value: string | boolean | undefined, name: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Missing required value: ${name}`);
  }
  return value;
}

function stringValueOptional(value: string | boolean | undefined): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

async function listComments(
  fetchImpl: typeof fetch,
  env: GitHubReporterEnv,
  headers: Record<string, string>,
): Promise<GitHubComment[]> {
  const comments: GitHubComment[] = [];
  let page = 1;

  while (true) {
    const response = await fetchImpl(
      `${env.apiUrl}/repos/${env.owner}/${env.repo}/issues/${env.prNumber}/comments?per_page=100&page=${page}`,
      { headers },
    );
    const pageComments = await parseResponse<GitHubComment[]>(response, "list PR comments");
    comments.push(...pageComments);
    if (pageComments.length < 100) {
      return comments;
    }
    page += 1;
  }
}

async function requestJson<T>(fetchImpl: typeof fetch, url: string, init: RequestInit, label = url): Promise<T> {
  const response = await fetchImpl(url, init);
  return parseResponse<T>(response, label);
}

async function parseResponse<T>(response: Response, label: string): Promise<T> {
  const body = await response.text();
  if (!response.ok) {
    throw new Error(`${label} failed: ${response.status} ${body}`);
  }
  return body.length > 0 ? (JSON.parse(body) as T) : (undefined as T);
}
