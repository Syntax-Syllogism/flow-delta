import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { FlowParser } from "./parser/flow_parser.ts";
import { buildModel } from "./model/build-model.ts";
import type { GraphModel } from "./model/graph-model.ts";
import { extractFlowHeader } from "./model/flow-header.ts";
import { buildSnapshotDiff, diffModel, type FlowDiff, type SnapshotMeta } from "./diff/diff-model.ts";
import { layoutDiff } from "./render/layout.ts";
import { buildCompact, renderCompactJson, renderCompactMarkdown, type CompactSource } from "./render/compact.ts";
import { parseOutlineFlow, withOutlineConnectors } from "./render/outline.ts";
import { renderHtml } from "./render/render-html.ts";
import { discoverGitMetadataFiles, discoverGitMetadataFilesAtRef } from "./io/discover-git-metadata.ts";
import { readMetadataFromFile, readMetadataFromGit } from "./io/read-metadata.ts";
import {
  listFlowVersions,
  retrieveSingleFlowVersion,
  retrieveFlowVersions,
  type FlowVersion,
  type SfRunner,
} from "./io/read-flow-from-org.ts";
import { pickFlowAndVersions } from "./cli-prompt.ts";
import { ERROR_MESSAGES } from "./parser/flow_parser.ts";
import { safeFileName } from "./util/file-name.ts";
import { isMainModule } from "./util/is-main-module.ts";
import { versionLine } from "./util/version.ts";

export interface CliOptions {
  old?: string;
  new?: string;
  from?: string;
  to?: string;
  repo?: string;
  path?: string;
  out?: string;
  json?: boolean;
  format?: "md" | "json";
  help?: boolean;
  version?: boolean;
  org?: string;
  flow?: string;
  "from-version"?: string;
  "to-version"?: string;
  "flow-version"?: string;
  "as-built"?: boolean;
  file?: string;
  at?: string;
  interactive?: boolean;
  keep?: boolean;
}

type ParsedCliOptions = CliOptions & {
  "changed-only"?: boolean;
};

interface RunOutput {
  diffs: FlowDiff[];
  sources: Map<FlowDiff, CompactSource>;
  snapshots?: Map<FlowDiff, GraphModel>;
}

const CLI_USAGE = `Usage:
  flow-delta --old <old.flow-meta.xml> --new <new.flow-meta.xml> [--out dir] [--json] [--format md|json]
  flow-delta --from <ref> --to <ref> --repo <path> --path <glob> [--changed-only] [--out dir] [--json] [--format md|json]
  flow-delta --org <alias> [--flow <Name>] [--from-version <n> --to-version <n>] [--interactive] [--keep] [--out dir] [--json] [--format md|json]
  flow-delta --as-built --file <flow.flow-meta.xml> [--out dir] [--json] [--format md|json]
  flow-delta --as-built --org <alias> --flow <Name> [--flow-version <n>] [--out dir] [--json] [--format md|json]
  flow-delta --as-built --repo <path> --at <ref> --path <glob> [--out dir] [--json] [--format md|json]
  flow-delta --version

Explain a Flow with --as-built and --format md.
`;

export async function main(argv = process.argv.slice(2), sfRunner?: SfRunner): Promise<void> {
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

  const options = parsed.values as ParsedCliOptions;
  const writeJson = Boolean(options.json);
  const writeFiles = !format || options.out !== undefined || writeJson;
  const outDir = writeFiles ? resolve(options.out ?? "./flow-delta-out") : undefined;
  if (outDir) mkdirSync(outDir, { recursive: true });
  const output: RunOutput | undefined = format
    ? { diffs: [], sources: new Map(), snapshots: format === "md" && options["as-built"] ? new Map() : undefined }
    : undefined;

  try {
    if (options["as-built"]) {
      validateAsBuiltOptions(options);
      await runAsBuiltMode(options, outDir, writeJson, snapshotDependencies(sfRunner), output);
    } else if (options.old || options.new) {
      if (!options.old || !options.new) {
        throw new Error("File mode requires both --old and --new");
      }
      await runFileMode(options.old, options.new, outDir, writeJson, output);
    } else if (options.from || options.to || options.repo || options.path) {
      if (!options.from || !options.to || !options.repo || !options.path) {
        throw new Error("Git mode requires --from, --to, --repo, and --path");
      }
      await runGitMode(
        options.repo,
        options.from,
        options.to,
        options.path,
        outDir,
        writeJson,
        Boolean(options["changed-only"]),
        output,
      );
    } else if (
      options.org ||
      options.flow ||
      options["from-version"] ||
      options["to-version"] ||
      options.interactive ||
      options.keep
    ) {
      if (!options.org) {
        throw new Error("Org mode requires --org");
      }
      await runOrgMode(options, outDir, writeJson, orgDependencies(sfRunner), output);
    } else {
      throw new Error("Specify either file, git, or org mode options");
    }

    if (outDir) {
      const report = output ? console.error : console.log;
      report(`Artifacts written to ${outDir}`);
    }
    if (output) {
      const document = buildCompact(output.diffs, output.sources, readToolVersion());
      const report =
        format === "json"
          ? renderCompactJson(document)
          : renderCompactMarkdown(
              document,
              output.diffs.map((diff) => {
                const model = output.snapshots?.get(diff);
                return model && diff.snapshotMeta ? { model, meta: diff.snapshotMeta } : undefined;
              }),
            );
      console.log(report.slice(0, -1));
    }
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  }
}

