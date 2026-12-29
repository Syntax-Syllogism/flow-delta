import { agentsUsage, dispatchAgents } from "./util/agents-install.ts";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { discoverGitMetadataFiles } from "./io/discover-git-metadata.ts";
import { readMetadataFromFile, readMetadataFromGit } from "./io/read-metadata.ts";
import { artifactStem, gitArtifactEntries } from "./util/file-name.ts";
import { isMainModule } from "./util/is-main-module.ts";
import { diffPage, type PageDiff } from "./flexipage/diff-page.ts";
import { parseFlexiPage } from "./flexipage/parse.ts";
import type { PageModel } from "./flexipage/page-model.ts";
import { renderOutline } from "./flexipage/render-outline.ts";
import { versionLine } from "./util/version.ts";

export interface FlexiPageCliOptions {
  old?: string;
  new?: string;
  from?: string;
  to?: string;
  repo?: string;
  path?: string;
  out?: string;
  json?: boolean;
  help?: boolean;
  version?: boolean;
}

type ParsedOptions = FlexiPageCliOptions & { "changed-only"?: boolean };

type RunMode =
  | { kind: "file"; old: string; new: string }
  | { kind: "git"; repo: string; from: string; to: string; path: string; changedOnly: boolean };

interface RunContext {
  outDir: string;
  writeJson: boolean;
}

const DEFAULT_PATH = "force-app/**/*.flexipage-meta.xml";

const CLI_USAGE = `Usage:
  flexipage-delta --old <old.flexipage-meta.xml> --new <new.flexipage-meta.xml> [--out dir] [--json]
  flexipage-delta --from <ref> --to <ref> --repo <path> [--path <glob>] [--changed-only] [--out dir] [--json]
  ${agentsUsage("flexipage-delta")}
  flexipage-delta --version`;

export async function main(argv = process.argv.slice(2)): Promise<void> {
  const setup = dispatchAgents("flexipage-delta", argv);
  if (setup) return setup;
  if (argv.includes("--version")) {
    console.log(versionLine("flexipage-delta"));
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
        "changed-only": { type: "boolean" },
        help: { type: "boolean", short: "h" },
        version: { type: "boolean" },
      },
      allowPositionals: false,
    });
  } catch (error) {
    const parseError = error as NodeJS.ErrnoException;
    if (parseError.code?.startsWith("ERR_PARSE_ARGS")) {
      console.error(`${parseError.message}\nRun flexipage-delta --help for usage.`);
      process.exitCode = 1;
      return;
    }
    throw error;
  }
  const options = parsed.values as ParsedOptions;
  if (options.help) {
    console.log(CLI_USAGE);
    return;
  }
  try {
    const mode = parseMode(options);
    const context: RunContext = {
      outDir: resolve(options.out ?? "./flexipage-delta-out"),
      writeJson: Boolean(options.json),
    };
    mkdirSync(context.outDir, { recursive: true });
    await (mode.kind === "file" ? runFileMode(mode, context) : runGitMode(mode, context));
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  }
}

function parseMode(options: ParsedOptions): RunMode {
  const flagGroups = [
    ["old", "new"],
    ["from", "to", "repo", "path", "changed-only"],
  ] as const;
  const active = flagGroups
    .map((flags) => flags.filter((flag) => options[flag] !== undefined))
    .filter((flags) => flags.length);
  if (active.length > 1) {
    throw new Error(
      `Conflicting mode flags: ${active
        .flat()
        .map((flag) => `--${flag}`)
        .join(", ")}.`,
    );
  }
  const [flags] = active;
  if (!flags) throw new Error("Specify either --old/--new or --from/--to/--repo");
  if (flags.some((flag) => flag === "old" || flag === "new")) {
    if (!options.old || !options.new) throw new Error("File mode requires both --old and --new");
    return { kind: "file", old: options.old, new: options.new };
  }
  const { repo, from, to, path = DEFAULT_PATH } = options;
  if (!repo || !from || !to) throw new Error("Git mode requires --from, --to, and --repo");
  return { kind: "git", repo, from, to, path, changedOnly: Boolean(options["changed-only"]) };
}

async function runFileMode(mode: Extract<RunMode, { kind: "file" }>, context: RunContext): Promise<void> {
  await writeArtifacts(
    {
      oldModel: await parseFlexiPage(readMetadataFromFile(mode.old)),
      newModel: await parseFlexiPage(readMetadataFromFile(mode.new)),
      stem: artifactStem(mode.new),
    },
    context,
  );
}

async function runGitMode(mode: Extract<RunMode, { kind: "git" }>, context: RunContext): Promise<void> {
  const { repo, from, to, path, changedOnly } = mode;
  let failed = false;
  const files = discoverGitMetadataFiles({ repo, fromRef: from, toRef: to, pattern: path, changedOnly });
  for (const { file: filePath, stem } of gitArtifactEntries(files)) {
    try {
      const oldXml = readMetadataFromGit(repo, from, filePath);
      const newXml = readMetadataFromGit(repo, to, filePath);
      await writeArtifacts(
        {
          oldModel: oldXml === null ? emptyPage() : await parseFlexiPage(oldXml),
          newModel: newXml === null ? emptyPage() : await parseFlexiPage(newXml),
          stem,
        },
        context,
      );
    } catch (error) {
      failed = true;
      console.error(`${filePath}: ${(error as Error).message}`);
    }
  }
  if (failed) process.exitCode = 1;
}

function emptyPage(): PageModel {
  return { pageName: "(unknown)", header: {}, regions: [] };
}

async function writeArtifacts(
  { oldModel, newModel, stem }: { oldModel: PageModel; newModel: PageModel; stem: string },
  { outDir, writeJson }: RunContext,
): Promise<void> {
  const diff = diffPage(oldModel, newModel);
  writeFileSync(join(outDir, `${stem}.html`), renderOutline(diff, { template: newModel.header.template }), "utf8");
  if (writeJson) writeFileSync(join(outDir, `${stem}.diff.json`), JSON.stringify(diff, null, 2), "utf8");
  console.log(
    `${diff.pageName}: components +${diff.summary.addedComponents}/−${diff.summary.removedComponents}/~${diff.summary.modifiedComponents}; regions +${diff.summary.addedRegions}/−${diff.summary.removedRegions}/~${diff.summary.modifiedRegions}; page attributes ${diff.summary.changedPageAttributes}`,
  );
}

if (isMainModule(import.meta.url)) void main();
