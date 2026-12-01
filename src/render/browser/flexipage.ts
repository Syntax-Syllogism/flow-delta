import type { PropertyChange } from "../../diff/deep-diff.ts";
import type { ItemDiff } from "../../flexipage/diff-page.ts";
import type { ResolvedComponentSection } from "../../flexipage/component-schemas.ts";
import type { WireframeRollups } from "../../flexipage/render-wireframe.ts";
import { escapeHtml } from "../../util/escape-html.ts";
import type { ViewMode } from "./settings.ts";

export interface PanelItem extends Pick<
  ItemDiff,
  "path" | "status" | "componentName" | "fieldItem" | "notes" | "changes"
> {
  componentLabel?: string;
  changeSections?: ResolvedComponentSection[];
}

export interface FlexiPageClientData {
  items: Record<string, PanelItem>;
  rollups: WireframeRollups;
}

const DATA = JSON.parse(document.getElementById("flexipage-artifact-data")!.textContent ?? "") as FlexiPageClientData;

const rows = [...document.querySelectorAll<HTMLElement>(".outline-row")];
const regions = [...document.querySelectorAll<HTMLElement>("[data-region-status]")];
const panelTitle = document.getElementById("panel-title")!;
const panelBadge = document.getElementById("panel-badge")!;
const panelBody = document.getElementById("panel-body")!;
const panelBack = document.getElementById("panel-back")!;
let activeDigestRegion: string | undefined;
function changed(el: HTMLElement) {
  return el.dataset.regionStatus !== "unchanged" || el.querySelector(".outline-row:not(.unchanged)") !== null;
}
function applyView(mode: ViewMode) {
  rows.forEach((row) => {
    const status = row.dataset.status;
    row.hidden =
      mode === "after"
        ? status === "deleted"
        : mode === "before"
          ? status === "added"
          : mode === "changes"
            ? status === "unchanged"
            : false;
  });
  regions.forEach((region) => {
    const wireframeCell = region.classList.contains("wireframe-cell");
    region.hidden =
      mode === "after"
        ? region.dataset.regionStatus === "deleted"
        : mode === "before"
          ? region.dataset.regionStatus === "added"
          : mode === "changes"
            ? !wireframeCell && !changed(region)
            : false;
  });
}
document.addEventListener("flowdelta:view-mode", (event) => applyView((event as CustomEvent<ViewMode>).detail));
function text(value: unknown) {
  return value === undefined ? "(missing)" : typeof value === "object" ? JSON.stringify(value) : String(value);
}
function escape(value: unknown) {
  return escapeHtml(text(value));
}
function renderValue(before: unknown, after: unknown) {
  if (before === undefined) return '<span class="val after">' + escape(after) + "</span>";
  if (after === undefined) return '<span class="val before">' + escape(before) + "</span>";
  return (
    '<span class="val before">' +
    escape(before) +
    '</span><span class="arrow">→</span><span class="val after">' +
    escape(after) +
    "</span>"
  );
}
function renderChange(change: PropertyChange & { label?: string }) {
  return (
    '<li><span class="change-path">' +
    escape(change.label || change.path) +
    "</span>" +
    renderValue(change.before, change.after) +
    "</li>"
  );
}
function renderChanges(item: PanelItem) {
  if (!item.changeSections) return '<ul class="changes">' + (item.changes ?? []).map(renderChange).join("") + "</ul>";
  return (
    '<div class="component-change-groups">' +
    item.changeSections
      .map(
        (section) =>
          '<section class="component-change-group"><h3>' +
          escape(section.name) +
          '</h3><ul class="changes">' +
          section.changes.map(renderChange).join("") +
          "</ul></section>",
      )
      .join("") +
    "</div>"
  );
}
function selectItem(id: string | undefined, fromDigest = false) {
  const item = id ? DATA.items[id] : undefined;
  if (!item) return;
  if (!fromDigest) {
    activeDigestRegion = undefined;
    panelBack.hidden = true;
  } else {
    panelBack.hidden = false;
    panelBack.textContent = "Back to " + activeDigestRegion + " changes";
  }
  const title = item.componentLabel || item.componentName || item.fieldItem || "Item";
  panelTitle.textContent = title;
  panelBadge.hidden = false;
  panelBadge.textContent = item.status;
  panelBadge.className = "panel-badge " + item.status;
  const location = item.path ? '<div class="item-path">' + escape(item.path) + "</div>" : "";
  const notes = item.notes?.length
    ? '<ul class="item-notes">' + item.notes.map((note) => "<li>" + escape(note) + "</li>").join("") + "</ul>"
    : "";
  if (!item.changes || item.changes.length === 0) {
    if (item.status === "unchanged" && !notes) {
      panelBody.className = "empty";
      panelBody.textContent = "No property changes.";
    } else {
      panelBody.className = "empty";
      panelBody.innerHTML =
        location +
        notes +
        "<div>" +
        (item.status === "unchanged" ? "No property changes." : "No property details available.") +
        "</div>";
    }
    return;
  }
  panelBody.className = "";
  panelBody.innerHTML = location + notes + renderChanges(item);
}
function selectRow(row: HTMLElement) {
  selectItem(row.dataset.itemId);
}
function digestEntry(id: string) {
  const item = DATA.items[id];
  if (!item) return "";
  const label = item.componentLabel || item.componentName || item.fieldItem || "Item";
  return (
    '<button class="digest-entry ' +
    item.status +
    '" type="button" data-digest-item-id="' +
    escape(id) +
    '"><span class="status-badge ' +
    item.status +
    '">' +
    escape(item.status) +
    "</span><span>" +
    escape(label) +
    "</span></button>"
  );
}
function showDigest(regionName: string | undefined) {
  if (!regionName) return;
  const rollup = DATA.rollups[regionName];
  if (!rollup) return;
  document.body.classList.remove("panel-collapsed");
  document.getElementById("panel-toggle")?.setAttribute("aria-expanded", "true");
  activeDigestRegion = regionName;
  panelTitle.textContent = regionName + " changes";
  panelBadge.hidden = true;
  panelBack.hidden = true;
  panelBody.className = "";
  panelBody.innerHTML =
    '<div class="digest">' +
    rollup.groups
      .map(
        (group) =>
          '<section class="digest-group"><div class="digest-group-head"><span>' +
          escape(group.label) +
          '</span><span class="digest-group-count">' +
          group.itemIds.length +
          " " +
          (group.itemIds.length === 1 ? "change" : "changes") +
          "</span></div>" +
          group.itemIds.map(digestEntry).join("") +
          "</section>",
      )
      .join("") +
    "</div>";
  panelBody
    .querySelectorAll<HTMLElement>("[data-digest-item-id]")
    .forEach((entry) => entry.addEventListener("click", () => selectItem(entry.dataset.digestItemId, true)));
}
rows.forEach((row) => {
  row.addEventListener("click", () => selectRow(row));
  row.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      selectRow(row);
    }
  });
});
document.querySelectorAll<HTMLElement>(".wireframe-rollup").forEach((button) =>
  button.addEventListener("click", (event) => {
    event.stopPropagation();
    showDigest(button.dataset.rollupRegion);
  }),
);
panelBack.addEventListener("click", () => {
  if (activeDigestRegion) showDigest(activeDigestRegion);
});
applyView("all");
