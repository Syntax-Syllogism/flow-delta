import { Builder, Parser } from "xml2js";
import type { SnapshotMeta } from "../diff/diff-model.ts";
import type { GraphEdge, GraphModel, GraphNode, NodeType } from "../model/graph-model.ts";
import { NODE_TYPE_LABELS, nodeSummary } from "../model/node-summary.ts";
import { ERROR_MESSAGES, FlowParser, type ParsedFlow } from "../parser/flow_parser.ts";
import type {
  FlowAssignmentItem,
  FlowCondition,
  FlowConnector,
  FlowDecision,
  FlowElementReferenceOrValue,
  FlowLoop,
  FlowWait,
} from "../parser/flow_types.ts";

export interface OutlineLine {
  depth: number;
  text: string;
}

interface OutlineEdge extends GraphEdge {
  heading?: string;
}

const TYPE_WORDS = {
  ...NODE_TYPE_LABELS,
  recordLookup: "Get records",
  recordCreate: "Create records",
  recordUpdate: "Update records",
  recordDelete: "Delete records",
} satisfies Record<NodeType, string>;

export async function parseOutlineFlow(xml: string): Promise<ParsedFlow> {
  try {
    return await new FlowParser(xml).generateFlowDefinition();
  } catch (error) {
    if (!(error instanceof Error) || error.message !== ERROR_MESSAGES.flowStartNotDefined) throw error;
    // Give the parser a temporary start so it normalizes the disconnected elements.
    const document = (await new Parser({ explicitArray: false }).parseStringPromise(xml)) as {
      Flow: Record<string, unknown> | string;
    };
    const flow = typeof document.Flow === "object" ? document.Flow : {};
    const withStart = new Builder().buildObject({ Flow: { ...flow, start: { locationX: 0, locationY: 0 } } });
    const parsed = await new FlowParser(withStart).generateFlowDefinition();
    return { ...parsed, start: undefined };
  }
}

// Keep connector details used by the outline out of the snapshot and diff contracts.
export function withOutlineConnectors(model: GraphModel, parsed: ParsedFlow): GraphModel {
  const original = indexEdges(model.edges);
  const edges = model.nodes.flatMap((node): OutlineEdge[] => {
    const outgoing = original.get(node.id) ?? [];
    const raw = parsed.nameToNode?.get(node.id);
    if (!raw || node.type === "end") return outgoing;

    function connect(connector?: FlowConnector, heading?: string, kind: GraphEdge["kind"] = "normal"): OutlineEdge {
      const target = connector?.targetReference ?? "END";
      return { id: `${node.id}->${target}#${kind}#${heading ?? ""}`, source: node.id, target, kind, heading };
    }

    switch (node.type) {
      case "start": {
        const start = parsed.start;
        const scheduled = (start?.scheduledPaths ?? []).filter(({ connector }) => connector);
        if (!scheduled.length) return outgoing;
        return [
          ...(start?.connector ? [connect(start.connector, "Immediate path:")] : []),
          ...scheduled.map(({ connector, label, pathType }) => {
            const type = pathType ? ` (${pathType})` : "";
            return connect(connector, `${label ? label + type : (pathType ?? "Scheduled path")}:`);
          }),
        ];
      }
      case "decision": {
        const decision = raw as FlowDecision;
        return [
          ...(decision.rules ?? []).map((rule) =>
            connect(
              rule.connector,
              `If ${rule.label || rule.name || "outcome"}${conditionSummary(rule.conditions, rule.conditionLogic)}:`,
            ),
          ),
          connect(decision.defaultConnector, otherwise(decision.defaultConnectorLabel)),
        ];
      }
      case "wait": {
        const wait = raw as FlowWait;
        return [
          ...items(wait.waitEvents).map((event) =>
            connect(event.connector, `When ${event.label || event.name || event.eventType || "event"}:`),
          ),
          ...(wait.defaultConnector ? [connect(wait.defaultConnector, otherwise(wait.defaultConnectorLabel))] : []),
          ...(wait.faultConnector ? [connect(wait.faultConnector, undefined, "fault")] : []),
        ];
      }
      case "loop": {
        const loop = raw as FlowLoop;
        return [
          ...(loop.nextValueConnector ? [connect(loop.nextValueConnector, loopHeading(node))] : []),
          connect(loop.noMoreValuesConnector, "After last item:"),
        ];
      }
      default: {
        if (outgoing.length > 0) return outgoing;
        // The outline also prints disconnected elements and their outgoing connectors.
        const { connector, connectors, faultConnector } = raw as {
          connector?: FlowConnector | FlowConnector[];
          connectors?: FlowConnector | FlowConnector[];
          faultConnector?: FlowConnector;
        };
        return [
          ...items(connectors ?? connector).map((next) => connect(next)),
          ...(faultConnector ? [connect(faultConnector, undefined, "fault")] : []),
        ];
      }
    }
  });
  return { ...model, edges };
}

