import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { FlowParser } from "../parser/flow_parser.ts";
import { buildModel } from "../model/build-model.ts";
import type { GraphModel } from "../model/graph-model.ts";
import { flowHeaderFrom } from "../model/flow-header.ts";
import { flowResourcesFrom } from "../model/flow-resources.ts";
import { parseFlowXml } from "../model/flow-xml.ts";
import type { FlowDiff } from "../diff/diff-model.ts";
import type { CompactSource } from "../render/compact.ts";
import { layoutDiff } from "../render/layout.ts";
import { renderHtml } from "../render/render-html.ts";

export interface RunContext {
  outDir?: string;
  writeJson: boolean;
  format?: "md" | "json";
}

export interface Artifact {
  diff: FlowDiff;
  source?: CompactSource;
  stem: string;
  snapshot?: GraphModel;
}

async function parseXml(xml: string) {
  const parser = new FlowParser(xml);
  return parser.generateFlowDefinition();
}

/** The graph model plus the header and resources that diff mode compares. */
export async function buildFullModel(xml: string): Promise<GraphModel> {
  const model = buildModel(await parseXml(xml));
  const flow = await parseFlowXml(xml);
  model.header = flowHeaderFrom(flow);
  model.resources = flowResourcesFrom(flow);
  return model;
}

export async function writeArtifact({ diff, stem }: Artifact, context: RunContext): Promise<void> {
  if (context.outDir) {
    const layout = await layoutDiff(diff);
    writeFileSync(join(context.outDir, `${stem}.html`), renderHtml(layout), "utf8");
    if (context.writeJson) {
      writeFileSync(join(context.outDir, `${stem}.diff.json`), JSON.stringify(diff, null, 2), "utf8");
    }
  }
  progress(context, formatArtifactSummary(diff));
}

export function progress(context: RunContext, message: string): void {
  (context.format ? console.error : console.log)(message);
}

function formatArtifactSummary(diff: FlowDiff): string {
  if (diff.mode === "snapshot") {
    return `${diff.flowName}: ${diff.nodes.length} ${diff.nodes.length === 1 ? "element" : "elements"}, ${diff.edges.length} ${diff.edges.length === 1 ? "connector" : "connectors"}`;
  }
  return `${diff.flowName}: nodes ${diff.summary.addedNodes} added, ${diff.summary.removedNodes} deleted, ${diff.summary.modifiedNodes} modified; edges ${diff.summary.addedEdges} added, ${diff.summary.removedEdges} deleted${formatFlowAttributeSummary(diff.flowChanges)}${formatResourceSummary(diff.resourceChanges)}`;
}

function formatFlowAttributeSummary(flowChanges: FlowDiff["flowChanges"]): string {
  if (!flowChanges || flowChanges.length === 0) {
    return "";
  }
  return `; flow attributes: ${flowChanges.length} changed (${flowChanges.map((change) => change.path).join(", ")})`;
}

function formatResourceSummary(resourceChanges: FlowDiff["resourceChanges"]): string {
  if (!resourceChanges || resourceChanges.length === 0) {
    return "";
  }
  return `; resources: ${resourceChanges.length} changed (${resourceChanges.map((resource) => `${resource.kind} ${resource.name}`).join(", ")})`;
}
