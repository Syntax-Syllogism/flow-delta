import { readSetting, resolveTheme, THEME_STORAGE_KEY, VIEW_STORAGE_KEY } from "./settings.ts";

const { dataset } = document.documentElement;
dataset.theme = resolveTheme(readSetting(THEME_STORAGE_KEY));
if (dataset.view) {
  const storedView = readSetting(VIEW_STORAGE_KEY);
  if (storedView === "outline" || storedView === "wireframe") dataset.view = storedView;
}