function parseVersionOption(value: string | undefined, flag: string): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  const version = Number(value);
  if (!Number.isInteger(version) || version < 1) {
    throw new Error(`${flag} must be a positive integer`);
  }
  return version;
}

function validateAsBuiltOptions(options: ParsedCliOptions): void {
  const diffOnlyFlags = ["old", "new", "from", "to", "from-version", "to-version"] as const;
  const conflicting = diffOnlyFlags.find((flag) => options[flag] !== undefined);
  if (conflicting) {
    throw new Error(`--as-built cannot be combined with --${conflicting}; choose snapshot input or diff mode.`);
  }

  const fileInput = options.file !== undefined;
  const orgInput = options.org !== undefined || options.flow !== undefined || options["flow-version"] !== undefined;
  const gitInput = options.repo !== undefined || options.at !== undefined || options.path !== undefined;
  if ([fileInput, orgInput, gitInput].filter(Boolean).length !== 1) {
    throw new Error(
      "As-built mode requires exactly one input form: --file, --org with --flow, or --repo with --at and --path.",
    );
  }
  if (fileInput && !options.file) {
    throw new Error("As-built file mode requires --file <flow.flow-meta.xml>.");
  }
  if (orgInput && (!options.org || !options.flow)) {
    throw new Error("As-built org mode requires --org <alias> and --flow <Name>.");
  }
  if (gitInput && (!options.repo || !options.at || !options.path)) {
    throw new Error("As-built Git mode requires --repo, --at, and --path.");
  }
  if (options["changed-only"] || options.interactive || options.keep) {
    throw new Error("--as-built does not support --changed-only, --interactive, or --keep.");
  }
}

export interface SnapshotModeDependencies {
  listFlowVersions: typeof listFlowVersions;
  retrieveSingleFlowVersion: typeof retrieveSingleFlowVersion;
  runSnapshotFileMode: SnapshotFileMode;
}

type SnapshotFileMode = (
  filePath: string,
  outDir: string | undefined,
  writeJson: boolean,
  source: string,
  versionNumber?: number,
  output?: RunOutput,
  compactSource?: CompactSource,
) => Promise<void>;

function snapshotDependencies(runner?: SfRunner): SnapshotModeDependencies {
  return {
    listFlowVersions: (org, flow) => listFlowVersions(org, flow, runner),
    retrieveSingleFlowVersion: (org, flow, version) => retrieveSingleFlowVersion(org, flow, version, {}, runner),
    runSnapshotFileMode,
  };
}

