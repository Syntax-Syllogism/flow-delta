import { runGit, type GitRunner } from "./git.ts";

export interface DiscoverGitMetadataFilesOptions {
  repo: string;
  fromRef: string;
  toRef: string;
  pattern: string;
  changedOnly: boolean;
}

export function discoverGitMetadataFiles(
  options: DiscoverGitMetadataFilesOptions,
  runner: GitRunner = runGit,
): string[] {
  const matcher = createPathMatcher(options.pattern);
  const files = options.changedOnly ? listChangedGitFiles(options, runner).filter(matcher) : [];
  if (files.length > 0) return [...new Set(files)].sort();

  const treeFiles = [
    ...listGitTree(options.repo, options.fromRef, runner),
    ...listGitTree(options.repo, options.toRef, runner),
  ];
  if (!treeFiles.some(matcher)) {
    console.warn(`No metadata files matched ${options.pattern} at git refs ${options.fromRef} or ${options.toRef}.`);
  }
  return options.changedOnly ? [] : [...new Set(treeFiles.filter(matcher))].sort();
}

export function discoverGitMetadataFilesAtRef(
  repo: string,
  ref: string,
  pattern: string,
  runner: GitRunner = runGit,
): string[] {
  return [...new Set(listGitTree(repo, ref, runner).filter(createPathMatcher(pattern)))].sort();
}

function listGitTree(repo: string, ref: string, runner: GitRunner): string[] {
  return splitPaths(runner(repo, ["ls-tree", "-r", "--full-tree", "--name-only", "-z", ref]));
}

function listChangedGitFiles(options: DiscoverGitMetadataFilesOptions, runner: GitRunner): string[] {
  return splitPaths(
    runner(options.repo, [
      "diff",
      "--no-relative",
      "--no-renames",
      "--name-only",
      "-z",
      options.fromRef,
      options.toRef,
      "--",
    ]),
  );
}

function splitPaths(output: string): string[] {
  return output.split("\0").filter(Boolean);
}

function normalizePath(path: string): string {
  return path.replaceAll("\\", "/");
}

function createPathMatcher(pattern: string): (path: string) => boolean {
  const normalized = normalizePath(pattern);
  if (!hasGlob(normalized)) {
    return (path) => path === normalized;
  }
  const regex = globToRegExp(normalized);
  return (path) => regex.test(path);
}

function hasGlob(value: string): boolean {
  // The supported glob subset is *, **, and ?; brackets remain literal characters.
  return /[*?]/.test(value);
}

function globToRegExp(pattern: string): RegExp {
  let source = "^";
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index];
    if (char === "*") {
      if (pattern[index + 1] === "*") {
        if (pattern[index + 2] === "/") {
          source += "(?:.*/)?";
          index += 2;
        } else {
          source += ".*";
          index += 1;
        }
      } else {
        source += "[^/]*";
      }
      continue;
    }
    if (char === "?") {
      source += "[^/]";
      continue;
    }
    if ("\\^$+?.()|{}[]".includes(char)) {
      source += `\\${char}`;
      continue;
    }
    source += char;
  }
  return new RegExp(`${source}$`);
}
