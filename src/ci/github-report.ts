import { dispatchAgents } from "../util/agents-install.ts";
import { isMainModule } from "../util/is-main-module.ts";
import { flowReporter } from "./report-core.ts";
import { runReporter, upsertComment as upsertPlatformComment, type GitHubReporterEnv } from "./github-adapter.ts";

export { artifactUrl } from "./github-adapter.ts";
export type { GitHubComment } from "./github-adapter.ts";
export type { FlowResult } from "./report-core.ts";
export { buildComment, findStickyNote, isZeroSummary } from "./report-core.ts";
export type { GitHubReporterEnv } from "./github-adapter.ts";

export function upsertComment(env: GitHubReporterEnv, body: string, fetchImpl: typeof fetch = fetch): Promise<void> {
  return upsertPlatformComment({ ...env, marker: env.marker ?? flowReporter.marker }, body, fetchImpl);
}

export function main(argv = process.argv.slice(2)): Promise<void> {
  return dispatchAgents("flow-delta-github", argv) ?? runReporter(flowReporter, argv);
}

if (isMainModule(import.meta.url)) void main();
