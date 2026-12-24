import { ERROR_MESSAGES, type ParsedFlow, type Transition } from "../parser/flow_parser.ts";
import type * as flowTypes from "../parser/flow_types.ts";
import type { GraphEdge, GraphModel, GraphNode, NodeType } from "./graph-model.ts";

const EDGE_KEYS = new Set([
  "connector",
  "connectors",
  "faultConnector",
  "defaultConnector",
  "nextValueConnector",
  "noMoreValuesConnector",
]);

const TOP_LEVEL_KEYS = new Set(["name", "label", "locationX", "locationY", "elementSubtype", "diffStatus"]);

export const UNORDERED_ARRAY_KEYS = new Set([
  "capabilityTypes",
  "choiceReferences",
  "dataTypeMappings",
  "filters",
  "inputParameters",
  "outputParameters",
  "processMetadataValues",
]);

const NODE_TYPE_BY_COLLECTION: Record<string, NodeType> = {
  apexPluginCalls: "apexPluginCall",
  assignments: "assignment",
  collectionProcessors: "collectionProcessor",
  customErrors: "customError",
  decisions: "decision",
  loops: "loop",
  orchestratedStages: "orchestratedStage",
  recordCreates: "recordCreate",
  recordDeletes: "recordDelete",
  recordLookups: "recordLookup",
  recordRollbacks: "recordRollback",
  recordUpdates: "recordUpdate",
  screens: "screen",
  steps: "step",
  subflows: "subflow",
  transforms: "transform",
  waits: "wait",
  actionCalls: "actionCall",
};

export function buildModel(parsed: ParsedFlow): GraphModel {
  const nodes = [
    toNode(parsed.start, "start"),
    toNode(
      {
        name: "END",
        label: "End",
        description: "End",
        elementSubtype: "End",
        locationX: 0,
        locationY: 0,
      } as flowTypes.FlowNode,
      "end",
    ),
    ...collectNodes(parsed),
  ]
    .filter((node): node is GraphNode => Boolean(node))
    .sort((a, b) => a.id.localeCompare(b.id));

  const edges = addImplicitEndTransitions(collectTransitions(parsed), parsed.start?.name)
    .map(toEdge)
    .sort((a, b) => a.id.localeCompare(b.id));

  return {
    flowName: parsed.fullName ?? parsed.label ?? "(unknown)",
    label: parsed.label ?? parsed.fullName ?? "(unknown)",
    processType: parsed.processType,
    nodes,
    edges,
  };
}

export function emptyModel(flowName = "(unknown)", label = "(unknown)"): GraphModel {
  return { flowName, label, nodes: [], edges: [], resources: [] };
}

interface ModelTransition extends Transition {
  branch?: string;
}

interface ConnectorBranch {
  name?: string;
  label?: string;
  pathType?: string;
  eventType?: string;
  connector?: flowTypes.FlowConnector;
}

interface NodeConnectors {
  connector?: flowTypes.FlowConnector | flowTypes.FlowConnector[];
  connectors?: flowTypes.FlowConnector[];
  faultConnector?: flowTypes.FlowConnector;
  defaultConnector?: flowTypes.FlowConnector;
  defaultConnectorLabel?: string;
  nextValueConnector?: flowTypes.FlowConnector;
  noMoreValuesConnector?: flowTypes.FlowConnector;
  rules?: ConnectorBranch[];
  scheduledPaths?: ConnectorBranch[];
  waitEvents?: ConnectorBranch | ConnectorBranch[];
}

function items<T>(value: T | T[] | undefined): T[] {
  return value === undefined ? [] : Array.isArray(value) ? value : [value];
}

function collectTransitions(parsed: ParsedFlow): ModelTransition[] {
  if (!parsed.start || !parsed.nameToNode) return parsed.transitions ?? [];
  const transitions: ModelTransition[] = [];
  const pending = new Set([parsed.start.name]);

  for (const from of pending) {
    if (from === "END") continue;
    const raw = parsed.nameToNode.get(from);
    if (!raw) throw new Error(ERROR_MESSAGES.couldNotFindConnectedNode(from));
    const node: NodeConnectors = raw as NodeConnectors;
    function connect(connector?: flowTypes.FlowConnector, label?: string, fault = false, branch?: string) {
      if (!connector?.targetReference) return;
      const to = connector.targetReference;
      transitions.push({ from, to, fault, label, branch });
      pending.add(to);
    }

    for (const connector of [...items(node.connector), ...items(node.connectors)]) connect(connector);
    connect(node.faultConnector, "Fault", true);
    connect(node.defaultConnector, node.defaultConnectorLabel);
    connect(node.nextValueConnector, "for each");
    connect(node.noMoreValuesConnector, "after all");
    for (const rule of items(node.rules)) connect(rule.connector, rule.label);
    items(node.scheduledPaths).forEach((path, index) =>
      connect(path.connector, path.pathType, false, `scheduled:${path.name ?? index}`),
    );
    items(node.waitEvents).forEach((event, index) =>
      connect(event.connector, event.label ?? event.eventType, false, `wait:${event.name ?? index}`),
    );
  }

  return transitions;
}

