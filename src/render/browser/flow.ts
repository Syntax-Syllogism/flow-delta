import type {
  FlowArtifactClientData,
  FlowArtifactClientEdge,
  FlowArtifactClientNode,
} from "../artifact-client-data.ts";
import type { LayoutEdgeGeometry, LayoutNodeGeometry } from "../layout.ts";
import { edgePath, fitViewBoxRect, measureVisibleBounds, type Bounds } from "../artifact-geometry.ts";
import { escapeHtml } from "../../util/escape-html.ts";
import type { ViewMode } from "./settings.ts";

const DATA = JSON.parse(document.getElementById("flow-artifact-data")!.textContent ?? "") as FlowArtifactClientData;

const svg = document.querySelector<SVGSVGElement>("#flow-svg")!;
const panel = document.querySelector<HTMLElement>(".panel")!;
const panelTitle = document.getElementById("panel-title")!;
const panelBadge = document.getElementById("panel-badge")!;
const panelBody = document.getElementById("panel-body")!;
const nodesById = new Map(DATA.nodes.map((node) => [node.id, node]));
const nodeElements = new Map(
  [...document.querySelectorAll<SVGGElement>(".node")].map((node) => [node.dataset.nodeId, node]),
);
const edgeElements = new Map(
  [...document.querySelectorAll<SVGPathElement>(".edge")].map((edge) => [edge.dataset.edgeId, edge]),
);
const popovers = [
  { tab: document.getElementById("flow-tab"), panel: document.getElementById("flow-popover") },
  { tab: document.getElementById("resources-tab"), panel: document.getElementById("resources-popover") },
].filter((entry): entry is { tab: HTMLElement; panel: HTMLElement } => Boolean(entry.tab && entry.panel));
function closePopovers(except?: HTMLElement) {
  for (const entry of popovers) {
    if (entry.panel === except || entry.panel.hidden) continue;
    entry.tab.setAttribute("aria-expanded", "false");
    entry.panel.hidden = true;
  }
}
const viewBox = svg.viewBox.baseVal;
let dragStart: { x: number; y: number; viewBox: { x: number; y: number } } | null = null;
let selectedNodeId: string | null = null;

function isNodeVisible(node: FlowArtifactClientNode, mode: ViewMode) {
  if (mode === "after") return node.status !== "deleted";
  if (mode === "before") return node.status !== "added";
  if (mode === "changes") return node.status !== "unchanged";
  return true;
}

function isEdgeVisible(edge: FlowArtifactClientEdge, mode: ViewMode, visibleNodeIds: Set<string>) {
  if (!visibleNodeIds.has(edge.source) || !visibleNodeIds.has(edge.target)) return false;
  if (mode === "after") return edge.status !== "deleted";
  if (mode === "before") return edge.status !== "added";
  if (mode === "changes") {
    const source = nodesById.get(edge.source);
    const target = nodesById.get(edge.target);
    return edge.status !== "unchanged" || (source?.status !== "unchanged" && target?.status !== "unchanged");
  }
  return true;
}

function updateViewBox(bounds: Bounds) {
  const box = fitViewBoxRect(bounds);
  viewBox.x = box.x;
  viewBox.y = box.y;
  viewBox.width = box.width;
  viewBox.height = box.height;
}
function clearSelection(message: string) {
  selectedNodeId = null;
  document.querySelectorAll<SVGGElement>(".node").forEach((el) => el.classList.remove("selected"));
  panel.className = "panel";
  panelTitle.textContent = "No visible nodes";
  panelBadge.textContent = "Hidden";
  panelBody.innerHTML = "<div class='empty'>" + escapeHtml(message) + "</div>";
}
const snapshotMode = document.documentElement.dataset.mode === "snapshot";
function humanizeType(type: string) {
  return type.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, (letter) => letter.toUpperCase());
}
function updatePanel(node: FlowArtifactClientNode) {
  panel.className = "panel " + node.status;
  panelTitle.textContent = node.label;
  panelBadge.textContent = snapshotMode ? humanizeType(node.type) : node.status.toUpperCase();
  panelBody.innerHTML = node.detailHtml;
}

