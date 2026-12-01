export interface ParsedCliOptions {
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
  "changed-only"?: boolean;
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

export type RunMode =
  | { kind: "file"; old: string; new: string }
  | { kind: "git"; repo: string; from: string; to: string; path: string; changedOnly: boolean }
  | {
      kind: "org";
      org: string;
      flow?: string;
      fromVersion?: number;
      toVersion?: number;
      interactive: boolean;
      keep: boolean;
    }
  | { kind: "snapshot-file"; file: string }
  | { kind: "snapshot-git"; repo: string; at: string; path: string }
  | { kind: "snapshot-org"; org: string; flow: string; version?: number };

export function parseMode(options: ParsedCliOptions): RunMode {
  if (options["as-built"]) {
    validateAsBuiltOptions(options);
    if (options.file) return { kind: "snapshot-file", file: options.file };
    if (options.repo && options.at && options.path) {
      return { kind: "snapshot-git", repo: options.repo, at: options.at, path: options.path };
    }
    return {
      kind: "snapshot-org",
      org: options.org!,
      flow: options.flow!,
      version: parseVersionOption(options["flow-version"], "--flow-version"),
    };
  }

  const flagGroups = [
    ["old", "new"],
    ["from", "to", "repo", "path", "changed-only"],
    ["org", "flow", "from-version", "to-version", "interactive", "keep"],
  ] as const;
  const snapshotFlag = (["file", "at", "flow-version"] as const).find((key) => options[key] !== undefined);
  if (snapshotFlag) throw new Error(`--${snapshotFlag} requires --as-built.`);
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
  if (!flags) throw new Error("Specify either file, git, or org mode options");
  if (flags.some((flag) => flag === "old" || flag === "new")) {
    if (!options.old || !options.new) throw new Error("File mode requires both --old and --new");
    return { kind: "file", old: options.old, new: options.new };
  }
  if (flags.some((flag) => flagGroups[1].some((gitFlag) => gitFlag === flag))) {
    const { repo, from, to, path } = options;
    if (!repo || !from || !to || !path) throw new Error("Git mode requires --from, --to, --repo, and --path");
    return { kind: "git", repo, from, to, path, changedOnly: Boolean(options["changed-only"]) };
  }
  if (!options.org) throw new Error("Org mode requires --org");
  if (
    options.format &&
    (!options.flow || options["from-version"] === undefined || options["to-version"] === undefined)
  ) {
    throw new Error("Org mode with --format requires --flow, --from-version, and --to-version.");
  }
  const fromVersion = parseVersionOption(options["from-version"], "--from-version");
  const toVersion = parseVersionOption(options["to-version"], "--to-version");
  if (fromVersion !== undefined && fromVersion === toVersion) {
    throw new Error("--from-version and --to-version must be different flow versions.");
  }
  return {
    kind: "org",
    org: options.org,
    flow: options.flow,
    fromVersion,
    toVersion,
    interactive: Boolean(options.interactive),
    keep: Boolean(options.keep),
  };
}
