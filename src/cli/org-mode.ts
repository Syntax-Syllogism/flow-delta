import { ERROR_MESSAGES } from "../parser/flow_parser.ts";
import { listFlowVersions, retrieveFlowVersions, type SfRunner } from "../io/read-flow-from-org.ts";
import { pickFlowAndVersions } from "../cli-prompt.ts";
import { runFileMode } from "./file-mode.ts";
import { progress, type Artifact, type RunContext } from "./artifacts.ts";
import type { RunMode } from "./options.ts";

export interface OrgModeDependencies {
  listFlowVersions: typeof listFlowVersions;
  retrieveFlowVersions: typeof retrieveFlowVersions;
  pickFlowAndVersions: typeof pickFlowAndVersions;
  runFileMode: typeof runFileMode;
}

export function orgDependencies(runner?: SfRunner): OrgModeDependencies {
  return {
    listFlowVersions: (org, flow) => listFlowVersions(org, flow, runner),
    retrieveFlowVersions: (org, flow, versions, options) => retrieveFlowVersions(org, flow, versions, options, runner),
    pickFlowAndVersions,
    runFileMode,
  };
}

export async function runOrgMode(
  options: Extract<RunMode, { kind: "org" }>,
  context: RunContext,
  dependencies = orgDependencies(),
): Promise<Artifact[]> {
  console.error(
    `Org mode: querying Flow versions from Salesforce org ${options.org}${options.flow ? ` for ${options.flow}` : ""}...`,
  );
  const versions = dependencies.listFlowVersions(options.org, options.flow);
  console.error(`Org mode: received ${versions.length} Flow version record${versions.length === 1 ? "" : "s"}.`);
  if (versions.length === 0) {
    if (options.flow) {
      throw new Error(`Flow ${options.flow} was not found in Salesforce org ${options.org}.`);
    }
    throw new Error("No Flow versions were found in the Salesforce org.");
  }

  const { fromVersion, toVersion } = options;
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
    options.org,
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
      return await dependencies.runFileMode(
        {
          old: oldPath,
          new: newPath,
          apiName: selection.developerName,
          source: { kind: "org", org: options.org, fromVersion: selection.fromVersion, toVersion: selection.toVersion },
        },
        context,
      );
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
      progress(context, `Retrieved Flow versions kept in ${retrieved.workDir}`);
    } else {
      retrieved.cleanup();
    }
  }
}
