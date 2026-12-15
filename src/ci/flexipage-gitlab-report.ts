import { dispatchAgents } from "../util/agents-install.ts";
import { isMainModule } from "../util/is-main-module.ts";
import { flexiPageReporter } from "./report-core.ts";
import { runReporter, upsertComment as upsertPlatformComment, type GitLabReporterEnv } from "./gitlab-adapter.ts";

export { artifactUrl } from "./gitlab-adapter.ts";
export type { ReportNote as GitLabNote } from "./report-core.ts";
export type { FlexiPageResult } from "./report-core.ts";
export { buildFlexiPageComment as buildComment, isZeroPageSummary as isZeroSummary } from "./report-core.ts";
export type FlexiPageGitLabEnv = GitLabReporterEnv;

export function upsertComment(env: FlexiPageGitLabEnv, body: string, fetchImpl: typeof fetch = fetch): Promise<void> {
  return upsertPlatformComment({ ...env, marker: env.marker ?? flexiPageReporter.marker }, body, fetchImpl);
}

export function main(argv = process.argv.slice(2)): Promise<void> {
  return dispatchAgents("flexipage-delta-gitlab", argv) ?? runReporter(flexiPageReporter, argv);
}

if (isMainModule(import.meta.url)) void main();
