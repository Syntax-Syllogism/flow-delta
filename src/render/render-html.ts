import { escapeHtml } from "../util/escape-html.ts";
import { browserAsset } from "./browser-assets.ts";
import { edgePath, fitViewBoxRect } from "./artifact-geometry.ts";
import type { NodeType } from "../model/graph-model.ts";
import { NODE_TYPE_LABELS } from "../model/node-summary.ts";
import type { LayoutedFlow } from "./layout.ts";
import { buildFlowArtifactClientData } from "./artifact-client-data.ts";
import { nodeCaption, nodeDisplayLabel } from "./node-caption.ts";
import { humanizePath } from "./snapshot-panel.ts";
import { renderShell, THEME_STORAGE_KEY } from "./shell.ts";

export { THEME_STORAGE_KEY };

export function renderHtml(layout: LayoutedFlow): string {
  const snapshotMode = layout.diff.mode === "snapshot";
  const data = buildFlowArtifactClientData(layout);
  const json = JSON.stringify(data).replace(/</g, "\\u003c");
  const s = layout.diff.summary;
  const stat = (n: number, kind: string, word: string) =>
    `<span class="stat ${kind}${n === 0 ? " zero" : ""}">${n} ${word}</span>`;
  const edgeStat =
    s.addedEdges + s.removedEdges > 0
      ? `<span class="sep">·</span><span class="stat edges">+${s.addedEdges}/−${s.removedEdges} edges</span>`
      : "";
  const resourceStat =
    s.addedResources + s.removedResources + s.modifiedResources > 0
      ? `<span class="sep">·</span><span class="stat resources">+${s.addedResources}/−${s.removedResources}/~${s.modifiedResources} resources</span>`
      : "";
  const metaHtml = snapshotMode
    ? renderSnapshotMeta(layout)
    : `${stat(s.addedNodes, "added", "added")}<span class="sep">·</span>` +
      `${stat(s.removedNodes, "deleted", "deleted")}<span class="sep">·</span>` +
      `${stat(s.modifiedNodes, "modified", "modified")}${edgeStat}${resourceStat}` +
      `<div class="legend"><span class="added">Added</span><span class="deleted">Deleted</span><span class="modified">Modified</span><span class="unchanged">Unchanged</span></div>`;
  const { x, y, width, height } = fitViewBoxRect({ x: 0, y: 0, width: layout.width, height: layout.height });
  const viewBox = `${x} ${y} ${width} ${height}`;
  const flowBannerHtml = snapshotMode
    ? renderSnapshotFacts(layout.diff.snapshotMeta)
    : renderDiffBanners(layout.diff.flowChanges, layout.diff.resourceChanges);
  const svgAccessibleName = snapshotMode ? "Flow snapshot" : "Flow diff";
  const contentHtml = `<svg id="flow-svg" viewBox="${viewBox}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="${svgAccessibleName}">
    <defs>
      <marker id="arrow-normal" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto" markerUnits="userSpaceOnUse"><path d="M0,0 L8,4 L0,8 Z"></path></marker>
      <marker id="arrow-fault" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto" markerUnits="userSpaceOnUse"><path d="M0,0 L8,4 L0,8 Z"></path></marker>
      <marker id="arrow-added" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto" markerUnits="userSpaceOnUse"><path d="M0,0 L8,4 L0,8 Z"></path></marker>
      <marker id="arrow-deleted" markerWidth="8" height="8" refX="7" refY="4" orient="auto" markerUnits="userSpaceOnUse"><path d="M0,0 L8,4 L0,8 Z"></path></marker>
    </defs>
    <g id="viewport">${layout.edges.map(renderEdge).join("")}${layout.nodes.map((node) => renderNode(node, snapshotMode)).join("")}</g>
  </svg>`;
  return renderShell({
    title: layout.diff.flowName,
    metaHtml,
    bannerHtml: flowBannerHtml,
    contentHtml,
    stylesHtml: browserAsset("flow.css"),
    clientDataHtml: `<script type="application/json" id="flow-artifact-data">${json}</script>`,
    mode: snapshotMode ? "snapshot" : "diff",
    showFilters: !snapshotMode,
    footerHtml: snapshotMode ? renderProvenanceFooter(layout.diff.snapshotMeta) : undefined,
    panelTitle: "Select a node",
    panelBackHtml: "",
    panelBadgeHtml: `<div id="panel-badge" class="panel-badge">No selection</div>`,
    panelBodyHtml: `<div id="panel-body">Click a node to inspect its properties.</div>`,
    clientScript: browserAsset("flow.ts"),
  });
}

