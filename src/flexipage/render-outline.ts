import type { PropertyChange } from "../diff/deep-diff.ts";
import { browserAsset } from "../render/browser-assets.ts";
import type { FlexiPageClientData, PanelItem } from "../render/browser/flexipage.ts";
import { renderShell } from "../render/shell.ts";
import { resolveComponentChanges } from "./component-schemas.ts";
import type { ItemDiff, PageDiff, RegionDiff } from "./diff-page.ts";
import { escapeHtml, itemFacetRefs, renderItem } from "./render-helpers.ts";
import { getWireframeRollups, regionChangeId, renderWireframe } from "./render-wireframe.ts";
import { getTemplateGeometry } from "./template-geometry.ts";

export interface RenderOptions {
  template?: string;
}

export function renderOutline(diff: PageDiff, options: RenderOptions = {}): string {
  const referenced = new Set<string>();
  for (const region of diff.regions) {
    for (const item of region.items) {
      const value = item.after ?? item.before;
      if (value?.kind === "component") value.facetRefs.forEach((ref) => referenced.add(ref));
    }
  }
  const regions = new Map(diff.regions.map((region) => [region.name, region]));
  const rendered = new Set<string>();
  const renderRegion = (region: RegionDiff, facet = false): string => {
    if (rendered.has(region.name)) return "";
    rendered.add(region.name);
    const items = region.items
      .map((item) => {
        const nested = itemFacetRefs(item)
          .map((ref) => {
            const child = regions.get(ref);
            return child ? renderRegion(child, true) : "";
          })
          .join("");
        return renderItem(item) + nested;
      })
      .join("");
    return `<section class="outline-region ${facet ? "facet-region " : ""}${region.status}" data-region-status="${region.status}">
      <div class="region-head"><span class="status-badge">${region.status}</span><span>${escapeHtml(region.name)}</span></div>
      <div class="region-items">${items}</div>
    </section>`;
  };
  const content = [
    ...diff.regions.filter((region) => !referenced.has(region.name)),
    ...diff.regions.filter((region) => referenced.has(region.name)),
  ]
    .map((region) => renderRegion(region))
    .join("");
  const summary = diff.summary;
  const metaHtml = `<span class="summary-stat added">+${summary.addedComponents} components</span><span class="summary-stat deleted">−${summary.removedComponents} components</span><span class="summary-stat modified">~${summary.modifiedComponents} components</span><span class="summary-stat">+${summary.addedRegions}/−${summary.removedRegions} regions</span><span class="summary-stat">${summary.changedPageAttributes} page attributes</span>`;
  const templateChange = diff.pageChanges?.find((change) => change.path === "template");
  const bannerHtml = templateChange
    ? `<div class="banner">Template changed: ${renderInlineValue(templateChange.before)} → ${renderInlineValue(templateChange.after)}</div>`
    : "";
  const items = Object.fromEntries([
    ...diff.regions.flatMap((region) => region.items.map((item) => [item.id, enrichPanelItem(item)] as const)),
    ...diff.regions.flatMap((region) =>
      region.changes?.length
        ? [
            [
              regionChangeId(region),
              enrichPanelItem({
                id: regionChangeId(region),
                path: region.path,
                kind: "region",
                status: region.status,
                componentName:
                  region.name
                    .split(" › ")
                    .at(-1)
                    ?.match(/\(([^()]+)\)$/)?.[1] ??
                  region.name.split(" › ").at(-1) ??
                  region.name,
                changes: region.changes,
              }),
            ] as const,
          ]
        : [],
    ),
  ]);
  const rollups = getWireframeRollups(diff);
  const json = JSON.stringify({ items, rollups } satisfies FlexiPageClientData).replace(/</g, "\\u003c");
  const wireframe = renderWireframe(diff, getTemplateGeometry(options.template), rollups);
  return renderShell({
    title: diff.pageName,
    productName: "FlexiPageDelta",
    metaHtml,
    bannerHtml,
    contentHtml: content,
    wireframeHtml: wireframe ?? undefined,
    defaultView: wireframe ? "wireframe" : "outline",
    stylesHtml: browserAsset("flexipage.css"),
    clientDataHtml: `<script type="application/json" id="flexipage-artifact-data">${json}</script>`,
    clientScript: browserAsset("flexipage.ts"),
  });
}

function enrichPanelItem<T extends { componentName?: string; changes?: PropertyChange[] }>(
  item: T,
): T & Pick<PanelItem, "componentLabel" | "changeSections"> {
  if (!item.componentName || !item.changes) return item;
  const resolved = resolveComponentChanges(item.componentName, item.changes);
  return resolved ? { ...item, componentLabel: resolved.componentLabel, changeSections: resolved.sections } : item;
}

function renderInlineValue(value: unknown): string {
  return escapeHtml(value === undefined ? "(missing)" : String(value));
}
