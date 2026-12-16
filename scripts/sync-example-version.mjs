import { readFileSync, writeFileSync } from "node:fs";

const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const [major, minor] = version.split(".");
const pattern = /(@syntax-syllogism\/flow-delta@\^)\d+\.\d+\b/;
const examples = ["github-actions.yml", "gitlab-ci.yml"].map((file) => {
  const path = new URL(`../examples/${file}`, import.meta.url);
  const source = readFileSync(path, "utf8");
  if (!pattern.test(source)) throw new Error(`Cannot find the FlowDelta package pin in ${file}.`);
  const updated = source.replace(pattern, (_, prefix) => `${prefix}${major}.${minor}`);
  return { path, source, updated };
});
for (const { path, source, updated } of examples) {
  if (source !== updated) writeFileSync(path, updated);
}
