import { execFileSync } from "node:child_process";

export type GitRunner = (repo: string, args: readonly string[]) => string;

export const GIT_MAX_BUFFER = 64 * 1024 * 1024;

export const runGit: GitRunner = (repo, args) => {
  try {
    return execFileSync("git", ["-C", repo, ...args], {
      encoding: "utf8",
      // Keep git's messages in one language for anyone reading or matching them.
      env: { ...process.env, LC_ALL: "C" },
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
