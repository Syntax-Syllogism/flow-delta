import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { Parser } from "xml2js";

export interface FlowVersion {
  developerName: string;
  versionNumber: number;
  status: string;
  label: string;
  lastModifiedBy: string;
  lastModifiedDate: string;
}

export interface RetrievedFlowVersion {
  versionNumber: number;
  path: string;
}

export interface RetrievedFlowVersions {
  workDir: string;
  versions: RetrievedFlowVersion[];
  cleanup: () => void;
}

export type SfRunner = (args: string[], cwd?: string) => string;
export type SfdRunner = (args: string[], cwd?: string) => string;
export type OrgCli = "auto" | "sf" | "sfd";

export interface OrgIoDeps {
  sf?: SfRunner;
  sfd?: SfdRunner;
  cli?: OrgCli;
  debug?: (message: string) => void;
}

const VERSION_FIELDS =
  "Definition.DeveloperName, VersionNumber, Status, MasterLabel, LastModifiedDate, LastModifiedBy.Name";
const VERSION_ORDER = "ORDER BY Definition.DeveloperName, VersionNumber";
const DEVELOPER_NAME = /^[A-Za-z][A-Za-z0-9_]*$/;
const SF_TIMEOUT_MS = 120_000;
let warnedAboutCliPreference = false;

export function orgCliPreference(env = process.env): OrgCli {
  const preference = env.FLOW_DELTA_SF_CLI;
  if (preference === undefined || preference === "auto") return "auto";
  if (preference === "sf" || preference === "sfd") return preference;
  if (env !== process.env || !warnedAboutCliPreference) {
    console.error("FLOW_DELTA_SF_CLI must be auto, sf or sfd; using auto.");
    if (env === process.env) warnedAboutCliPreference = true;
  }
  return "auto";
}

export function versionQuery(developerName?: string): string {
  const where =
    developerName && DEVELOPER_NAME.test(developerName) ? ` WHERE Definition.DeveloperName = '${developerName}'` : "";
  return `SELECT ${VERSION_FIELDS} FROM Flow${where} ${VERSION_ORDER}`;
}

export class SfCliError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SfCliError";
  }
}

class SfdUnavailable extends Error {}

const SFD_UNEXPECTED_RESPONSE = "sfd returned an unexpected response";

function isAuthenticationFailure(detail: string): boolean {
  return (
    detail.includes("not authenticated") ||
    detail.includes("authentication") ||
    detail.includes("authorization") ||
    detail.includes("no auth") ||
    detail.includes("login") ||
    detail.includes("unauthorized")
  );
}

const SALESFORCE_MAX_BUFFER = 64 * 1024 * 1024;

class SalesforceOutputLimit extends SfCliError {
  constructor(cli: string) {
    super(`The \`${cli}\` CLI exceeded the 64 MiB output limit.`);
  }
}

