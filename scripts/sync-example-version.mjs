import { readFileSync, writeFileSync } from "node:fs";

const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const [major, minor] = version.split(".");
const example = new URL("../examples/github-actions.yml", import.meta.url);
const source = readFileSync(example, "utf8");
const pattern = /(@syntax-syllogism\/flow-delta@\^)\d+\.\d+\b/;
if (!pattern.test(source)) throw new Error("Cannot find the FlowDelta package pin in the GitHub Actions example.");
const updated = source.replace(pattern, (_, prefix) => `${prefix}${major}.${minor}`);
if (source !== updated) writeFileSync(example, updated);