export async function runAsBuiltMode(
  options: ParsedCliOptions,
  outDir: string | undefined,
  writeJson: boolean,
  dependencies: SnapshotModeDependencies = snapshotDependencies(),
  output?: RunOutput,
): Promise<void> {
  if (options.file) {
    await dependencies.runSnapshotFileMode(
      options.file,
      outDir,
      writeJson,
      `File ${resolve(options.file)}`,
      undefined,
      output,
      {
        kind: "file",
        new: options.file,
      },
    );
    return;
  }

  if (options.repo && options.at && options.path) {
    await runAsBuiltGitMode(options.repo, options.at, options.path, outDir, writeJson, output);
    return;
  }

  if (!options.org || !options.flow) {
    throw new Error("As-built org mode requires --org <alias> and --flow <Name>.");
  }
  const versions = dependencies.listFlowVersions(options.org, options.flow);
  if (versions.length === 0) {
    throw new Error(`Flow ${options.flow} was not found in Salesforce org ${options.org}.`);
  }
  const requestedVersion = parseVersionOption(options["flow-version"], "--flow-version");
  const selected =
    requestedVersion === undefined
      ? selectLatestSnapshotVersion(versions)
      : versions.find((version) => version.versionNumber === requestedVersion);
  if (!selected) {
    throw new Error(`Flow ${options.flow} version ${requestedVersion} was not found in Salesforce org ${options.org}.`);
  }

  console.error(
    `As-built mode: retrieving Flow ${selected.developerName} version ${selected.versionNumber} from Salesforce...`,
  );
  const retrieved = dependencies.retrieveSingleFlowVersion(options.org, selected.developerName, selected.versionNumber);
  try {
    const path = retrieved.versions[0]?.path;
    if (!path) {
      throw new Error("The `sf` retrieve response did not include the requested Flow version.");
    }
    await dependencies.runSnapshotFileMode(
      path,
      outDir,
      writeJson,
      `Salesforce org ${options.org}`,
      selected.versionNumber,
      output,
      { kind: "org", org: options.org, toVersion: selected.versionNumber },
    );
  } finally {
    retrieved.cleanup();
  }
}

function selectLatestSnapshotVersion(versions: FlowVersion[]): FlowVersion | undefined {
  const activeVersions = versions.filter((version) => version.status === "Active");
  return [...(activeVersions.length > 0 ? activeVersions : versions)].sort(
    (left, right) => right.versionNumber - left.versionNumber,
  )[0];
}

async function runAsBuiltGitMode(
  repo: string,
  ref: string,
  pattern: string,
  outDir: string | undefined,
  writeJson: boolean,
  output?: RunOutput,
): Promise<void> {
  const files = discoverGitMetadataFilesAtRef(repo, ref, pattern);
  if (files.length === 0) {
    throw new Error(`No Flow metadata files matched ${pattern} at git ref ${ref}.`);
  }
  let hadFailure = false;
  for (const filePath of files) {
    try {
      const xml = readMetadataFromGit(repo, ref, filePath);
      if (!xml) continue;
      await writeSnapshotXml(xml, outDir, writeJson, `Git ${ref}: ${filePath}`, undefined, output, {
        kind: "git",
        to: ref,
        path: filePath,
      });
    } catch (error) {
      hadFailure = true;
      console.error(`${filePath}: ${(error as Error).message}`);
    }
  }
  if (hadFailure) process.exitCode = 1;
}

export interface OrgModeDependencies {
  listFlowVersions: typeof listFlowVersions;
  retrieveFlowVersions: typeof retrieveFlowVersions;
  pickFlowAndVersions: typeof pickFlowAndVersions;
  runFileMode: typeof runFileMode;
}

function orgDependencies(runner?: SfRunner): OrgModeDependencies {
  return {
    listFlowVersions: (org, flow) => listFlowVersions(org, flow, runner),
    retrieveFlowVersions: (org, flow, versions, options) => retrieveFlowVersions(org, flow, versions, options, runner),
    pickFlowAndVersions,
    runFileMode,
  };
}

