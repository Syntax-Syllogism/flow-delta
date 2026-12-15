import { dispatchAgents } from "../util/agents-install.ts";
import { isMainModule } from "../util/is-main-module.ts";
import { flexiPageReporter } from "./report-core.ts";
import { runReporter, upsertComment as upsertPlatformComment, type GitHubReporterEnv } from "./github-adapter.ts";

export { artifactUrl } from "./github-adapter.ts";
export type { GitHubComment } from "./github-adapter.ts";
export type { FlexiPageResult } from "./report-core.ts";
export { buildFlexiPageComment as buildComment, isZeroPageSummary as isZeroSummary } from "./report-core.ts";
export type FlexiPageGitHubEnv = GitHubReporterEnv;

export function upsertComment(env: FlexiPageGitHubEnv, body: string, fetchImpl: typeof fetch = fetch): Promise<void> {
  return upsertPlatformComment({ ...env, marker: env.marker ?? flexiPageReporter.marker }, body, fetchImpl);
}

export function main(argv = process.argv.slice(2)): Promise<void> {
  return dispatchAgents("flexipage-delta-github", argv) ?? runReporter(flexiPageReporter, argv);
}

if (isMainModule(import.meta.url)) void main();
