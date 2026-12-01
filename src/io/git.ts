import { execFileSync } from "node:child_process";

export type GitRunner = (repo: string, args: readonly string[]) => string;

export const GIT_MAX_BUFFER = 64 * 1024 * 1024;

export const runGit: GitRunner = (repo, args) => {
  try {
    return execFileSync("git", ["-C", repo, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: GIT_MAX_BUFFER,
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOBUFS") {
      throw new Error(`Git ${args[0]} exceeded the 64 MiB output limit.`, { cause: error });
    }
    throw error;
  }
};

export function isMissingGitPathError(error: unknown): boolean {
  const details = error as { stderr?: unknown; message?: unknown };
  const message = String(details.stderr ?? details.message ?? error ?? "");
  return (
    message.includes("does not exist in") ||
    message.includes("exists on disk, but not in") ||
    message.includes("pathspec") ||
    message.includes("fatal: path")
  );
}