export async function runOrgMode(
  options: ParsedCliOptions,
  outDir: string | undefined,
  writeJson: boolean,
  dependencies: OrgModeDependencies = orgDependencies(),
  output?: RunOutput,
): Promise<void> {
  if (
    options.format &&
    (!options.flow || options["from-version"] === undefined || options["to-version"] === undefined)
  ) {
    throw new Error("Org mode with --format requires --flow, --from-version, and --to-version.");
  }
  console.error(
    `Org mode: querying Flow versions from Salesforce org ${options.org}${options.flow ? ` for ${options.flow}` : ""}...`,
  );
  const versions = dependencies.listFlowVersions(options.org!, options.flow);
  console.error(`Org mode: received ${versions.length} Flow version record${versions.length === 1 ? "" : "s"}.`);
  if (versions.length === 0) {
    if (options.flow) {
      throw new Error(`Flow ${options.flow} was not found in Salesforce org ${options.org}.`);
    }
    throw new Error("No Flow versions were found in the Salesforce org.");
  }

  const fromVersion = parseVersionOption(options["from-version"], "--from-version");
  const toVersion = parseVersionOption(options["to-version"], "--to-version");
  if (fromVersion !== undefined && toVersion !== undefined && fromVersion === toVersion) {
    throw new Error("--from-version and --to-version must be different flow versions.");
  }
  const shouldPrompt =
    Boolean(options.interactive) || !options.flow || fromVersion === undefined || toVersion === undefined;
  let selection: { developerName: string; fromVersion: number; toVersion: number };
  if (shouldPrompt) {
    selection = await dependencies.pickFlowAndVersions(versions, options.flow);
  } else {
    selection = {
      developerName: options.flow!,
      fromVersion,
      toVersion,
    };
  }

  const selectedVersions = versions.filter(
    (version) =>
      version.developerName === selection.developerName &&
      (version.versionNumber === selection.fromVersion || version.versionNumber === selection.toVersion),
  );
  if (selectedVersions.length !== 2) {
    const missing = [selection.fromVersion, selection.toVersion].find(
      (versionNumber) => !selectedVersions.some((version) => version.versionNumber === versionNumber),
    );
    throw new Error(
      `Flow ${selection.developerName} version ${missing} was not found in Salesforce org ${options.org}.`,
    );
  }

  console.error(
    `Org mode: retrieving Flow ${selection.developerName} versions ${selection.fromVersion} and ${selection.toVersion} from Salesforce...`,
  );
  const retrieved = dependencies.retrieveFlowVersions(
    options.org!,
    selection.developerName,
    [selection.fromVersion, selection.toVersion],
    { keep: Boolean(options.keep) },
  );
  console.error(
    `Org mode: retrieved Flow ${selection.developerName} versions ${selection.fromVersion} and ${selection.toVersion}.`,
  );
  try {
    const oldPath = retrieved.versions.find((version) => version.versionNumber === selection.fromVersion)?.path;
    const newPath = retrieved.versions.find((version) => version.versionNumber === selection.toVersion)?.path;
    if (!oldPath || !newPath) {
      throw new Error("The `sf` retrieve response did not include both requested Flow versions.");
    }
    try {
      await dependencies.runFileMode(oldPath, newPath, outDir, writeJson, output, {
        kind: "org",
        org: options.org!,
        fromVersion: selection.fromVersion,
        toVersion: selection.toVersion,
      });
    } catch (error) {
      if ((error as Error).message === ERROR_MESSAGES.flowStartNotDefined) {
        throw new Error(
          `Flow ${selection.developerName} version ${selection.fromVersion} or ${selection.toVersion} uses the legacy Flow format without a <start> element. This version is unsupported; compare a modern Flow version instead.`,
        );
      }
      throw error;
    }
  } finally {
    if (options.keep) {
      const report = output ? console.error : console.log;
      report(`Retrieved Flow versions kept in ${retrieved.workDir}`);
    } else {
      retrieved.cleanup();
    }
  }
}

async function runFileMode(
  oldPath: string,
  newPath: string,
  outDir: string | undefined,
  writeJson: boolean,
  output?: RunOutput,
  source?: CompactSource,
): Promise<void> {
  const oldXml = readMetadataFromFile(oldPath);
  const newXml = readMetadataFromFile(newPath);
  const oldModel = await buildModelWithHeader(oldXml);
  const newModel = await buildModelWithHeader(newXml);
  await writeFlowArtifact(diffModel(oldModel, newModel), outDir, writeJson, output, source);
}

async function runSnapshotFileMode(
  filePath: string,
  outDir: string | undefined,
  writeJson: boolean,
  source: string,
  versionNumber?: number,
  output?: RunOutput,
  compactSource?: CompactSource,
): Promise<void> {
  await writeSnapshotXml(
    readMetadataFromFile(filePath),
    outDir,
    writeJson,
    source,
    versionNumber,
    output,
    compactSource,
  );
}

