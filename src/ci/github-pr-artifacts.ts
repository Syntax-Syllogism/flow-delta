import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import type { GitHubReporterEnv } from "./github-adapter.ts";

export interface PublishArtifactsInput {
  env: GitHubReporterEnv;
  inputDir: string;
  label: string;
  stems: string[];
  headSha?: string;
}

export function githubHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "Content-Type": "application/json",
  };
}

/** Returns the PR artifact page URL for each HTML file successfully published. */
export async function publishPrArtifacts(
  { env, inputDir, label, stems, headSha }: PublishArtifactsInput,
  fetchImpl: typeof fetch,
): Promise<Record<string, string>> {
  const published: Record<string, string> = {};
  if (stems.length === 0) return published;

  const prPath = `${env.owner}/${env.repo}/pulls/${env.prNumber}`;
  const prApiUrl = `${env.apiUrl.replace(/\/+$/, "")}/repos/${prPath}`;
  const pageUrl = `${env.serverUrl.replace(/\/+$/, "")}/${env.owner}/${env.repo}/pull/${env.prNumber}`;
  const headers = githubHeaders(env.token);
  const commitOid = headSha ?? (await resolveHeadSha(prApiUrl, headers, fetchImpl));

  for (const stem of stems) {
    const file = `${stem}.html`;
    let html: string;
    try {
      html = await readFile(join(inputDir, file), "utf8");
    } catch (error) {
      console.error(`Could not read ${file} for GitHub PR artifact: ${errorMessage(error)}`);
      continue;
    }

    try {
      const name = encodeURIComponent(`${label} ${file}`);
      const body = JSON.stringify({ type: "embedded_html", body: html, commit_oid: commitOid });
      const send = () =>
        fetchImpl(`${prApiUrl}/artifacts/${name}`, {
          method: "PUT",
          headers,
          body,
          signal: AbortSignal.timeout(30_000),
        });
      let response = await send();
      if (response.status === 429) {
        const delay = retryDelay(response.headers.get("Retry-After"));
        await response.body?.cancel();
        await setTimeout(delay);
        response = await send();
      }

      if (!response.ok) {
        const detail = (await response.text()).slice(0, 200);
        console.error(`Could not publish GitHub PR artifact ${file}: HTTP ${response.status} ${detail}`);
        if ([409, 413, 422].includes(response.status)) continue;
        break;
      }

      const artifact = (await response.json()) as { number?: unknown } | null;
      if (typeof artifact?.number !== "number" || !Number.isSafeInteger(artifact.number) || artifact.number < 1) {
        throw new Error(`HTTP ${response.status} response has no valid artifact number`);
      }
      published[file] = `${pageUrl}/artifacts/${artifact.number}`;
    } catch (error) {
      console.error(`Could not publish GitHub PR artifact ${file}: ${errorMessage(error)}`);
      break;
    }
  }
  return published;
}

async function resolveHeadSha(
  url: string,
  headers: Record<string, string>,
  fetchImpl: typeof fetch,
): Promise<string | undefined> {
  try {
    const response = await fetchImpl(url, { headers, signal: AbortSignal.timeout(30_000) });
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 200);
      throw new Error(`HTTP ${response.status} ${detail}`);
    }
    const pr = (await response.json()) as { head?: { sha?: unknown } } | null;
    if (typeof pr?.head?.sha === "string" && pr.head.sha.length > 0) return pr.head.sha;
    throw new Error("response has no head SHA");
  } catch (error) {
    console.error(`Could not resolve GitHub PR head for artifacts: ${errorMessage(error)}`);
    return undefined;
  }
}

function retryDelay(retryAfter: string | null): number {
  if (retryAfter === null) return 1_000;
  const delay = /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1_000 : Date.parse(retryAfter) - Date.now();
  return Number.isNaN(delay) ? 1_000 : Math.min(60_000, Math.max(0, delay));
}

function errorMessage(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 200);
}
