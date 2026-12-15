import { agentsUsage, dispatchAgents } from "./util/agents-install.ts";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import type { SfRunner } from "./io/read-flow-from-org.ts";
import { buildCompact, renderCompactJson, renderCompactMarkdown } from "./render/compact.ts";
import { isMainModule } from "./util/is-main-module.ts";
import { packageVersion, versionLine } from "./util/version.ts";
import { progress, type Artifact, type RunContext } from "./cli/artifacts.ts";
import { runFileMode } from "./cli/file-mode.ts";
import { runGitMode } from "./cli/git-mode.ts";
import { orgDependencies, runOrgMode } from "./cli/org-mode.ts";
import { parseMode, type ParsedCliOptions, type RunMode } from "./cli/options.ts";
import { runAsBuiltMode, snapshotDependencies } from "./cli/snapshot-mode.ts";

const CLI_USAGE = `Usage:
  flow-delta --old <old.flow-meta.xml> --new <new.flow-meta.xml> [--out dir] [--json] [--format md|json]
  flow-delta --from <ref> --to <ref> --repo <path> --path <glob> [--changed-only] [--out dir] [--json] [--format md|json]
  flow-delta --org <alias> [--flow <Name>] [--from-version <n> --to-version <n>] [--interactive] [--keep] [--out dir] [--json] [--format md|json]
  flow-delta --as-built --file <flow.flow-meta.xml> [--out dir] [--json] [--format md|json]
  flow-delta --as-built --org <alias> --flow <Name> [--flow-version <n>] [--out dir] [--json] [--format md|json]
  flow-delta --as-built --repo <path> --at <ref> --path <glob> [--out dir] [--json] [--format md|json]
  ${agentsUsage("flow-delta")}
  flow-delta --version

Explain a Flow with --as-built and --format md.
`;

export async function main(argv = process.argv.slice(2), sfRunner?: SfRunner): Promise<void> {
  const setup = dispatchAgents("flow-delta", argv);
  if (setup) return setup;
  if (argv.includes("--version")) {
    console.log(versionLine("flow-delta"));
    return;
  }
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      options: {
        old: { type: "string" },
        new: { type: "string" },
        from: { type: "string" },
        to: { type: "string" },
        repo: { type: "string" },
        path: { type: "string" },
        out: { type: "string" },
        json: { type: "boolean" },
        format: { type: "string" },
        "changed-only": { type: "boolean" },
        org: { type: "string" },
        flow: { type: "string" },
        "from-version": { type: "string" },
        "to-version": { type: "string" },
        "flow-version": { type: "string" },
        "as-built": { type: "boolean" },
        file: { type: "string" },
        at: { type: "string" },
        interactive: { type: "boolean" },
        keep: { type: "boolean" },
        help: { type: "boolean", short: "h" },
        version: { type: "boolean" },
      },
      allowPositionals: false,
    });
  } catch (error) {
    const parseError = error as NodeJS.ErrnoException;
    if (parseError.code?.startsWith("ERR_PARSE_ARGS")) {
      console.error(`${parseError.message}\nRun flow-delta --help for usage.`);
      process.exitCode = 1;
      return;
    }
    throw error;
  }

  if (parsed.values.help) {
    console.log(CLI_USAGE.trimEnd());
    return;
  }

  const { format, interactive } = parsed.values;
  if (format !== undefined && format !== "md" && format !== "json") {
    console.error("--format must be md or json.\nRun flow-delta --help for usage.");
    process.exitCode = 1;
    return;
  }
  if (format && interactive) {
    console.error("--format cannot be combined with --interactive");
    process.exitCode = 1;
    return;
  }

  try {
    const options = parsed.values as ParsedCliOptions;
    const mode = parseMode(options);
    const writeJson = Boolean(options.json);
    const outDir =
      !format || options.out !== undefined || writeJson ? resolve(options.out ?? "./flow-delta-out") : undefined;
    const context: RunContext = { outDir, writeJson, format };
    if (outDir) mkdirSync(outDir, { recursive: true });

    const artifacts = await runMode(mode, context, sfRunner);
    if (outDir) progress(context, `Artifacts written to ${outDir}`);
    if (format) {
      const document = buildCompact(
        artifacts.map(({ diff }) => diff),
        new Map(artifacts.flatMap(({ diff, source }) => (source ? [[diff, source] as const] : []))),
        packageVersion(),
      );
      const report =
        format === "json"
          ? renderCompactJson(document)
          : renderCompactMarkdown(
              document,
              artifacts.map(({ diff, snapshot }) =>
                snapshot && diff.snapshotMeta ? { model: snapshot, meta: diff.snapshotMeta } : undefined,
              ),
            );
      console.log(report.slice(0, -1));
    }
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  }
}

function runMode(mode: RunMode, context: RunContext, runner?: SfRunner): Promise<Artifact[]> {
  switch (mode.kind) {
    case "file":
      return runFileMode(mode, context);
    case "git":
      return runGitMode(mode, context);
    case "org":
      return runOrgMode(mode, context, orgDependencies(runner));
    default:
      return runAsBuiltMode(mode, context, snapshotDependencies(runner));
  }
}

if (isMainModule(import.meta.url)) void main();