export function salesforceProcessArgs(args: string[], platform = process.platform): string[] {
  if (platform !== "win32") return args;
  if (args.some((arg) => /[%!"&|<>^()\r\n\0]/.test(arg))) {
    throw new SfCliError("Salesforce CLI arguments contain characters unsupported by the Windows command shell.");
  }
  return args.map((arg) => (/\s/.test(arg) || !arg ? `"${arg.replace(/(\\+)$/g, "$1$1")}"` : arg));
}

function validateOrg(org: string): void {
  if (org !== org.trim() || !/^[\p{L}\p{N}_][\p{L}\p{N}._@+ -]*$/u.test(org)) {
    throw new SfCliError("Supply a Salesforce org alias or username using letters, numbers, spaces, and ._@+-.");
  }
}

function defaultSfRunner(args: string[], cwd?: string): string {
  const windows = process.platform === "win32";
  const processArgs = salesforceProcessArgs(args);
  try {
    return execFileSync(windows ? "sf.cmd" : "sf", processArgs, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      shell: windows,
      timeout: SF_TIMEOUT_MS,
      maxBuffer: SALESFORCE_MAX_BUFFER,
    });
  } catch (error) {
    const processError = error as {
      code?: string | number;
      stderr?: Buffer | string;
      killed?: boolean;
      signal?: string;
    };
    if (processError.code === "ENOBUFS") throw new SalesforceOutputLimit("sf");
    const detail = String(processError.stderr ?? "").toLowerCase();
    if (processError.code === "ENOENT" || detail.includes("not recognized") || detail.includes("command not found")) {
      throw new SfCliError("Salesforce CLI (`sf`) was not found on PATH. Install Salesforce CLI and try again.");
    }

    if (processError.code === "ETIMEDOUT" || processError.killed || processError.signal === "SIGTERM") {
      throw new SfCliError(
        "The `sf` CLI timed out after two minutes. Check Salesforce authentication and network connectivity, then try again.",
      );
    }

    if (isAuthenticationFailure(detail)) {
      throw new SfCliError("Salesforce org is not authenticated in `sf`. Run `sf org login web` and try again.");
    }
    throw new SfCliError(
      "The `sf` CLI could not complete the Salesforce request. Check the org alias and Salesforce CLI output.",
    );
  }
}

function defaultSfdRunner(args: string[], cwd?: string): string {
  const windows = process.platform === "win32";
  return execFileSync(windows ? "sfd.cmd" : "sfd", salesforceProcessArgs(args), {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    shell: windows,
    timeout: SF_TIMEOUT_MS,
    maxBuffer: SALESFORCE_MAX_BUFFER,
  });
}

function runSfdJson(args: string[], cwd: string | undefined, runner: SfdRunner): unknown {
  let stdout: string;
  try {
    stdout = runner(args, cwd);
  } catch (error) {
    if (error instanceof SfdUnavailable || error instanceof SfCliError) throw error;
    const processError = error as { code?: string; stderr?: Buffer | string; killed?: boolean; signal?: string } | null;
    if (processError?.code === "ENOBUFS") throw new SalesforceOutputLimit("sfd");
    const detail = String(processError?.stderr ?? "").toLowerCase();
    if (processError?.code === "ENOENT" || detail.includes("not recognized") || detail.includes("command not found")) {
      throw new SfdUnavailable("sfd was not found on PATH. Install sfd or unset FLOW_DELTA_SF_CLI.");
    }
    if (processError?.code === "ETIMEDOUT" || processError?.killed || processError?.signal === "SIGTERM") {
      throw new SfdUnavailable(
        "sfd timed out after two minutes. Check Salesforce authentication and network connectivity.",
      );
    }
    throw new SfdUnavailable("sfd could not complete the Salesforce request");
  }

  let response: { status?: unknown; name?: unknown; result?: unknown } | null;
  try {
    response = JSON.parse(stdout);
  } catch {
    throw new SfdUnavailable(`${SFD_UNEXPECTED_RESPONSE} (invalid JSON)`);
  }
  if (typeof response?.status !== "number") throw new SfdUnavailable(SFD_UNEXPECTED_RESPONSE);
  if (response.status !== 0) {
    const name =
      typeof response.name === "string" && /^[A-Z][A-Za-z0-9]{0,60}Error$/.test(response.name)
        ? `: ${response.name}`
        : "";
    throw new SfdUnavailable(`sfd reported a failed request${name}`);
  }
  return response.result;
}

function withOrgCli<T>(
  runner: SfRunner,
  deps: OrgIoDeps,
  sf: (runner: SfRunner) => T,
  sfd: (runner: SfdRunner, forced: boolean) => T,
): T {
  if (runner !== defaultSfRunner) return sf(runner);
  const sfRunner = deps.sf ?? runner;
  const cli = deps.cli ?? orgCliPreference();
  if (cli === "sf") return sf(sfRunner);

  try {
    return sfd(deps.sfd ?? defaultSfdRunner, cli === "sfd");
  } catch (error) {
    if (error instanceof SfCliError) throw error;
    const reason = error instanceof SfdUnavailable ? error.message : SFD_UNEXPECTED_RESPONSE;
    if (cli === "sfd") throw new SfCliError(reason);
    const debug = deps.debug ?? (process.env.FLOW_DELTA_DEBUG === "1" ? console.error : undefined);
    debug?.(`sfd failed (${reason}); falling back to sf`);
  }
  return sf(sfRunner);
}

export function runSfJson(args: string[], cwd?: string, runner: SfRunner = defaultSfRunner): unknown {
  let stdout: string;
  try {
    stdout = runner(args, cwd);
  } catch (error) {
    if (error instanceof SfCliError) {
      throw error;
    }
    const processError = error as {
      code?: string | number;
      stderr?: Buffer | string;
      killed?: boolean;
      signal?: string;
    };
    if (processError.code === "ENOBUFS") throw new SalesforceOutputLimit("sf");
    if (processError.code === "ENOENT") {
      throw new SfCliError("Salesforce CLI (`sf`) was not found on PATH. Install Salesforce CLI and try again.");
    }
    if (processError.code === "ETIMEDOUT" || processError.killed || processError.signal === "SIGTERM") {
      throw new SfCliError(
        "The `sf` CLI timed out after two minutes. Check Salesforce authentication and network connectivity, then try again.",
      );
    }
    if (isAuthenticationFailure(String(processError.stderr ?? "").toLowerCase())) {
      throw new SfCliError("Salesforce org is not authenticated in `sf`. Run `sf org login web` and try again.");
    }
    throw new SfCliError(
      "The `sf` CLI could not complete the Salesforce request. Check the org alias and Salesforce CLI output.",
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw new SfCliError(
      "The `sf` CLI returned an invalid JSON response. Verify that the installed Salesforce CLI is working.",
    );
  }

  const response = parsed as { status?: number; result?: unknown };
  if (response.status !== undefined && response.status !== 0) {
    if (isAuthenticationFailure(JSON.stringify(parsed).toLowerCase())) {
      throw new SfCliError("Salesforce org is not authenticated in `sf`. Run `sf org login web` and try again.");
    }
    throw new SfCliError(
      "The `sf` CLI reported a failed Salesforce request. Check that the org is authenticated and the requested metadata exists.",
    );
  }
  return response.result ?? parsed;
}

export function listFlowVersions(
  org: string,
  developerName?: string,
  runner: SfRunner = defaultSfRunner,
  deps: OrgIoDeps = {},
): FlowVersion[] {
  validateOrg(org);
  const query = versionQuery(developerName);
  return withOrgCli(
    runner,
    deps,
    (sfRunner) => {
      const result = runSfJson(
        ["data", "query", "--use-tooling-api", "--target-org", org, "--query", query, "--json"],
        undefined,
        sfRunner,
      ) as { records?: unknown[] };
      return mapFlowVersions(result.records ?? [], developerName);
    },
    (sfdRunner) => {
      const result = runSfdJson(
        ["query", query, "--tooling", "--no-limit", "--sf-json", "-o", org],
        undefined,
        sfdRunner,
      ) as { records?: unknown[]; done?: boolean; totalSize?: number } | null;
      if (!Array.isArray(result?.records) || result.done === false || (result.totalSize ?? 0) > result.records.length) {
        throw new SfdUnavailable(`${SFD_UNEXPECTED_RESPONSE} (missing or incomplete Flow versions)`);
      }
      return mapFlowVersions(result.records, developerName);
    },
  );
}

function mapFlowVersions(records: unknown[], developerName?: string): FlowVersion[] {
  const versions = records.flatMap((record) => {
    const value = record as {
      Definition?: { DeveloperName?: unknown };
      VersionNumber?: unknown;
      Status?: unknown;
      MasterLabel?: unknown;
      LastModifiedDate?: unknown;
      LastModifiedBy?: { Name?: unknown };
    };
    const name = value.Definition?.DeveloperName;
    const versionNumber = Number(value.VersionNumber);
    if (typeof name !== "string" || !Number.isInteger(versionNumber)) {
      return [];
    }
    return [
      {
        developerName: name,
        versionNumber,
        status: String(value.Status ?? "Unknown"),
        label: String(value.MasterLabel ?? ""),
        lastModifiedBy: String(value.LastModifiedBy?.Name ?? "Unknown"),
        lastModifiedDate: String(value.LastModifiedDate ?? "Unknown"),
      },
    ];
  });

  return versions
    .filter((version) => !developerName || version.developerName === developerName)
    .sort(
      (left, right) =>
        left.developerName.localeCompare(right.developerName) || left.versionNumber - right.versionNumber,
    );
}

function metadataName(developerName: string, versionNumber: number): string {
  return `${developerName}-${versionNumber}`;
}

function createScaffold(workDir: string): void {
  mkdirSync(join(workDir, "force-app"), { recursive: true });
  writeFileSync(
    join(workDir, "sfdx-project.json"),
    JSON.stringify(
      {
        packageDirectories: [{ path: "force-app", default: true }],
        namespace: "",
        sourceApiVersion: "60.0",
      },
      null,
      2,
    ),
    "utf8",
  );
}

function responseFiles(result: unknown): Array<{ fullName?: string; filePath: string }> {
  const files = (result as { files?: unknown[] }).files;
  if (!Array.isArray(files)) {
    throw new SfCliError("The `sf` retrieve response did not include any files.");
  }
  return files.flatMap((file) => {
    const value = file as { fullName?: unknown; filePath?: unknown };
    return typeof value.filePath === "string"
      ? [
          {
            fullName: typeof value.fullName === "string" ? value.fullName : undefined,
            filePath: value.filePath,
          },
        ]
      : [];
  });
}

function resolveRetrievedPaths(
  files: Array<{ fullName?: string; filePath: string }>,
  developerName: string,
  versions: number[],
  workDir: string,
): RetrievedFlowVersion[] {
  const highestVersion = Math.max(...versions);
  const used = new Set<string>();
  const resolved = versions.map((versionNumber) => {
    const expectedName = metadataName(developerName, versionNumber);
    let file = files.find((candidate) => candidate.fullName === expectedName && !used.has(candidate.filePath));
    if (!file) {
      file = files.find(
        (candidate) =>
          basename(candidate.filePath) === `${expectedName}.flow-meta.xml` && !used.has(candidate.filePath),
      );
    }
    if (!file && versionNumber === highestVersion) {
      file = files.find(
        (candidate) =>
          basename(candidate.filePath) === `${developerName}.flow-meta.xml` && !used.has(candidate.filePath),
      );
    }
    if (!file) {
      throw new SfCliError(
        `The \`sf\` retrieve response did not include Flow ${developerName} version ${versionNumber}.`,
      );
    }
    used.add(file.filePath);
    return { versionNumber, path: resolve(workDir, file.filePath) };
  });
  return resolved;
}

function retrieveWithSfd(
  org: string,
  developerName: string,
  versions: number[],
  workDir: string,
  runner: SfdRunner,
): RetrievedFlowVersion[] {
  if (!DEVELOPER_NAME.test(developerName)) throw new SfdUnavailable("sfd requires a valid Flow developer name");
  const highestVersion = Math.max(...versions);

  return versions.map((versionNumber) => {
    const expectedName = metadataName(developerName, versionNumber);
    const versionDir = join(workDir, `v${versionNumber}`);
    createScaffold(versionDir);
    const result = runSfdJson(["retrieve", "-m", `Flow:${expectedName}`, "--json", "-o", org], versionDir, runner) as {
      files?: Array<{ fullName?: string; path?: string; filePath?: string } | null>;
    } | null;
    const files = Array.isArray(result?.files)
      ? result.files.flatMap((file) => {
          const filePath = file?.path ?? file?.filePath;
          if (typeof filePath !== "string" || !filePath.endsWith(".flow-meta.xml")) return [];
          const fullName = file?.fullName === developerName ? expectedName : file?.fullName;
          return [{ fullName, filePath }];
        })
      : [];
    const [file] = files;
    if (
      files.length !== 1 ||
      (file.fullName !== expectedName &&
        (file.fullName !== undefined ||
          ![`${developerName}.flow-meta.xml`, `${expectedName}.flow-meta.xml`].includes(basename(file.filePath))))
    ) {
      throw new SfdUnavailable(`${SFD_UNEXPECTED_RESPONSE} (retrieved Flow file missing or ambiguous)`);
    }

    const xml = readRetrievedFlow(versionDir, file.filePath);
    // Match the suffix-stripped highest version expected by the sf retrieval tests.
    const filename = versionNumber === highestVersion ? developerName : expectedName;
    const path = resolve(workDir, "force-app", "main", "default", "flows", `${filename}.flow-meta.xml`);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, xml);
    rmSync(versionDir, { recursive: true, force: true });
    return { versionNumber, path };
  });
}

function readRetrievedFlow(versionDir: string, filePath: string): Buffer {
  let source: string;
  try {
    source = realpathSync(resolve(versionDir, filePath));
  } catch {
    throw new SfdUnavailable(`${SFD_UNEXPECTED_RESPONSE} (retrieved Flow file missing)`);
  }
  const sourceRelative = relative(realpathSync(versionDir), source);
  if (
    !sourceRelative ||
    sourceRelative === ".." ||
    sourceRelative.startsWith(`..${sep}`) ||
    isAbsolute(sourceRelative)
  ) {
    throw new SfdUnavailable(`${SFD_UNEXPECTED_RESPONSE} (retrieved Flow file outside the temporary project)`);
  }
  if (!statSync(source).isFile()) throw new SfdUnavailable(`${SFD_UNEXPECTED_RESPONSE} (retrieved Flow file missing)`);

  const xml = readFileSync(source);
  let root: unknown;
  let parseFailed = false;
  const parser = new Parser({ async: false });
  parser.on("end", (parsed: unknown) => {
    if (root !== undefined) parseFailed = true;
    root = parsed;
  });
  parser.on("error", () => {
    parseFailed = true;
  });
  parser.parseString(xml.toString("utf8"));
  if (parseFailed || !root || typeof root !== "object" || !Object.hasOwn(root, "Flow")) {
    throw new SfdUnavailable(`${SFD_UNEXPECTED_RESPONSE} (invalid Flow XML)`);
  }
  return xml;
}

export function retrieveFlowVersions(
  org: string,
  developerName: string,
  versions: number[],
  options: { keep?: boolean } = {},
  runner: SfRunner = defaultSfRunner,
  deps: OrgIoDeps = {},
): RetrievedFlowVersions {
  validateOrg(org);
  if (
    versions.length < 1 ||
    versions.length > 2 ||
    new Set(versions).size !== versions.length ||
    versions.some((version) => !Number.isInteger(version))
  ) {
    throw new Error("Org mode requires one or two different integer flow versions.");
  }

  return withOrgCli(
    runner,
    deps,
    (sfRunner) =>
      retrieveInScaffold((workDir) => {
        const metadataArgs = versions.flatMap((version) => ["-m", `Flow:${metadataName(developerName, version)}`]);
        const result = runSfJson(
          ["project", "retrieve", "start", "--target-org", org, ...metadataArgs, "--json"],
          workDir,
          sfRunner,
        );
        return resolveRetrievedPaths(responseFiles(result), developerName, versions, workDir);
      }, options.keep),
    (sfdRunner, forced) =>
      retrieveInScaffold(
        (workDir) => retrieveWithSfd(org, developerName, versions, workDir, sfdRunner),
        forced && options.keep,
      ),
  );
}

function retrieveInScaffold(
  retrieve: (workDir: string) => RetrievedFlowVersion[],
  keepOnError = false,
): RetrievedFlowVersions {
  const workDir = mkdtempSync(join(tmpdir(), "flow-delta-org-"));
  const cleanup = () => rmSync(workDir, { recursive: true, force: true });
  try {
    createScaffold(workDir);
    return { workDir, versions: retrieve(workDir), cleanup };
  } catch (error) {
    if (!keepOnError) {
      cleanup();
    }
    throw error;
  }
}

export function retrieveSingleFlowVersion(
  org: string,
  developerName: string,
  version: number,
  options: { keep?: boolean } = {},
  runner: SfRunner = defaultSfRunner,
  deps: OrgIoDeps = {},
): RetrievedFlowVersions {
  return retrieveFlowVersions(org, developerName, [version], options, runner, deps);
}
