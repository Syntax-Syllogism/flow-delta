import { diffModel } from "../diff/diff-model.ts";
import { readMetadataFromFile } from "../io/read-metadata.ts";
import type { CompactSource } from "../render/compact.ts";
import { artifactStem } from "../util/file-name.ts";
import { buildModelWithHeader, writeArtifact, type Artifact, type RunContext } from "./artifacts.ts";

export async function runFileMode(
  input: { old: string; new: string; source?: CompactSource; apiName?: string },
  context: RunContext,
): Promise<Artifact[]> {
  const { old, new: next, source, apiName } = input;
  const oldModel = await buildModelWithHeader(readMetadataFromFile(old));
  const newModel = await buildModelWithHeader(readMetadataFromFile(next));
  const artifact = { diff: diffModel(oldModel, newModel), source, stem: artifactStem(apiName ?? next) };
  await writeArtifact(artifact, context);
  return [artifact];
}
