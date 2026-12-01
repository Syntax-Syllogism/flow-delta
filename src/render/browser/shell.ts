import { resolveTheme, THEME_STORAGE_KEY, VIEW_STORAGE_KEY, viewModes, writeSetting } from "./settings.ts";

const filterButtons = document.querySelectorAll<HTMLButtonElement>(".filter-button");
function applyFilter(mode: string | undefined) {
  const selected = viewModes.find((value) => value === mode) ?? "all";
  for (const button of filterButtons) {
    const active = button.dataset.viewMode === selected;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  }
  document.dispatchEvent(new CustomEvent("flowdelta:view-mode", { detail: selected }));
}
for (const button of filterButtons) {
  button.addEventListener("click", () => applyFilter(button.dataset.viewMode));
}
if (filterButtons.length) applyFilter("all");

const themeButtons = document.querySelectorAll<HTMLButtonElement>(".theme-button");
function applyTheme(theme: string | undefined) {
  const selected = resolveTheme(theme);
  document.documentElement.dataset.theme = selected;
  for (const button of themeButtons) {
    button.setAttribute("aria-pressed", String(button.dataset.themeChoice === selected));
  }
}
for (const button of themeButtons) {
  button.addEventListener("click", () => {
    const theme = resolveTheme(button.dataset.themeChoice);
    applyTheme(theme);
    writeSetting(THEME_STORAGE_KEY, theme);
  });
}
applyTheme(document.documentElement.dataset.theme);

const panel = document.getElementById("detail-panel");
const toggle = document.getElementById("panel-toggle");
const reopen = document.getElementById("panel-reopen");
const resizer = document.getElementById("panel-resizer");
function setPanelCollapsed(collapsed: boolean) {
  document.body.classList.toggle("panel-collapsed", collapsed);
  toggle?.setAttribute("aria-expanded", String(!collapsed));
}
toggle?.addEventListener("click", () => setPanelCollapsed(true));
reopen?.addEventListener("click", () => setPanelCollapsed(false));

if (panel && resizer) {
  let resizeStart: { x: number; width: number } | null = null;
  resizer.addEventListener("pointerdown", (event) => {
    resizeStart = { x: event.clientX, width: panel.getBoundingClientRect().width };
    resizer.classList.add("dragging");
    resizer.setPointerCapture(event.pointerId);
    event.preventDefault();
  });
  resizer.addEventListener("pointermove", (event) => {
    if (!resizeStart) return;
    const next = resizeStart.width - (event.clientX - resizeStart.x);
    const max = Math.max(320, window.innerWidth - 360);
    document.documentElement.style.setProperty("--panel-width", `${Math.max(300, Math.min(max, next))}px`);
  });
  function endResize() {
    resizeStart = null;
    resizer?.classList.remove("dragging");
  }
  resizer.addEventListener("pointerup", endResize);
  resizer.addEventListener("pointercancel", endResize);
}

const viewButtons = document.querySelectorAll<HTMLButtonElement>(".view-button");
function applyViewMode(mode: string | undefined) {
  const selected = viewButtons.length && mode === "wireframe" ? "wireframe" : "outline";
  document.documentElement.dataset.view = selected;
  for (const button of viewButtons) {
    button.classList.toggle("active", button.dataset.canvasView === selected);
  }
}
for (const button of viewButtons) {
  button.addEventListener("click", () => {
    const mode = button.dataset.canvasView ?? "outline";
    applyViewMode(mode);
    writeSetting(VIEW_STORAGE_KEY, mode);
  });
}
applyViewMode(document.documentElement.dataset.view);
