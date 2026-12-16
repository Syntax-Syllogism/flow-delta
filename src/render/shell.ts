import { escapeHtml } from "../util/escape-html.ts";
import { browserAsset } from "./browser-assets.ts";
export { THEME_STORAGE_KEY, VIEW_STORAGE_KEY } from "./browser/settings.ts";

export interface ShellOptions {
  title: string;
  metaHtml: string;
  bannerHtml?: string;
  contentHtml: string;
  stylesHtml?: string;
  wireframeHtml?: string;
  defaultView?: "outline" | "wireframe";
  panelTitle?: string;
  panelBackHtml?: string;
  panelBadgeHtml?: string;
  panelBodyHtml?: string;
  clientScript: string;
  clientDataHtml?: string;
  productName?: string;
  showFilters?: boolean;
  mode?: "diff" | "snapshot";
  footerHtml?: string;
}

export function renderShell(options: ShellOptions): string {
  const title = escapeHtml(options.title);
  const productName = escapeHtml(options.productName ?? "FlowDelta");
  const panelTitle = escapeHtml(options.panelTitle ?? "Select a component or field");
  const panelBackHtml =
    options.panelBackHtml ?? `<button class="panel-back" id="panel-back" type="button" hidden>Back to changes</button>`;
  const panelBadgeHtml = options.panelBadgeHtml ?? `<div class="panel-badge" id="panel-badge" hidden></div>`;
  const panelBodyHtml =
    options.panelBodyHtml ??
    `<div id="panel-body" class="empty">Click a component or field row to inspect its property deltas.</div>`;
  const mode = options.mode ?? "diff";
  const view = options.wireframeHtml === undefined ? undefined : (options.defaultView ?? "outline");
  // GitHub's PR artifact preview inserts inert script tags and drops <html> attributes.
  // If that preview behavior changes, the diagram can still display without its controls.
  const previewBootstrap = escapeHtml(
    `if(!window.__fdRan){Object.assign(document.documentElement.dataset,${JSON.stringify({ mode, view })});` +
      "document.querySelectorAll('script[data-fd]').forEach(function(s){var n=document.createElement('script');n.textContent=s.textContent;s.replaceWith(n)})}",
  );
  const filtersHtml =
    options.showFilters === false
      ? ""
      : `<div class="filters" aria-label="View filters"><button class="filter-button active" data-view-mode="all">All</button><button class="filter-button" data-view-mode="after">After</button><button class="filter-button" data-view-mode="before">Before</button><button class="filter-button" data-view-mode="changes">Changes only</button></div>`;
  return `<!doctype html>
<html lang="en" data-mode="${mode}"${view === undefined ? "" : ` data-view="${view}"`}>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${title}</title>
  <script data-fd>window.__fdRan=1;${browserAsset("shell-head.ts")}</script>
  <style>${browserAsset("shell.css")}${options.stylesHtml ?? ""}</style>
</head>
<body>
  <header><div><h1>${productName} — ${title}</h1><div class="meta">${options.metaHtml}</div></div><div class="header-actions">${filtersHtml}<div class="display-controls">${options.wireframeHtml === undefined ? "" : `<div class="view-toggle" aria-label="Canvas view"><button class="view-button" data-canvas-view="outline">Outline</button><button class="view-button" data-canvas-view="wireframe">Wireframe</button></div>`}<div class="theme-toggle" aria-label="Color theme"><button class="theme-button" data-theme-choice="system">System</button><button class="theme-button" data-theme-choice="light">Light</button><button class="theme-button" data-theme-choice="dark">Dark</button></div></div></div></header>
  <main><section class="canvas">${options.bannerHtml ?? ""}<div class="view-canvas" data-view-canvas="outline">${options.contentHtml}</div>${options.wireframeHtml === undefined ? "" : `<div class="view-canvas" data-view-canvas="wireframe">${options.wireframeHtml}</div>`}</section><aside class="panel" id="detail-panel"><div class="panel-resizer" id="panel-resizer" role="separator" aria-orientation="vertical" aria-label="Resize panel"></div><div class="panel-head"><div>${panelBackHtml}<h2 id="panel-title">${panelTitle}</h2></div><button class="panel-toggle" id="panel-toggle" type="button" aria-expanded="true" aria-label="Collapse details" title="Collapse details">›</button></div>${panelBadgeHtml}${panelBodyHtml}</aside><button class="panel-reopen" id="panel-reopen" type="button">Show details</button></main>
  ${options.clientDataHtml ?? ""}
  <script data-fd>${browserAsset("shell.ts")}
${options.clientScript}</script>
  ${options.footerHtml ?? ""}
  <img alt="" hidden src="data:," onerror="${previewBootstrap}">
</body>
</html>`;
}
