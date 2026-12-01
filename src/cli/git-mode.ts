import { diffModel } from "../diff/diff-model.ts";
import { discoverGitMetadataFiles } from "../io/discover-git-metadata.ts";
import { readMetadataFromGit } from "../io/read-metadata.ts";
import { emptyModel } from "../model/build-model.ts";
import { gitArtifactEntries } from "../util/file-name.ts";
import { buildModelWithHeader, writeArtifact, type Artifact, type RunContext } from "./artifacts.ts";
import type { RunMode } from "./options.ts";

export async function runGitMode(input: Extract<RunMode, { kind: "git" }>, context: RunContext): Promise<Artifact[]> {
  const { repo, from, to, path, changedOnly } = input;
  const files = discoverGitMetadataFiles({ repo, fromRef: from, toRef: to, pattern: path, changedOnly });
  return await runGitArtifacts(files, context, async (file, stem) => {
    const oldXml = readMetadataFromGit(repo, from, file);
    const newXml = readMetadataFromGit(repo, to, file);
    const oldModel = oldXml === null ? emptyModel() : await buildModelWithHeader(oldXml);
    const newModel = newXml === null ? emptyModel() : await buildModelWithHeader(newXml);
    const artifact: Artifact = {
      diff: diffModel(oldModel, newModel),
      source: { kind: "git", from, to, path: file },
      stem,
    };
    await writeArtifact(artifact, context);
    return artifact;
  });
}

export async function runGitArtifacts(
  files: string[],
  context: RunContext,
  render: (file: string, stem: string) => Promise<Artifact>,
): Promise<Artifact[]> {
  const results: Artifact[] = [];
  for (const { file, stem } of gitArtifactEntries(files)) {
    try {
      const artifact = await render(file, stem);
      if (context.format) results.push(artifact);
    } catch (error) {
      console.error(`${file}: ${(error as Error).message}`);
      process.exitCode = 1;
    }
  }
  return results;
}