function addImplicitEndTransitions(transitions: ModelTransition[], startNodeId?: string): ModelTransition[] {
  const reachableNodeIds = new Set([
    ...(startNodeId ? [startNodeId] : []),
    ...transitions.flatMap((transition) => [transition.from, transition.to]),
  ]);
  const nodesWithNormalExit = new Set(
    transitions.filter((transition) => !transition.fault).map((transition) => transition.from),
  );
  const implicitEndTransitions = [...reachableNodeIds]
    .filter((nodeId) => nodeId !== "END" && !nodesWithNormalExit.has(nodeId))
    .map((nodeId) => ({ from: nodeId, to: "END", fault: false }));

  return [...transitions, ...implicitEndTransitions];
}

function collectNodes(parsed: ParsedFlow): GraphNode[] {
  const result: GraphNode[] = [];
  for (const [collectionName, type] of Object.entries(NODE_TYPE_BY_COLLECTION)) {
    const nodes = parsed[collectionName as keyof ParsedFlow] as flowTypes.FlowNode[] | undefined;
    if (!nodes) {
      continue;
    }
    for (const node of nodes) {
      const graphNode = toNode(node, type);
      if (graphNode) result.push(graphNode);
    }
  }
  return result;
}

function toNode(node: flowTypes.FlowNode | undefined, type: NodeType): GraphNode | undefined {
  if (!node) {
    return undefined;
  }
  const label = "label" in node && typeof node.label === "string" ? node.label : node.name;
  return {
    id: node.name,
    type,
    label,
    properties: stripNodeProperties(structuredClone(node), true) as Record<string, unknown>,
  };
}

function toEdge(transition: ModelTransition): GraphEdge {
  const label = transition.label;
  return {
    id: `${transition.from}->${transition.to}#${transition.fault ? "fault" : "normal"}#${label ?? ""}${transition.branch ? `#${transition.branch}` : ""}`,
    source: transition.from,
    target: transition.to,
    kind: transition.fault ? "fault" : "normal",
    label,
  };
}

export function stripNodeProperties(value: unknown, topLevel = false): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => stripNodeProperties(item, false));
  }
  if (!isPlainObject(value)) {
    return value;
  }

  const preserveFilterOrder = hasCustomFilterLogic(value);
  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (topLevel && TOP_LEVEL_KEYS.has(key)) {
      continue;
    }
    if (EDGE_KEYS.has(key)) {
      continue;
    }
    if (Array.isArray(entry) && UNORDERED_ARRAY_KEYS.has(key) && !(preserveFilterOrder && key === "filters")) {
      result[key] = normalizeUnorderedArray(entry);
      continue;
    }
    result[key] = stripNodeProperties(entry, false);
  }
  return result;
}

// A numbered `filterLogic` such as `1 AND 2` refers to filters by position, so their
// document order is meaningful. Bare `and`/`or` (and an absent filterLogic, whose default
// is `and`) do not depend on order, so those filters are sorted like other unordered arrays.
function hasCustomFilterLogic(value: Record<string, unknown>): boolean {
  const logic = value.filterLogic;
  if (typeof logic !== "string") {
    return false;
  }
  const normalized = logic.trim().toLowerCase();
  return normalized !== "and" && normalized !== "or";
}

function normalizeUnorderedArray(items: unknown[]): unknown[] {
  return items
    .map((item) => stripNodeProperties(item, false))
    .sort((left, right) => stableStringify(left).localeCompare(stableStringify(right)));
}

function stableStringify(value: unknown): string {
  return (
    JSON.stringify(value, (_, entry) => {
      if (entry && typeof entry === "object" && !Array.isArray(entry)) {
        return Object.keys(entry as Record<string, unknown>)
          .sort()
          .reduce<Record<string, unknown>>((acc, key) => {
            acc[key] = (entry as Record<string, unknown>)[key];
            return acc;
          }, {});
      }
      return entry;
    }) ?? ""
  );
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
