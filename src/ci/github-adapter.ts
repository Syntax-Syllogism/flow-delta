import { agentsUsage } from "../util/agents-install.ts";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { versionLine } from "../util/version.ts";
import { githubHeaders, publishPrArtifacts } from "./github-pr-artifacts.ts";
import { fetchWithTimeout, type ReporterProduct, resolveInputDir, loadArtifactUrls } from "./report-core.ts";

export interface GitHubComment {
  id: number;
  body: string;
  user?: {
    id?: number;
    login?: string;
    type?: string;
  } | null;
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
  /** Comment author for an installation token; replaces the GraphQL `viewer` lookup. */
  botLogin?: string;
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
  const sticky = await findOwnStickyComment(fetchImpl, env, headers, comments, marker);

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

/**
 * Finds the sticky comment this token wrote. Other comments can contain the marker (a quote-reply does),
 * so the body has to start with it and the author has to match. An unknown token owner matches nothing.
 */
async function findOwnStickyComment(
  fetchImpl: typeof fetch,
  env: GitHubReporterEnv,
  headers: Record<string, string>,
  comments: GitHubComment[],
  marker: string,
): Promise<GitHubComment | undefined> {
  const marked = comments.filter((comment) => startsWithMarker(comment.body, marker));
  if (marked.length === 0) return undefined;

  const authorId = await resolveTokenUserId(fetchImpl, env, headers);
  if (authorId !== undefined) return marked.find((comment) => comment.user?.id === authorId);

  const login = env.botLogin ?? (await resolveViewerLogin(fetchImpl, env, headers));
  return login === undefined ? undefined : marked.find((comment) => comment.user?.login === login);
}

/** The whole marker, which may span lines, followed by a line break or the end of the body. */
function startsWithMarker(body: string, marker: string): boolean {
  const lines = (text: string) => `${text.replaceAll("\r\n", "\n")}\n`;
  return lines(body).startsWith(lines(marker));
}

/** Returns undefined for installation tokens such as the Actions `GITHUB_TOKEN`, which get 403 from `/user`. */
async function resolveTokenUserId(
  fetchImpl: typeof fetch,
  env: GitHubReporterEnv,
  headers: Record<string, string>,
): Promise<number | undefined> {
  const response = await fetchWithTimeout(fetchImpl, `${env.apiUrl}/user`, { headers });
  if (response.status === 403) {
    await response.body?.cancel();
    return undefined;
  }
  const user = await parseResponse<{ id?: unknown }>(response, "resolve token user");
  if (typeof user?.id !== "number") {
    throw new Error("resolve token user failed: response has no user id");
  }
  return user.id;
}

/** GitHub's answer when an installation token may not ask. Rate limits and outages answer differently. */
const REFUSED = "Resource not accessible by integration";

/**
 * Asks GraphQL who an installation token posts as; REST has no endpoint for that. Every installation token
 * looks alike, so the answer is never assumed. Returns undefined only when GitHub refuses the question.
 * Any other reply without a login throws, so that nothing is written on a lookup that could succeed later.
 */
async function resolveViewerLogin(
  fetchImpl: typeof fetch,
  env: GitHubReporterEnv,
  headers: Record<string, string>,
): Promise<string | undefined> {
  // REST is at `/api/v3` on GitHub Enterprise Server, and GraphQL at `/api/graphql`.
  const url = `${env.apiUrl.replace(/\/+$/, "").replace(/\/v3$/, "")}/graphql`;
  const response = await fetchWithTimeout(fetchImpl, url, {
    method: "POST",
    headers,
    body: JSON.stringify({ query: "query { viewer { login } }" }),
  });
  if (response.status === 403) {
    const body = await response.text();
    if (body.includes(REFUSED)) return undefined;
    throw new Error(`resolve token login failed: 403 ${body}`);
  }
  const result = await parseResponse<{
    data?: { viewer?: { login?: unknown } | null } | null;
    errors?: Array<{ message?: unknown }>;
  }>(response, "resolve token login");
  const login = result?.data?.viewer?.login;
  if (typeof login === "string" && login.length > 0) return login;
  if (result?.errors?.length && result.errors.every((error) => error.message === REFUSED)) return undefined;
  throw new Error(`resolve token login failed: ${response.status} ${JSON.stringify(result)}`);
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
        "bot-login": { type: "string" },
        help: { type: "boolean", short: "h" },
        version: { type: "boolean" },
      },
      allowPositionals: false,
    });

    if (parsed.values.help) {
      console.log(`Usage:
  ${bin} --in <${product.inputDir}> [--api-url <url>] [--repo <owner/repo>] [--pr <number>]
    [--server-url <url>] [--run-id <id>] [--token <token>] [--commit-sha <sha>]
    [--artifact-urls <manifest.json>] [--marker <marker>] [--bot-login <login>]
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

  const botLogin = stringValueOptional(values["bot-login"]);

  return { apiUrl, owner, repo, prNumber, serverUrl, runId, token, commitSha, marker, botLogin };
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
    const response = await fetchWithTimeout(
      fetchImpl,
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
  const response = await fetchWithTimeout(fetchImpl, url, init);
  return parseResponse<T>(response, label);
}

async function parseResponse<T>(response: Response, label: string): Promise<T> {
  const body = await response.text();
  if (!response.ok) {
    throw new Error(`${label} failed: ${response.status} ${body}`);
  }
  return body.length > 0 ? (JSON.parse(body) as T) : (undefined as T);
}