const SNAPSHOT_TYPE_GROUPS = [
  { key: "start", label: "Start", types: ["start"] },
  { key: "end", label: "End", types: ["end"] },
  { key: "screen", label: "Screens", types: ["screen"] },
  { key: "decision", label: "Decisions", types: ["decision"] },
  {
    key: "record",
    label: "Record operations",
    types: ["recordLookup", "recordCreate", "recordUpdate", "recordDelete"],
  },
  { key: "loop", label: "Loops", types: ["loop"] },
  { key: "subflow", label: "Subflows", types: ["subflow"] },
  {
    key: "assignment",
    label: "Assignments and collections",
    types: ["assignment", "transform", "collectionProcessor"],
  },
  { key: "action", label: "Actions and errors", types: ["actionCall", "apexPluginCall", "customError"] },
  { key: "wait", label: "Waits", types: ["wait"] },
  {
    key: "other",
    label: "Other",
    types: ["step", "orchestratedStage", "recordRollback", "unknown"],
  },
] as const;

function renderSnapshotMeta(layout: LayoutedFlow): string {
  const counts = new Map<string, number>();
  for (const node of layout.diff.nodes) counts.set(node.type, (counts.get(node.type) ?? 0) + 1);
  const inventory = [
    `<span class="stat">${layout.diff.nodes.length} ${layout.diff.nodes.length === 1 ? "element" : "elements"}</span>`,
    ...SNAPSHOT_TYPE_GROUPS.map((group) => ({
      ...group,
      count: group.types.reduce((sum, type) => sum + (counts.get(type) ?? 0), 0),
    }))
      .filter((group) => group.count > 0)
      .map((group) => `<span class="stat">${group.count} ${escapeHtml(group.label.toLowerCase())}</span>`),
    `<span class="stat">${layout.diff.edges.length} ${layout.diff.edges.length === 1 ? "connector" : "connectors"}</span>`,
  ].join(`<span class="sep">·</span>`);
  const legend = SNAPSHOT_TYPE_GROUPS.map((group) => ({
    ...group,
    count: group.types.reduce((sum, type) => sum + (counts.get(type) ?? 0), 0),
  }))
    .filter((group) => group.count > 0)
    .map(
      (group) =>
        `<span class="type-${group.key}"><span class="snapshot-type-swatch"></span>${escapeHtml(group.label)}</span>`,
    )
    .join("");
  return `<div class="snapshot-inventory">${inventory}</div><div class="snapshot-type-legend">${legend}</div>`;
}

function renderSnapshotFacts(meta: LayoutedFlow["diff"]["snapshotMeta"]): string {
  if (!meta) return "";
  const facts = [
    ["Label", meta.label],
    ["Status", meta.status],
    ["Process type", meta.processType],
    ["API version", meta.apiVersion],
    ["Run in mode", meta.runInMode],
  ].filter((fact): fact is [string, string] => fact[1] !== undefined && fact[1] !== "");
  return `<div class="canvas-overlay"><div class="canvas-tabs"><button type="button" id="flow-tab" class="flow-tab snapshot" aria-expanded="false" aria-controls="flow-popover"><span class="flow-tab-dot"></span>Flow facts<span class="flow-tab-chev">▾</span></button></div><div id="flow-popover" class="flow-popover" role="region" aria-label="Flow facts" hidden><div class="flow-popover-head">Flow facts</div><div class="flow-popover-body"><div class="flow-banner-list">${facts.map(([label, value]) => `<div class="flow-change-row"><div class="flow-change-label">${escapeHtml(label)}</div><div class="flow-change-value">${escapeHtml(value)}</div></div>`).join("")}</div></div></div></div>`;
}

function renderProvenanceFooter(meta: LayoutedFlow["diff"]["snapshotMeta"]): string {
  if (!meta) return "";
  const version = meta.versionNumber === undefined ? "" : ` · Version ${meta.versionNumber}`;
  return `<footer class="provenance">${escapeHtml(meta.flowName ?? meta.label)}${version} · ${escapeHtml(meta.source)} · Generated ${escapeHtml(meta.generatedAt)} · FlowDelta ${escapeHtml(meta.toolVersion)}</footer>`;
}

