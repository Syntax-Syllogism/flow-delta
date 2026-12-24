import { Parser } from "xml2js";
import { stripNodeProperties } from "./build-model.ts";

export const FLOW_RESOURCE_KINDS = [
  "formula",
  "constant",
  "variable",
  "choice",
  "textTemplate",
  "dynamicChoiceSet",
  "stage",
] as const;

export type FlowResourceKind = (typeof FLOW_RESOURCE_KINDS)[number];

export interface FlowResource {
  kind: FlowResourceKind;
  name: string;
  properties: Record<string, unknown>;
}

const COLLECTION_BY_KIND: Record<FlowResourceKind, string> = {
  formula: "formulas",
  constant: "constants",
  variable: "variables",
  choice: "choices",
  textTemplate: "textTemplates",
  dynamicChoiceSet: "dynamicChoiceSets",
  stage: "stages",
};

const NESTED_ARRAY_KEYS = new Set(["filters", "outputAssignments", "processMetadataValues"]);

export async function extractFlowResources(xml: string): Promise<FlowResource[]> {
  const parsed = (await new Parser({ explicitArray: false }).parseStringPromise(xml)) as {
    Flow?: Record<string, unknown>;
  };
  const flow = parsed.Flow;
  if (!flow) {
    return [];
  }

  const resources: FlowResource[] = [];
  for (const kind of FLOW_RESOURCE_KINDS) {
    const collection = COLLECTION_BY_KIND[kind];
    const rawCollection = flow[collection];
    if (rawCollection === undefined || rawCollection === null || rawCollection === "") {
      continue;
    }
    const entries = Array.isArray(rawCollection) ? rawCollection : [rawCollection];
    for (const entry of entries) {
      if (entry === undefined || entry === null || entry === "") {
        continue;
      }
      if (!isPlainObject(entry) || typeof entry.name !== "string" || entry.name.length === 0) {
        throw new Error(`Flow resource in ${collection} is missing a name.`);
      }
      const normalized = normalizeNestedArrays(entry) as Record<string, unknown>;
      const properties = stripNodeProperties(normalized, false) as Record<string, unknown>;
      delete properties.name;
      resources.push({ kind, name: entry.name, properties });
    }
  }

  const kindOrder = new Map<FlowResourceKind, number>(FLOW_RESOURCE_KINDS.map((kind, index) => [kind, index]));
  return resources.sort((left, right) => {
    const byKind = (kindOrder.get(left.kind) ?? 999) - (kindOrder.get(right.kind) ?? 999);
    return byKind !== 0 ? byKind : left.name.localeCompare(right.name);
  });
}

function normalizeNestedArrays(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(normalizeNestedArrays);
  }
  if (!isPlainObject(value)) {
    return value;
  }
  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (NESTED_ARRAY_KEYS.has(key) && entry !== undefined && entry !== null) {
      const items = Array.isArray(entry) ? entry : [entry];
      result[key] = items.map(normalizeNestedArrays);
      continue;
    }
    result[key] = normalizeNestedArrays(entry);
  }
  return result;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
