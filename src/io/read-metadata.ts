import { existsSync, readFileSync } from "node:fs";
import { runGit, type GitRunner } from "./git.ts";

export function readMetadataFromFile(path: string): string {
  if (!path.endsWith(".xml")) {
    throw new Error(`Expected an XML file, got ${path}`);
  }
  if (!existsSync(path)) {
    throw new Error(`File not found: ${path}`);
  }
  return readFileSync(path, "utf8");
}

/** Returns null when `filePath` is not in the tree at `ref`. A bad ref or any other git failure throws. */
export function readMetadataFromGit(
  repo: string,
  ref: string,
  filePath: string,
  runner: GitRunner = runGit,
): string | null {
  // Ask the tree whether the path exists. Git's error text for a missing path varies by locale and version.
  // `--literal-pathspecs` keeps a filename such as `:x.xml` from being read as pathspec magic.
  const listed = runner(repo, [
    "--literal-pathspecs",
    "ls-tree",
    "--full-tree",
    "--name-only",
    "-z",
    ref,
    "--",
    filePath,
  ]);
  return listed === "" ? null : runner(repo, ["show", `${ref}:${filePath}`]);
}