async function writeSnapshotXml(
  xml: string,
  outDir: string | undefined,
  writeJson: boolean,
  source: string,
  versionNumber?: number,
  output?: RunOutput,
  compactSource?: CompactSource,
): Promise<void> {
  const parsed = await (output?.snapshots ? parseOutlineFlow(xml) : parseXml(xml));
  const model = buildModel(parsed);
  model.header = await extractFlowHeader(xml);
  const snapshotMeta: SnapshotMeta = {
    flowName: model.flowName,
    label: model.label,
    status: model.header?.status,
    processType: model.header?.processType ?? model.processType,
    apiVersion: model.header?.apiVersion,
    runInMode: model.header?.runInMode,
    versionNumber,
    source,
    generatedAt: new Date().toISOString(),
    toolVersion: readToolVersion(),
  };
  const diff = buildSnapshotDiff(model, snapshotMeta);
  output?.snapshots?.set(diff, withOutlineConnectors(model, parsed));
  await writeFlowArtifact(diff, outDir, writeJson, output, compactSource);
}

async function runGitMode(
  repo: string,
  from: string,
  to: string,
  pattern: string,
  outDir: string | undefined,
  writeJson: boolean,
  changedOnly: boolean,
  output?: RunOutput,
): Promise<void> {
  const files = discoverGitMetadataFiles({
    repo,
    fromRef: from,
    toRef: to,
    pattern,
    changedOnly,
  });
  let hadFailure = false;

  for (const filePath of files) {
    try {
      const oldXml = readMetadataFromGit(repo, from, filePath);
      const newXml = readMetadataFromGit(repo, to, filePath);
      const oldModel = oldXml ? await buildModelWithHeader(oldXml) : buildEmptyModel();
      const newModel = newXml ? await buildModelWithHeader(newXml) : buildEmptyModel();
      await writeFlowArtifact(diffModel(oldModel, newModel), outDir, writeJson, output, {
        kind: "git",
        from,
        to,
        path: filePath,
      });
    } catch (error) {
      hadFailure = true;
      console.error(`${filePath}: ${(error as Error).message}`);
    }
  }

  if (hadFailure) {
    process.exitCode = 1;
  }
}

async function parseXml(xml: string) {
  const parser = new FlowParser(xml);
  return parser.generateFlowDefinition();
}

async function buildModelWithHeader(xml: string): Promise<GraphModel> {
  const model = buildModel(await parseXml(xml));
  model.header = await extractFlowHeader(xml);
  return model;
}

function buildEmptyModel() {
  return {
    flowName: "(unknown)",
    label: "(unknown)",
    nodes: [],
    edges: [],
  } satisfies GraphModel;
}

async function writeFlowArtifact(
  diff: FlowDiff,
  outDir: string | undefined,
  writeJson: boolean,
  output?: RunOutput,
  source?: CompactSource,
): Promise<void> {
  if (output) {
    output.diffs.push(diff);
    if (source) output.sources.set(diff, source);
  }
  if (outDir) {
    const layout = await layoutDiff(diff);
    const html = renderHtml(layout);
    const sourcePath = diff.mode !== "snapshot" && source?.kind === "git" ? source.path : undefined;
    const fileStem = safeFileName(diff.flowName || sourcePath || "flow");
    writeFileSync(join(outDir, `${fileStem}.html`), html, "utf8");
    if (writeJson) {
      writeFileSync(join(outDir, `${fileStem}.diff.json`), JSON.stringify(diff, null, 2), "utf8");
    }
  }
  const report = output ? console.error : console.log;
  report(formatArtifactSummary(diff));
}

function formatArtifactSummary(diff: ReturnType<typeof diffModel>): string {
  if (diff.mode === "snapshot") {
    return `${diff.flowName}: ${diff.nodes.length} ${diff.nodes.length === 1 ? "element" : "elements"}, ${diff.edges.length} ${diff.edges.length === 1 ? "connector" : "connectors"}`;
  }
  return `${diff.flowName}: nodes ${diff.summary.addedNodes} added, ${diff.summary.removedNodes} deleted, ${diff.summary.modifiedNodes} modified; edges ${diff.summary.addedEdges} added, ${diff.summary.removedEdges} deleted${formatFlowAttributeSummary(diff.flowChanges)}`;
}

function readToolVersion(): string {
  try {
    const packageData = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
      version?: unknown;
    };
    return typeof packageData.version === "string" ? packageData.version : "unknown";
  } catch {
    return "unknown";
  }
}

function formatFlowAttributeSummary(flowChanges: ReturnType<typeof diffModel>["flowChanges"]): string {
  if (!flowChanges || flowChanges.length === 0) {
    return "";
  }
  return `; flow attributes: ${flowChanges.length} changed (${flowChanges.map((change) => change.path).join(", ")})`;
}

if (isMainModule(import.meta.url)) {
  void main();
}