function renderDiffBanners(
  flowChanges: LayoutedFlow["diff"]["flowChanges"],
  resourceChanges: LayoutedFlow["diff"]["resourceChanges"],
): string {
  const flowBanner = renderFlowBanner(flowChanges);
  const resourcesBanner = renderResourcesBanner(resourceChanges);
  if (!flowBanner && !resourcesBanner) return "";
  const tabs = [flowBanner?.tab, resourcesBanner?.tab].filter(Boolean).join("");
  const popovers = [flowBanner?.popover, resourcesBanner?.popover].filter(Boolean).join("");
  return `<div class="canvas-overlay"><div class="canvas-tabs">${tabs}</div>${popovers}</div>`;
}

function renderFlowBanner(changes: LayoutedFlow["diff"]["flowChanges"]): { tab: string; popover: string } | null {
  if (!changes || changes.length === 0) return null;
  const statusChange = changes.find((change) => change.path === "status");
  const kind = statusChange ? getStatusKind(statusChange.before, statusChange.after) : "neutral";
  const callout = statusChange ? renderStatusCallout(statusChange.before, statusChange.after, kind) : "";
  const count = changes.length;
  const tabLabel =
    statusChange && kind !== "neutral"
      ? `${kind === "deactivated" ? "Deactivated" : "Activated"}${count > 1 ? ` · ${count} changes` : ""}`
      : `${count} flow-level ${count === 1 ? "change" : "changes"}`;
  return {
    tab: `<button type="button" id="flow-tab" class="flow-tab ${kind}" aria-expanded="false" aria-controls="flow-popover"><span class="flow-tab-dot"></span>${escapeHtml(tabLabel)}<span class="flow-tab-chev">▾</span></button>`,
    popover: `<div id="flow-popover" class="flow-popover" role="region" aria-label="Flow-level changes" hidden><div class="flow-popover-head">Flow-level changes</div><div class="flow-popover-body">${callout}<div class="flow-banner-list">${changes.map((change) => `<div class="flow-change-row"><div class="flow-change-label">${escapeHtml(humanizePath(change.path))}</div><div class="flow-change-value">${renderValueDelta(change.before, change.after)}</div></div>`).join("")}</div></div></div>`,
  };
}

function renderResourcesBanner(
  resources: LayoutedFlow["diff"]["resourceChanges"],
): { tab: string; popover: string } | null {
  if (!resources || resources.length === 0) return null;
  const count = resources.length;
  const statusLabel = { added: "Added", deleted: "Deleted", modified: "Modified" } as const;
  const statusClass = { added: "added", deleted: "removed", modified: "modified" } as const;
  const entriesHtml = resources
    .map((resource) => {
      let rows = "";
      if (resource.status === "modified") {
        rows = (resource.changes ?? [])
          .map(
            (change) =>
              `<div class="flow-change-row"><div class="flow-change-label">${escapeHtml(humanizePath(change.path))}</div><div class="flow-change-value">${renderValueDelta(change.before, change.after)}</div></div>`,
          )
          .join("");
      } else {
        const snapshot = resource.status === "added" ? resource.after : resource.before;
        const valClass = resource.status === "added" ? "ins" : "del";
        rows = Object.entries(snapshot ?? {})
          .sort(([left], [right]) => left.localeCompare(right))
          .map(
            ([key, value]) =>
              `<div class="flow-change-row"><div class="flow-change-label">${escapeHtml(humanizePath(key))}</div><div class="flow-change-value"><span class="val ${valClass}">${escapeHtml(formatValue(value))}</span></div></div>`,
          )
          .join("");
      }
      return `<div class="resource-entry ${resource.status}"><div class="resource-entry-head"><span class="change-kind ${statusClass[resource.status]}">${statusLabel[resource.status]}</span><span class="resource-kind">${escapeHtml(resource.kind)}</span><span class="resource-name">${escapeHtml(resource.name)}</span></div><div class="flow-banner-list">${rows}</div></div>`;
    })
    .join("");
  return {
    tab: `<button type="button" id="resources-tab" class="flow-tab resources" aria-expanded="false" aria-controls="resources-popover"><span class="flow-tab-dot"></span>Resources (${count})<span class="flow-tab-chev">▾</span></button>`,
    popover: `<div id="resources-popover" class="flow-popover resources-popover" role="region" aria-label="Resource changes" hidden><div class="flow-popover-head">Resource changes</div><div class="flow-popover-body">${entriesHtml}</div></div>`,
  };
}

