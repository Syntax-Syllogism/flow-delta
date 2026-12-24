import type { PropertyChange } from "../diff/deep-diff.ts";
import type { EdgeDiff, FlowDiff, NodeDiff, ResourceDiff, SnapshotMeta } from "../diff/diff-model.ts";
import type { GraphModel } from "../model/graph-model.ts";
import { renderOutlineMarkdown } from "./outline.ts";

export const COMPACT_SCHEMA = "flow-delta/compact@1";

export type CompactSource =
  | { kind: "file"; old?: string; new: string }
  | { kind: "git"; from?: string; to: string; path: string }
  | { kind: "org"; org: string; fromVersion?: number; toVersion: number };

export interface CompactDocument {
  schema: typeof COMPACT_SCHEMA;
  toolVersion: string;
  flows: CompactFlow[];
}

export interface CompactFlow {
  flowName: string;
  mode: "diff" | "snapshot";
  source?: CompactSource;
  summary: FlowDiff["summary"];
  flowChanges: PropertyChange[];
  resourceChanges: ResourceDiff[];
  nodes: CompactNode[];
  edges: CompactEdge[];
}

export interface CompactNode extends Pick<NodeDiff, "id" | "type" | "label" | "summary" | "changes"> {
  status: Exclude<NodeDiff["status"], "unchanged">;
  changeSummary?: string;
}

export interface CompactEdge extends Pick<EdgeDiff, "source" | "target" | "label" | "kind"> {
  status: Exclude<EdgeDiff["status"], "unchanged">;
}

export function buildCompact(
  diffs: readonly FlowDiff[],
  sources: ReadonlyMap<FlowDiff, CompactSource>,
  toolVersion: string,
): CompactDocument {
  return {
    schema: COMPACT_SCHEMA,
    toolVersion,
    flows: diffs.map((diff) => ({
      flowName: diff.flowName,
      mode: diff.mode ?? "diff",
      source: sources.get(diff),
      summary: { ...diff.summary },
      flowChanges: diff.flowChanges ?? [],
      resourceChanges: diff.resourceChanges ?? [],
      nodes: diff.nodes.flatMap(({ id, type, label, status, summary, changes }): CompactNode[] => {
        if (status === "unchanged") return [];
        if (status === "modified") return [{ id, type, label, status, changeSummary: summary, changes }];
        return [{ id, type, label, status, summary }];
      }),
      edges: diff.edges.flatMap(({ source, target, label, kind, status }): CompactEdge[] =>
        status === "unchanged" ? [] : [{ source, target, label, kind, status }],
      ),
    })),
  };
}

export function renderCompactJson(document: CompactDocument): string {
  return JSON.stringify(document, null, 2) + "\n";
}

export function renderCompactMarkdown(
  document: CompactDocument,
  snapshots: readonly ({ model: GraphModel; meta: SnapshotMeta } | undefined)[] = [],
): string {
  if (document.flows.length === 0) return "No Flow changes.\n";
  return (
    document.flows
      .map((flow, index) => {
        const snapshot = snapshots[index];
        return snapshot ? renderOutlineMarkdown(snapshot.model, snapshot.meta) : renderFlowMarkdown(flow);
      })
      .join("\n\n") + "\n"
  );
}

function renderFlowMarkdown(flow: CompactFlow): string {
  const heading = `## ${flow.flowName}`;
  if (flow.mode === "snapshot") {
    return [heading, flow.nodes.map(renderNode).join("\n")].filter(Boolean).join("\n\n");
  }
  if (
    flow.nodes.length === 0 &&
    flow.edges.length === 0 &&
    flow.flowChanges.length === 0 &&
    flow.resourceChanges.length === 0
  ) {
    return `${heading}: no changes`;
  }

  const {
    addedNodes,
    removedNodes,
    modifiedNodes,
    addedEdges,
    removedEdges,
    addedResources,
    removedResources,
    modifiedResources,
  } = flow.summary;
  const resourceSuffix =
    addedResources + removedResources + modifiedResources > 0
      ? ` · resources +${addedResources} −${removedResources} ~${modifiedResources}`
      : "";
  const lines = [
    `${heading}: ${modifiedNodes} modified, ${addedNodes} added, ${removedNodes} deleted · edges +${addedEdges} −${removedEdges}${resourceSuffix}`,
  ];
  if (flow.flowChanges.length > 0) {
    lines.push("", `Flow attributes: ${flow.flowChanges.map(renderChange).join(", ")}`);
  }

  for (const [status, title] of [
    ["modified", "Modified"],
    ["added", "Added"],
    ["deleted", "Deleted"],
  ] as const) {
    const nodes = flow.nodes.filter((node) => node.status === status);
    if (nodes.length === 0) continue;
    lines.push("", `### ${title}`, "");
    for (const node of nodes) {
      lines.push(renderNode(node));
      for (const change of node.changes ?? []) {
        lines.push(`  - ${renderChange(change)}`);
      }
    }
  }

  if (flow.edges.length > 0) {
    lines.push("", "### Connectors", "");
    for (const edge of flow.edges) {
      const sign = edge.status === "added" ? "\\+" : "−";
      const label = edge.label ? ` [${edge.label}]` : "";
      const fault = edge.kind === "fault" ? " (fault)" : "";
      lines.push(`- ${sign} ${edge.source} → ${edge.target}${label}${fault}`);
    }
  }

  if (flow.resourceChanges.length > 0) {
    lines.push("", "### Resources", "");
    for (const resource of flow.resourceChanges) {
      lines.push(`- **${resource.name}** (${resource.kind}, ${resource.status})`);
      if (resource.status === "modified") {
        for (const change of resource.changes ?? []) {
          lines.push(`  - ${renderChange(change)}`);
        }
      } else if (resource.status === "added") {
        for (const [key, value] of Object.entries(resource.after ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
          lines.push(`  - ${renderChange({ path: key, before: undefined, after: value })}`);
        }
      } else {
        for (const [key, value] of Object.entries(resource.before ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
          lines.push(`  - ${renderChange({ path: key, before: value, after: undefined })}`);
        }
      }
    }
  }
  return lines.join("\n");
}

function renderNode(node: CompactNode): string {
  const summary = node.changeSummary ?? node.summary;
  return `- **${node.label}** (${node.type})${summary ? `: ${summary}` : ""}`;
}

function renderChange({ path, before, after }: PropertyChange): string {
  if (before === undefined) return `${codeSpan(path)}: added ${renderValue(after)}`;
  if (after === undefined) return `${codeSpan(path)}: removed ${renderValue(before)}`;
  return `${codeSpan(path)}: ${renderValue(before)} → ${renderValue(after)}`;
}

function renderValue(value: unknown): string {
  if (typeof value === "string") return codeSpan(truncateString(value).replace(/\r\n?|\n/g, "\\n"));
  return codeSpan(
    JSON.stringify(value, (_key, leaf: unknown) => (typeof leaf === "string" ? truncateString(leaf) : leaf)),
  );
}

function truncateString(value: string): string {
  return value.length > 2000 ? `${value.slice(0, 2000)}…[truncated ${value.length - 2000} chars]` : value;
}

function codeSpan(text: string): string {
  if (!text) return '""';
  const delimiter = "`".repeat(1 + Math.max(0, ...Array.from(text.matchAll(/`+/g), (match) => match[0].length)));
  const padding = /^[` ]|[` ]$/.test(text) ? " " : "";
  return `${delimiter}${padding}${text}${padding}${delimiter}`;
}
