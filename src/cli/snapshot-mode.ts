import { resolve } from "node:path";
import { buildSnapshotDiff, type SnapshotMeta } from "../diff/diff-model.ts";
import { discoverGitMetadataFilesAtRef } from "../io/discover-git-metadata.ts";
import { readMetadataFromFile, readMetadataFromGit } from "../io/read-metadata.ts";
import {
  listFlowVersions,
  retrieveSingleFlowVersion,
  type FlowVersion,
  type SfRunner,
} from "../io/read-flow-from-org.ts";
import { buildModel } from "../model/build-model.ts";
import { extractFlowHeader } from "../model/flow-header.ts";
import { FlowParser } from "../parser/flow_parser.ts";
import type { CompactSource } from "../render/compact.ts";
import { parseOutlineFlow, withOutlineConnectors } from "../render/outline.ts";
import { artifactStem } from "../util/file-name.ts";
import { packageVersion } from "../util/version.ts";
import { writeArtifact, type Artifact, type RunContext } from "./artifacts.ts";
import { runGitArtifacts } from "./git-mode.ts";
import type { RunMode } from "./options.ts";

type SnapshotInput = Extract<RunMode, { kind: `snapshot-${string}` }>;

export interface SnapshotModeDependencies {
  listFlowVersions: typeof listFlowVersions;
  retrieveSingleFlowVersion: typeof retrieveSingleFlowVersion;
  runSnapshotFileMode: typeof runSnapshotFileMode;
}

export function snapshotDependencies(runner?: SfRunner): SnapshotModeDependencies {
  return {
    listFlowVersions: (org, flow) => listFlowVersions(org, flow, runner),
    retrieveSingleFlowVersion: (org, flow, version) => retrieveSingleFlowVersion(org, flow, version, {}, runner),
    runSnapshotFileMode,
  };
}

export async function runAsBuiltMode(
  input: SnapshotInput,
  context: RunContext,
  dependencies = snapshotDependencies(),
): Promise<Artifact[]> {
  if (input.kind === "snapshot-file") {
    return [
      await dependencies.runSnapshotFileMode(
        input.file,
        {
          stem: artifactStem(input.file),
          provenance: `File ${resolve(input.file)}`,
          source: { kind: "file", new: input.file },
        },
        context,
      ),
    ];
  }

  if (input.kind === "snapshot-git") {
    const { repo, at, path } = input;
    const files = discoverGitMetadataFilesAtRef(repo, at, path);
    if (!files.length) throw new Error(`No Flow metadata files matched ${path} at git ref ${at}.`);
    return await runGitArtifacts(files, context, async (file, stem) => {
      const xml = readMetadataFromGit(repo, at, file);
      if (xml === null) throw new Error(`Metadata is missing at git ref ${at}.`);
      return await writeSnapshot(
        xml,
        {
          stem,
          provenance: `Git ${at}: ${file}`,
          source: { kind: "git", to: at, path: file },
        },
        context,
      );
    });
  }

  const { org, flow, version } = input;
  const versions = dependencies.listFlowVersions(org, flow);
  if (!versions.length) throw new Error(`Flow ${flow} was not found in Salesforce org ${org}.`);
  const selected =
    version === undefined
      ? selectLatestSnapshotVersion(versions)
      : versions.find((candidate) => candidate.versionNumber === version);
  if (!selected) throw new Error(`Flow ${flow} version ${version} was not found in Salesforce org ${org}.`);

  console.error(
    `As-built mode: retrieving Flow ${selected.developerName} version ${selected.versionNumber} from Salesforce...`,
  );
  const retrieved = dependencies.retrieveSingleFlowVersion(org, selected.developerName, selected.versionNumber);
  try {
    const file = retrieved.versions[0]?.path;
    if (!file) throw new Error("The \`sf\` retrieve response did not include the requested Flow version.");
    return [
      await dependencies.runSnapshotFileMode(
        file,
        {
          stem: artifactStem(selected.developerName),
          provenance: `Salesforce org ${org}`,
          versionNumber: selected.versionNumber,
          source: { kind: "org", org, toVersion: selected.versionNumber },
        },
        context,
      ),
    ];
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

interface SnapshotSource {
  stem: string;
  provenance: string;
  versionNumber?: number;
  source: CompactSource;
}

async function runSnapshotFileMode(file: string, source: SnapshotSource, context: RunContext): Promise<Artifact> {
  return await writeSnapshot(readMetadataFromFile(file), source, context);
}

async function writeSnapshot(xml: string, input: SnapshotSource, context: RunContext): Promise<Artifact> {
  const outline = context.format === "md";
  const parsed = await (outline ? parseOutlineFlow(xml) : new FlowParser(xml).generateFlowDefinition());
  const model = buildModel(parsed);
  // Unlike buildFullModel, this leaves out resources: a snapshot diff has nowhere to show them, so
  // extracting them would only add a way for an as-built render to fail.
  model.header = await extractFlowHeader(xml);
  const meta: SnapshotMeta = {
    flowName: model.flowName,
    label: model.label,
    status: model.header?.status,
    processType: model.header?.processType ?? model.processType,
    apiVersion: model.header?.apiVersion,
    runInMode: model.header?.runInMode,
    versionNumber: input.versionNumber,
    source: input.provenance,
    generatedAt: new Date().toISOString(),
    toolVersion: packageVersion(),
  };
  const artifact = {
    diff: buildSnapshotDiff(model, meta),
    stem: input.stem,
    source: input.source,
    snapshot: outline ? withOutlineConnectors(model, parsed) : undefined,
  };
  await writeArtifact(artifact, context);
  return artifact;
}
