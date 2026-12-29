import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import type { GitHubReporterEnv } from "./github-adapter.ts";
import { fetchWithTimeout } from "./report-core.ts";

const MAX_THROTTLE_RETRIES = 3;
/** Total throttle waiting allowed across all artifacts in one call. */
const THROTTLE_WAIT_BUDGET_MS = 120_000;
const MIN_RETRY_DELAY_MS = 1_000;
/** Also the delay when GitHub sends no usable `Retry-After`. */
const MAX_RETRY_DELAY_MS = 60_000;
/** A real time of day: `Date.parse` reads `12:00:99` as `12:00:00`. A leap second is not accepted. */
const TIME_OF_DAY = String.raw`(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d`;
/** The IMF-fixdate and obsolete RFC 850 forms of an HTTP-date (RFC 9110). */
const HTTP_DATE = new RegExp(
  String.raw`^(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} [A-Z][a-z]{2} \d{4}|(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day, \d{2}-[A-Z][a-z]{2}-\d{2}) ${TIME_OF_DAY} GMT$`,
);
/** The obsolete asctime form, which names no zone but means GMT. */
const ASCTIME_DATE = new RegExp(
  String.raw`^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) [A-Z][a-z]{2} [ \d]\d ${TIME_OF_DAY} \d{4}$`,
);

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
  sleep: (ms: number) => Promise<unknown> = setTimeout,
): Promise<Record<string, string>> {
  const published: Record<string, string> = {};
  if (stems.length === 0) return published;

  const prPath = `${env.owner}/${env.repo}/pulls/${env.prNumber}`;
  const prApiUrl = `${env.apiUrl.replace(/\/+$/, "")}/repos/${prPath}`;
  const pageUrl = `${env.serverUrl.replace(/\/+$/, "")}/${env.owner}/${env.repo}/pull/${env.prNumber}`;
  const headers = githubHeaders(env.token);
  const commitOid = headSha ?? (await resolveHeadSha(prApiUrl, headers, fetchImpl));

  let waitedMs = 0;
  for (const [index, stem] of stems.entries()) {
    const file = `${stem}.html`;
    const remaining = stems.length - index - 1;
    const stopNote = remaining > 0 ? `; stopped publishing, ${remaining} more not attempted` : "";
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
      const send = () => fetchWithTimeout(fetchImpl, `${prApiUrl}/artifacts/${name}`, { method: "PUT", headers, body });
      let response = await send();
      let detail = "";
      for (let retries = 0; !response.ok; retries += 1) {
        detail = (await response.text()).slice(0, 200);
        const delay = retryDelay(response.headers.get("Retry-After"));
        if (!isThrottled(response, detail)) break;
        if (retries === MAX_THROTTLE_RETRIES || waitedMs + delay > THROTTLE_WAIT_BUDGET_MS) break;
        console.error(`GitHub throttled PR artifact writes; retrying ${file} in ${Math.ceil(delay / 1_000)}s`);
        await sleep(delay);
        waitedMs += delay;
        response = await send();
      }

      if (!response.ok) {
        const skip = [409, 413, 422].includes(response.status);
        console.error(
          `Could not publish GitHub PR artifact ${file}: HTTP ${response.status} ${detail}${skip ? "" : stopNote}`,
        );
        if (skip) continue;
        break;
      }

      const artifact = (await response.json()) as { number?: unknown } | null;
      if (typeof artifact?.number !== "number" || !Number.isSafeInteger(artifact.number) || artifact.number < 1) {
        throw new Error(`HTTP ${response.status} response has no valid artifact number`);
      }
      published[file] = `${pageUrl}/artifacts/${artifact.number}`;
    } catch (error) {
      console.error(`Could not publish GitHub PR artifact ${file}: ${errorMessage(error)}${stopNote}`);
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
    const response = await fetchWithTimeout(fetchImpl, url, { headers });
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

/** A `403` is also how GitHub reports a secondary rate limit; other `403`s are permission errors. */
function isThrottled(response: Response, detail: string): boolean {
  if (response.status === 429) return true;
  return response.status === 403 && (response.headers.has("Retry-After") || /secondary rate limit/i.test(detail));
}

function retryDelay(retryAfter: string | null): number {
  if (retryAfter === null) return MAX_RETRY_DELAY_MS;
  const delay = /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1_000 : parseHttpDate(retryAfter) - Date.now();
  if (Number.isNaN(delay)) return MAX_RETRY_DELAY_MS;
  return Math.min(MAX_RETRY_DELAY_MS, Math.max(MIN_RETRY_DELAY_MS, delay));
}

/** `NaN` unless the value is an HTTP-date: `Date.parse` alone also reads `1.5` and `-1` as dates. */
function parseHttpDate(value: string): number {
  let time = Number.NaN;
  if (ASCTIME_DATE.test(value)) time = Date.parse(`${value} GMT`);
  else if (HTTP_DATE.test(value)) time = Date.parse(value);
  // `Date.parse` rolls 30 Feb over to a later day. The first number in every form is the day.
  return new Date(time).getUTCDate() === Number(/\d+/.exec(value)?.[0]) ? time : Number.NaN;
}

function errorMessage(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 200);
}
