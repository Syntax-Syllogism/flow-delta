export const FLOW_NODES_HEADER: string;
export const FLOW_EDGES_HEADER: string;
export const FLOW_ATTRIBUTES_HEADER: string;
export const FLOW_RESOURCES_HEADER: string;
export const FLOW_DIFF_HEADER: string;
export const EXPECTED_MODIFY_RESOURCES: string[];

export interface ReportTableRow {
  name: string;
  rawCells: string[];
  cells: Record<string, string>;
  viewUrl?: string;
  prArtifactUrl?: string;
}

export interface ReportTable {
  headers: string[];
  rows: ReportTableRow[];
}

export interface ParsedCounts {
  added: number;
  removed: number;
  modified?: number;
}

export interface ExpectedFlowCounts {
  addedNodes: number;
  removedNodes: number;
  modifiedNodes: number;
  addedEdges: number;
  removedEdges: number;
  changedFlowAttributes: number;
  addedResources: number;
  removedResources: number;
  modifiedResources: number;
}

export interface FlowSmokeCheck {
  suffix: string;
  expected: ExpectedFlowCounts;
  verifyArtifact: (html: string) => string[];
}

export function parseReportTable(markdown: string): ReportTable | null;
export function parseCounts(cell: string | undefined): ParsedCounts | null;
export function findReportRowBySuffix(rows: ReportTableRow[], suffix: string): ReportTableRow | undefined;
export function verifyFlowRowCounts(row: ReportTableRow, expected: ExpectedFlowCounts): string[];
export interface PrArtifactUrlContext {
  origin: string;
  repo: string;
  pullNumber: number | string;
}

export function isPrArtifactUrl(url: string | undefined, expected: PrArtifactUrlContext): boolean;
export function verifyHtmlDiff(html: string, product: string): string[];
export function verifyModifyFilterLogicArtifact(html: string): string[];
export function verifyModifyResourcesArtifact(html: string): string[];
export const FLOW_SMOKE_CHECKS: FlowSmokeCheck[];
