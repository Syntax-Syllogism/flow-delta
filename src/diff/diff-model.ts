import type { GraphEdge, GraphModel, GraphNode, NodeType } from "../model/graph-model.ts";
import { FLOW_HEADER_KEYS } from "../model/flow-header.ts";
import { FLOW_RESOURCE_KINDS, type FlowResource, type FlowResourceKind } from "../model/flow-resources.ts";
import { changeSummary, nodeSummary } from "../model/node-summary.ts";
import { deepDiff, type PropertyChange } from "./deep-diff.ts";

export type Status = "added" | "deleted" | "modified" | "unchanged" | "present";

export interface SnapshotMeta {
  flowName?: string;
  label: string;
  status?: string;
  processType?: string;
  apiVersion?: string;
  runInMode?: string;
  versionNumber?: number;
  source: string;
  generatedAt: string;
  toolVersion: string;
}

export interface NodeDiff {
  id: string;
  type: NodeType;
  label: string;
  status: Status;
  summary?: string;
  changes?: PropertyChange[];
  /**
   * Raw property snapshots for changed nodes. Modified nodes carry both
   * snapshots; added nodes carry after; deleted nodes carry before.
   * `changes` remains modified-only.
   */
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
}

export interface EdgeDiff {
  id: string;
  source: string;
  target: string;
  label?: string;
  kind: "normal" | "fault";
  status: "added" | "deleted" | "unchanged" | "present";
}

export interface ResourceDiff {
  kind: FlowResourceKind;
  name: string;
  status: "added" | "deleted" | "modified";
  changes?: PropertyChange[];
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
}

export interface FlowDiff {
  flowName: string;
  summary: {
    addedNodes: number;
    removedNodes: number;
    modifiedNodes: number;
    unchangedNodes: number;
    addedEdges: number;
    removedEdges: number;
    changedFlowAttributes: number;
    addedResources: number;
    removedResources: number;
    modifiedResources: number;
  };
  flowChanges?: PropertyChange[];
  resourceChanges?: ResourceDiff[];
  nodes: NodeDiff[];
  edges: EdgeDiff[];
  mode?: "diff" | "snapshot";
  snapshotMeta?: SnapshotMeta;
}

export function diffModel(oldModel: GraphModel, newModel: GraphModel): FlowDiff {
  const oldNodes = indexById(oldModel.nodes);
  const newNodes = indexById(newModel.nodes);
  const oldEdges = indexById(oldModel.edges);
  const newEdges = indexById(newModel.edges);

  const nodeIds = [...new Set([...oldNodes.keys(), ...newNodes.keys()])].sort();
  const edgeIds = [...new Set([...oldEdges.keys(), ...newEdges.keys()])].sort();

  const nodes = nodeIds.map((id) => {
    const after = newNodes.get(id);
    const before = oldNodes.get(id);
    const diff = classifyNode(before, after);
    const node = (after ?? before)!;
    const model = after ? newModel : oldModel;
    diff.summary =
      diff.status === "modified"
        ? changeSummary(diff)
        : nodeSummary(node.type, node.properties, { processType: model.header?.processType ?? model.processType });
    return diff;
  });
  const edges = edgeIds.map((id) => classifyEdge(oldEdges.get(id), newEdges.get(id)));
  const flowChanges = diffFlowHeaders(oldModel, newModel);
  const resourceChanges = diffResources(oldModel, newModel);

  const summary = {
    addedNodes: nodes.filter((node) => node.status === "added").length,
    removedNodes: nodes.filter((node) => node.status === "deleted").length,
    modifiedNodes: nodes.filter((node) => node.status === "modified").length,
    unchangedNodes: nodes.filter((node) => node.status === "unchanged").length,
    addedEdges: edges.filter((edge) => edge.status === "added").length,
    removedEdges: edges.filter((edge) => edge.status === "deleted").length,
    changedFlowAttributes: flowChanges.length,
    addedResources: resourceChanges.filter((resource) => resource.status === "added").length,
    removedResources: resourceChanges.filter((resource) => resource.status === "deleted").length,
    modifiedResources: resourceChanges.filter((resource) => resource.status === "modified").length,
  };

  return {
    flowName: selectFlowName(oldModel, newModel),
    summary,
    ...(flowChanges.length > 0 ? { flowChanges } : {}),
    ...(resourceChanges.length > 0 ? { resourceChanges } : {}),
    nodes,
    edges,
  };
}

