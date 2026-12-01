import { createHash } from "node:crypto";
import { basename } from "node:path";

export function safeFileName(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]+/g, "_");
}

export function artifactStem(source: string, repositoryPath = false): string {
  const name = basename(source).replace(/(?:\.(?:flow|flexipage)-meta)?\.xml$/, "");
  const sanitized = safeFileName(name).slice(0, 170);
  const safe = /^(?:[.]*$|(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$))/i.test(sanitized) ? "metadata" : sanitized;
  const needsSuffix = safe !== name || safe.endsWith(".") || (repositoryPath && source !== basename(source));
  if (!needsSuffix) return safe;
  const hash = createHash("sha256")
    .update(repositoryPath ? source : name)
    .digest("hex")
    .slice(0, 16);
  return `${safe}-${hash}`;
}

export function gitArtifactEntries(files: string[]): { file: string; stem: string }[] {
  const claimed = new Map<string, string>();
  return files.map((file) => {
    const stem = artifactStem(file, true);
    const key = stem.toLowerCase();
    const previous = claimed.get(key);
    if (previous !== undefined) throw new Error(`Artifact filename collision for ${stem}: ${previous} and ${file}`);
    claimed.set(key, file);
    return { file, stem };
  });
}
