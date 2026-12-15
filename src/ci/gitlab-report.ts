import { dispatchAgents } from "../util/agents-install.ts";
import { isMainModule } from "../util/is-main-module.ts";
import { flowReporter } from "./report-core.ts";
import { runReporter, upsertComment as upsertPlatformComment, type GitLabReporterEnv } from "./gitlab-adapter.ts";

export { artifactUrl } from "./gitlab-adapter.ts";
export type { ReportNote as GitLabNote } from "./report-core.ts";
export type { FlowResult } from "./report-core.ts";
export { buildComment, findStickyNote, isZeroSummary } from "./report-core.ts";
export type { GitLabReporterEnv } from "./gitlab-adapter.ts";

export function upsertComment(env: GitLabReporterEnv, body: string, fetchImpl: typeof fetch = fetch): Promise<void> {
  return upsertPlatformComment({ ...env, marker: env.marker ?? flowReporter.marker }, body, fetchImpl);
}

export function main(argv = process.argv.slice(2)): Promise<void> {
  return dispatchAgents("flow-delta-gitlab", argv) ?? runReporter(flowReporter, argv);
}

if (isMainModule(import.meta.url)) void main();