function getStatusKind(before: unknown, after: unknown): "deactivated" | "activated" | "neutral" {
  const beforeText = String(before),
    afterText = String(after);
  if (beforeText === "Active" && afterText !== "Active") return "deactivated";
  if (beforeText !== "Active" && afterText === "Active") return "activated";
  return "neutral";
}
function renderStatusCallout(before: unknown, after: unknown, kind: "deactivated" | "activated" | "neutral"): string {
  const beforeText = String(before),
    afterText = String(after);
  if (kind === "deactivated")
    return `<div class="flow-banner-callout deactivated">Deactivated (${escapeHtml(beforeText)} -> ${escapeHtml(afterText)})</div>`;
  if (kind === "activated")
    return `<div class="flow-banner-callout activated">Activated (${escapeHtml(beforeText)} -> ${escapeHtml(afterText)})</div>`;
  return `<div class="flow-banner-callout neutral">Status: ${escapeHtml(beforeText)} -> ${escapeHtml(afterText)}</div>`;
}
function renderValueDelta(before: unknown, after: unknown): string {
  if (before === undefined) return `<span class="val ins">${escapeHtml(formatValue(after))}</span>`;
  if (after === undefined) return `<span class="val del">${escapeHtml(formatValue(before))}</span>`;
  return `<span class="val del">${escapeHtml(formatValue(before))}</span><span class="arrow">-></span><span class="val ins">${escapeHtml(formatValue(after))}</span>`;
}
function formatValue(value: unknown): string {
  if (value === undefined) return "(missing)";
  if (value !== null && typeof value === "object") return JSON.stringify(value, null, 2);
  return String(value);
}
function renderEdge(edge: LayoutedFlow["edges"][number]): string {
  const d = edgePath(edge.sections);
  if (!d) return "";
  return `<path class="edge ${edge.kind} ${edge.status}" d="${d}" data-edge-id="${escapeHtml(edge.id)}"></path>`;
}
export const CARD_GLYPHS: Record<NodeType, string> = {
  start: '<path d="M5 3L13 8L5 13Z" class="solid"/>',
  end: '<rect x="4" y="4" width="8" height="8" rx="1.5" class="solid"/>',
  decision: '<path d="M8 1.5L14.5 8L8 14.5L1.5 8Z"/>',
  assignment: '<path d="M3.5 6h9M3.5 10h9"/>',
  loop: '<path d="M12.5 8a4.5 4.5 0 1 1-1.3-3.2"/><path d="M11.5 1.8v3h-3"/>',
  recordLookup: '<circle cx="7" cy="7" r="4.3"/><path d="M10.2 10.2L14 14"/>',
  recordUpdate: '<path d="M2.5 13.5l.8-3.3 7.4-7.4 2.5 2.5-7.4 7.4z"/>',
  recordCreate: '<rect x="2" y="2" width="12" height="12" rx="2"/><path d="M8 5v6M5 8h6"/>',
  recordDelete: '<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.7 9h5.6l.7-9"/>',
  screen: '<rect x="1.5" y="2.5" width="13" height="11" rx="1.5"/><path d="M1.5 5.5h13"/>',
  actionCall: '<path d="M9.5 1.5L3.5 9h4l-1 5.5 6-7.5h-4z" class="solid"/>',
  apexPluginCall: '<path d="M9.5 1.5L3.5 9h4l-1 5.5 6-7.5h-4z" class="solid"/>',
  subflow: '<rect x="1.5" y="1.5" width="8" height="8" rx="1.5"/><rect x="6.5" y="6.5" width="8" height="8" rx="1.5"/>',
  collectionProcessor: '<path d="M2 4h12M4 8h8M6 12h4"/>',
  wait: '<circle cx="8" cy="8" r="6"/><path d="M8 4.5V8l2.5 1.5"/>',
  customError: '<circle cx="8" cy="8" r="6"/><path d="M8 4.5v4.5M8 11.2v.3"/>',
  step: '<path d="M2 12h4V8h4V4h4"/>',
  orchestratedStage: '<path d="M2 4h12M2 8h8M2 12h10"/>',
  transform: '<path d="M2 5h12l-3-3M14 11H2l3 3"/>',
  recordRollback: '<path d="M2 7l4-4M2 7l4 4M2 7h7a4 4 0 0 1 0 8"/>',
  unknown: '<circle cx="8" cy="8" r="5.5"/>',
};

