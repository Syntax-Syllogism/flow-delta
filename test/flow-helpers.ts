import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { FlowParser } from "../src/parser/flow_parser.ts";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const SAMPLE_XML = readFileSync(join(ROOT, "fixtures", "parse", "sample.flow-meta.xml"), "utf8");

export async function parseXml(xml: string) {
  return new FlowParser(xml).generateFlowDefinition();
}