export function buildSnapshotDiff(model: GraphModel, snapshotMeta: SnapshotMeta): FlowDiff {
  return {
    flowName: model.flowName,
    summary: {
      addedNodes: 0,
      removedNodes: 0,
      modifiedNodes: 0,
      unchangedNodes: 0,
      addedEdges: 0,
      removedEdges: 0,
      changedFlowAttributes: 0,
      addedResources: 0,
      removedResources: 0,
      modifiedResources: 0,
    },
    nodes: model.nodes.map((node) => ({
      id: node.id,
      type: node.type,
      label: node.label,
      status: "present",
      summary: nodeSummary(node.type, node.properties, {
        processType: model.header?.processType ?? model.processType ?? snapshotMeta.processType,
      }),
      after: node.properties,
    })),
    edges: model.edges.map((edge) => toEdgeDiff(edge, "present")),
    mode: "snapshot",
    snapshotMeta,
  };
}

function diffFlowHeaders(oldModel: GraphModel, newModel: GraphModel): PropertyChange[] {
  if (!oldModel.header || !newModel.header) {
    return [];
  }
  const changes = deepDiff(oldModel.header, newModel.header);
  const order = new Map<string, number>(FLOW_HEADER_KEYS.map((key, index) => [key, index]));
  return changes.sort((left, right) => (order.get(left.path) ?? 999) - (order.get(right.path) ?? 999));
}

function diffResources(oldModel: GraphModel, newModel: GraphModel): ResourceDiff[] {
  if (oldModel.resources === undefined || newModel.resources === undefined) {
    return [];
  }
  const oldByKey = indexResources(oldModel.resources);
  const newByKey = indexResources(newModel.resources);
  const keys = new Set([...oldByKey.keys(), ...newByKey.keys()]);
  const diffs: ResourceDiff[] = [];

  for (const key of keys) {
    const before = oldByKey.get(key);
    const after = newByKey.get(key);
    if (!before && after) {
      diffs.push({ kind: after.kind, name: after.name, status: "added", after: after.properties });
      continue;
    }
    if (before && !after) {
      diffs.push({ kind: before.kind, name: before.name, status: "deleted", before: before.properties });
      continue;
    }
    if (!before || !after) continue;
    const changes = deepDiff(before.properties, after.properties);
    if (changes.length === 0) continue;
    diffs.push({
      kind: after.kind,
      name: after.name,
      status: "modified",
      changes,
      before: before.properties,
      after: after.properties,
    });
  }

  const kindOrder = new Map<FlowResourceKind, number>(FLOW_RESOURCE_KINDS.map((kind, index) => [kind, index]));
  return diffs.sort((left, right) => {
    const byKind = (kindOrder.get(left.kind) ?? 999) - (kindOrder.get(right.kind) ?? 999);
    return byKind !== 0 ? byKind : left.name.localeCompare(right.name);
  });
}

function indexResources(resources: FlowResource[]): Map<string, FlowResource> {
  return new Map(resources.map((resource) => [`${resource.kind}\0${resource.name}`, resource]));
}

function selectFlowName(oldModel: GraphModel, newModel: GraphModel): string {
  if (newModel.nodes.length > 0 || newModel.edges.length > 0) {
    return newModel.flowName;
  }
  return oldModel.flowName;
}

function indexById<T extends { id: string }>(items: T[]): Map<string, T> {
  return new Map(items.map((item) => [item.id, item]));
}

function classifyNode(oldNode: GraphNode | undefined, newNode: GraphNode | undefined): NodeDiff {
  if (!oldNode && !newNode) {
    throw new Error("Cannot classify absent node");
  }
  if (!oldNode) {
    return { id: newNode!.id, type: newNode!.type, label: newNode!.label, status: "added", after: newNode!.properties };
  }
  if (!newNode) {
    return { id: oldNode.id, type: oldNode.type, label: oldNode.label, status: "deleted", before: oldNode.properties };
  }

  const changes = [
    ...deepDiff(oldNode.label, newNode.label, "label"),
    ...deepDiff(oldNode.type, newNode.type, "type"),
    ...deepDiff(oldNode.properties, newNode.properties),
  ];

  if (changes.length === 0) {
    return {
      id: newNode.id,
      type: newNode.type,
      label: newNode.label,
      status: "unchanged",
    };
  }

  return {
    id: newNode.id,
    type: newNode.type,
    label: newNode.label,
    status: "modified",
    changes,
    before: oldNode.properties,
    after: newNode.properties,
  };
}

function classifyEdge(oldEdge: GraphEdge | undefined, newEdge: GraphEdge | undefined): EdgeDiff {
  if (!oldEdge && !newEdge) {
    throw new Error("Cannot classify absent edge");
  }
  if (!oldEdge) {
    return toEdgeDiff(newEdge!, "added");
  }
  if (!newEdge) {
    return toEdgeDiff(oldEdge, "deleted");
  }
  return toEdgeDiff(newEdge, "unchanged");
}

function toEdgeDiff(edge: GraphEdge, status: EdgeDiff["status"]): EdgeDiff {
  return {
    id: edge.id,
    source: edge.source,
    target: edge.target,
    label: edge.label,
    kind: edge.kind,
    status,
  };
}