export function buildOutline(model: GraphModel): OutlineLine[] {
  const lines: OutlineLine[] = [];
  const nodes = new Map(model.nodes.map((node) => [node.id, node]));
  const outgoing = indexEdges(model.edges);
  const printed = new Map<string, number | undefined>();
  const starts = model.nodes.filter(({ type }) => type === "start");
  const emit = (depth: number, text: string) => lines.push({ depth, text: text.replace(/\r\n?|\n/g, "\\n") });
  let nextNumber = 1;

  function printElement(node: GraphNode, depth: number): void {
    const number = nextNumber++;
    printed.set(node.id, number);
    const summary = elementSummary(node);
    emit(depth, `${number}. ${node.label} — ${TYPE_WORDS[node.type]}${summary ? `: ${summary}` : ""}`);
  }

  function visit(id: string, depth: number): void {
    const node = nodes.get(id);
    if (!node) {
      emit(depth, `(missing element: ${id})`);
      return;
    }
    if (node.type === "end") {
      emit(depth, "End");
      return;
    }
    if (printed.has(id)) {
      const number = printed.get(id);
      emit(depth, `→ go to ${node.label}${number === undefined ? "" : ` (#${number})`}`);
      return;
    }
    if (node.type === "start") {
      printed.set(id, undefined);
      const summary = nodeSummary(node.type, node.properties, model.header ?? model);
      emit(depth, `Trigger: ${summary}`);
      const filters = items(node.properties.filters).length;
      if (filters) emit(depth, `Entry conditions: ${filters} ${filters === 1 ? "filter" : "filters"}`);
      else if (node.properties.filterFormula) emit(depth, `Entry conditions: ${node.properties.filterFormula}`);
    } else {
      printElement(node, depth);
    }

    const edges = outgoing.get(id) ?? [];
    const normal = edges.filter(({ kind }) => kind === "normal");
    const faults = edges.filter(({ kind }) => kind === "fault");
    const branchDepth = depth + (node.type === "start" ? 0 : 1);
    const ruleLabels = new Set<string | undefined>();
    for (const edge of normal) {
      const terminal = nodes.get(edge.target)?.type === "end";
      const heading = edge.heading ?? branchHeading(node, edge, normal.length, ruleLabels);
      if (heading) {
        emit(branchDepth, heading);
        visit(edge.target, branchDepth + 1);
      } else if (!terminal && faults.length) {
        emit(branchDepth, "On success:");
        visit(edge.target, branchDepth + 1);
      } else if (!terminal) {
        visit(edge.target, depth);
      }
    }
    for (const edge of faults) {
      emit(branchDepth, "On error:");
      visit(edge.target, branchDepth + 1);
    }
  }

  if (!starts.length) emit(0, "(no start element)");
  for (const start of starts) {
    if (!printed.has(start.id)) visit(start.id, 0);
  }
  const remaining = model.nodes.filter(({ id, type }) => type !== "end" && !printed.has(id));
  if (starts.length && remaining.length) emit(0, "Unreachable elements:");
  for (const node of remaining) printElement(node, starts.length ? 1 : 0);
  return lines;
}

export function renderOutlineMarkdown(model: GraphModel, meta: SnapshotMeta): string {
  const process = processLabel(model, meta.processType ?? model.processType);
  const facts = [process, meta.versionNumber === undefined ? undefined : `v${meta.versionNumber}`, meta.status];
  const details = facts.filter(Boolean).join(", ");
  const heading = `## ${meta.label}${details ? ` (${details})` : ""}`.replace(/\r\n?|\n/g, "\\n");
  const lines = buildOutline(model).map(({ depth, text }) => "  ".repeat(depth) + text);
  return [heading, "", "```text", ...lines, "```"].join("\n");
}

function indexEdges(edges: readonly OutlineEdge[]): Map<string, OutlineEdge[]> {
  const indexed = new Map<string, OutlineEdge[]>();
  for (const edge of edges) {
    const outgoing = indexed.get(edge.source);
    if (outgoing) outgoing.push(edge);
    else indexed.set(edge.source, [edge]);
  }
  return indexed;
}

function branchHeading(node: GraphNode, edge: GraphEdge, count: number, ruleLabels: Set<string | undefined>): string {
  if (node.type === "decision") {
    const defaultLabel = node.properties.defaultConnectorLabel;
    if (edge.label === defaultLabel && !ruleLabels.has(edge.label)) {
      ruleLabels.add(edge.label);
      return otherwise(edge.label);
    }
    const rule = items(node.properties.rules as FlowDecision["rules"]).find(({ label }) => label === edge.label);
    return `If ${edge.label ?? "outcome"}${conditionSummary(rule?.conditions, rule?.conditionLogic)}:`;
  }
  if (node.type === "loop") {
    if (edge.label === "for each") return loopHeading(node);
    if (edge.label === "after all") return "After last item:";
  }
  if (node.type === "wait") return otherwise(edge.label);
  if (edge.label) return `${edge.label}:`;
  if (count > 1) return node.type === "start" ? "Immediate path:" : "Next path:";
  return "";
}

function loopHeading(node: GraphNode): string {
  const collection = node.properties.collectionReference;
  return collection ? `For each item in ${collection}:` : "For each item:";
}

function otherwise(label?: string): string {
  return label ? `Otherwise (${label}):` : "Otherwise:";
}

function conditionSummary(conditions?: FlowCondition[], logic = "and"): string {
  const clauses = items(conditions).map(({ leftValueReference, operator, rightValue }) =>
    [leftValueReference, operator, flowValue(rightValue)].filter(Boolean).join(" "),
  );
  if (!clauses.length) return "";
  const joiner = logic.toLowerCase();
  if (joiner === "and" || joiner === "or") return ` (${clauses.join(` ${joiner} `)})`;
  return ` (${logic}: ${clauses.map((clause, index) => `${index + 1}. ${clause}`).join(", ")})`;
}

function flowValue(value?: FlowElementReferenceOrValue): string {
  if (!value || typeof value !== "object") return "";
  if (value.stringValue !== undefined) return JSON.stringify(value.stringValue);
  return String(value.elementReference ?? value.formulaExpression ?? Object.values(value)[0] ?? "");
}

function elementSummary(node: GraphNode): string {
  if (node.type === "assignment") {
    const assignments = items(node.properties.assignmentItems as FlowAssignmentItem[])
      .filter(({ assignToReference, operator }) => assignToReference && operator)
      .map(({ assignToReference, operator, value }) =>
        [assignToReference, operator === "Assign" ? "=" : operator, flowValue(value)].filter(Boolean).join(" "),
      );
    if (assignments.length) return assignments.join(", ");
  }
  const summary = nodeSummary(node.type, node.properties);
  return summary === NODE_TYPE_LABELS[node.type] ? "" : summary;
}

function processLabel(model: GraphModel, process?: string): string | undefined {
  const trigger = model.nodes.find(({ type }) => type === "start")?.properties.triggerType;
  if (typeof trigger === "string" && trigger.startsWith("Record")) return "Record-Triggered Flow";
  if (trigger === "Scheduled") return "Schedule-Triggered Flow";
  if (trigger === "PlatformEvent") return "Platform Event-Triggered Flow";
  if (process === "Flow") return "Screen Flow";
  if (process === "AutoLaunchedFlow") return "Autolaunched Flow";
  return process;
}

function items<T>(value: T | T[] | undefined): T[] {
  return value == null ? [] : Array.isArray(value) ? value : [value];
}