function selectNode(id: string) {
  selectedNodeId = id;
  document.querySelectorAll<SVGGElement>(".node").forEach((el) => el.classList.remove("selected"));
  const selected = [...document.querySelectorAll<SVGGElement>(".node")].find((el) => el.dataset.nodeId === id);
  if (selected) selected.classList.add("selected");
  const node = nodesById.get(id);
  if (node) updatePanel(node);
}
function pickInitialNode(visibleNodeIds: Set<string>) {
  return snapshotMode
    ? DATA.nodes.find((node) => visibleNodeIds.has(node.id) && node.type === "start") ||
        DATA.nodes.find((node) => visibleNodeIds.has(node.id)) ||
        null
    : DATA.nodes.find((node) => visibleNodeIds.has(node.id) && node.status === "modified") ||
        DATA.nodes.find((node) => visibleNodeIds.has(node.id) && node.status !== "unchanged") ||
        DATA.nodes.find((node) => visibleNodeIds.has(node.id)) ||
        null;
}
function applyView(mode: ViewMode) {
  const layout = mode === "all" || mode === "changes" ? DATA.layouts.union : DATA.layouts[mode];
  const nodeLayout = new Map(layout.nodes.map((node) => [node.id, node]));
  const edgeLayout = new Map(layout.edges.map((edge) => [edge.id, edge]));
  const visibleNodeIds = new Set<string>();
  const visibleNodes: LayoutNodeGeometry[] = [];
  const visibleEdges: LayoutEdgeGeometry[] = [];
  DATA.nodes.forEach((node) => {
    const element = nodeElements.get(node.id);
    if (!element) return;
    if (!isNodeVisible(node, mode)) {
      element.style.display = "none";
      return;
    }
    const positioned = nodeLayout.get(node.id);
    if (!positioned) {
      element.style.display = "none";
      return;
    }
    element.style.display = "";
    element.setAttribute("transform", "translate(" + positioned.x + "," + positioned.y + ")");
    visibleNodeIds.add(node.id);
    visibleNodes.push(positioned);
  });
  DATA.edges.forEach((edge) => {
    const element = edgeElements.get(edge.id);
    if (!element) return;
    if (!isEdgeVisible(edge, mode, visibleNodeIds)) {
      element.style.display = "none";
      return;
    }
    const positioned = edgeLayout.get(edge.id);
    if (!positioned) {
      element.style.display = "none";
      return;
    }
    element.style.display = "";
    element.setAttribute("d", edgePath(positioned.sections));
    visibleEdges.push(positioned);
  });
  updateViewBox(
    measureVisibleBounds(visibleNodes, visibleEdges) || { x: 0, y: 0, width: layout.width, height: layout.height },
  );
  if (selectedNodeId && visibleNodeIds.has(selectedNodeId)) {
    const node = nodesById.get(selectedNodeId);
    if (node) updatePanel(node);
    return;
  }
  const initialNode = pickInitialNode(visibleNodeIds);
  if (initialNode) selectNode(initialNode.id);
  else clearSelection("This view has no visible nodes.");
}

document.addEventListener("flowdelta:view-mode", (event) => applyView((event as CustomEvent<ViewMode>).detail));
document.querySelectorAll<SVGGElement>(".node").forEach((node) => {
  node.addEventListener("click", (event) => {
    event.stopPropagation();
    closePopovers();
    if (node.dataset.nodeId) selectNode(node.dataset.nodeId);
  });
  node.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    closePopovers();
    if (node.dataset.nodeId) selectNode(node.dataset.nodeId);
  });
});
svg.addEventListener(
  "wheel",
  (event) => {
    event.preventDefault();
    const scale = event.deltaY < 0 ? 0.9 : 1.1,
      rect = svg.getBoundingClientRect(),
      mx = viewBox.x + (event.clientX - rect.left) * (viewBox.width / rect.width),
      my = viewBox.y + (event.clientY - rect.top) * (viewBox.height / rect.height);
    viewBox.x = mx - (mx - viewBox.x) * scale;
    viewBox.y = my - (my - viewBox.y) * scale;
    viewBox.width *= scale;
    viewBox.height *= scale;
  },
  { passive: false },
);
svg.addEventListener("pointerdown", (event) => {
  if (event.target instanceof Element && event.target.closest(".node")) return;
  dragStart = { x: event.clientX, y: event.clientY, viewBox: { x: viewBox.x, y: viewBox.y } };
  svg.setPointerCapture(event.pointerId);
});
svg.addEventListener("pointermove", (event) => {
  if (!dragStart) return;
  const rect = svg.getBoundingClientRect(),
    dx = (event.clientX - dragStart.x) * (viewBox.width / rect.width),
    dy = (event.clientY - dragStart.y) * (viewBox.height / rect.height);
  viewBox.x = dragStart.viewBox.x - dx;
  viewBox.y = dragStart.viewBox.y - dy;
});
svg.addEventListener("pointerup", () => {
  dragStart = null;
});
svg.addEventListener("pointercancel", () => {
  dragStart = null;
});
if (popovers.length > 0) {
  for (const entry of popovers) {
    entry.tab.addEventListener("click", (event) => {
      event.stopPropagation();
      const open = entry.panel.hidden;
      closePopovers(entry.panel);
      entry.tab.setAttribute("aria-expanded", open ? "true" : "false");
      entry.panel.hidden = !open;
    });
  }
  document.addEventListener("click", (event) => {
    if (!(event.target instanceof Node)) return;
    const target = event.target;
    for (const entry of popovers) {
      if (!entry.panel.hidden && !entry.panel.contains(target) && !entry.tab.contains(target)) {
        entry.tab.setAttribute("aria-expanded", "false");
        entry.panel.hidden = true;
      }
    }
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    const openEntry = popovers.find((entry) => !entry.panel.hidden);
    if (!openEntry) return;
    closePopovers();
    openEntry.tab.focus();
  });
}
applyView("all");