export const CARD_TYPE_TOKENS: Record<NodeType, string> = {
  start: "start",
  end: "end",
  assignment: "assignment",
  decision: "decision",
  loop: "loop",
  recordLookup: "record",
  recordCreate: "record",
  recordUpdate: "record",
  recordDelete: "record",
  screen: "screen",
  subflow: "subflow",
  actionCall: "action",
  apexPluginCall: "action",
  wait: "wait",
  step: "neutral",
  orchestratedStage: "neutral",
  transform: "assignment",
  collectionProcessor: "assignment",
  customError: "action",
  recordRollback: "neutral",
  unknown: "neutral",
};

function renderNode(node: LayoutedFlow["nodes"][number], snapshot: boolean): string {
  const { width, height, type, status } = node;
  const label = nodeDisplayLabel(node);
  const caption = nodeCaption(node);
  const showBadge = !snapshot && (status === "added" || status === "modified" || status === "deleted");
  const compact = type === "end";
  const terminal = compact || type === "start";
  const mono = snapshot ? "" : " mono";
  const token = CARD_TYPE_TOKENS[type] ?? "neutral";
  const typeLabel = NODE_TYPE_LABELS[type];
  const title = [`${typeLabel}: ${label}`, caption, snapshot ? "" : status.toUpperCase()].filter(Boolean).join("\n");
  const tileSize = compact ? 26 : 34;
  const tileY = (height - tileSize) / 2;
  const glyphInset = (tileSize - 16) / 2;
  const textX = compact ? 46 : 58;
  const textWidth = width - textX - 12;
  return (
    `<g class="node ${status} type-${type}" role="button" tabindex="0" data-node-id="${escapeHtml(node.id)}" transform="translate(${node.x},${node.y})" style="--tok:var(--type-${token});--tok-fill:var(--type-${token}-fill)">` +
    `<title>${escapeHtml(title)}</title>` +
    `<rect class="card-body" width="${width}" height="${height}" rx="${terminal ? height / 2 : 10}"></rect>` +
    `<rect class="card-tile${mono}" x="12" y="${tileY}" width="${tileSize}" height="${tileSize}" rx="${terminal ? tileSize / 2 : 8}"></rect>` +
    `<g class="card-glyph${mono}" aria-hidden="true" transform="translate(${12 + glyphInset},${tileY + glyphInset})">${CARD_GLYPHS[type] ?? CARD_GLYPHS.unknown}</g>` +
    `<text class="card-label" x="${textX}" y="${compact ? 19 : 27}">${escapeHtml(clipText(label, textWidth, 7.1))}</text>` +
    `<text class="card-cap" x="${textX}" y="${compact ? 34 : 45}">${escapeHtml(clipText(caption, textWidth, 6))}</text>` +
    (showBadge ? renderCardBadge(status, width) : "") +
    "</g>"
  );
}

function renderCardBadge(status: string, width: number): string {
  const label = status.toUpperCase();
  const badgeWidth = Math.round(label.length * 6.4 + 14);
  return (
    `<g class="card-badge ${status}" transform="translate(${width - badgeWidth - 10},-9)">` +
    `<rect width="${badgeWidth}" height="18" rx="9"></rect>` +
    `<text x="${badgeWidth / 2}" y="12.5" text-anchor="middle">${label}</text></g>`
  );
}

function clipText(value: string, width: number, average: number): string {
  const characters = Array.from(value.replace(/\s+/g, " ").trim());
  const widths = characters.map((character) => (/[MW@%\u2e80-\u{10ffff}]/u.test(character) ? average * 1.8 : average));
  if (widths.reduce((total, size) => total + size, 0) <= width) return characters.join("");
  let remaining = width - average * 1.8;
  let end = 0;
  while (end < widths.length && remaining >= widths[end]) {
    remaining -= widths[end];
    end += 1;
  }
  return characters.slice(0, end).join("") + "…";
}
