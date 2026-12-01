export const THEME_STORAGE_KEY = "flow-delta-theme";
export const VIEW_STORAGE_KEY = "flow-delta-view";

export const themes = ["system", "light", "dark"] as const;
export type Theme = (typeof themes)[number];

export const viewModes = ["all", "after", "before", "changes"] as const;
export type ViewMode = (typeof viewModes)[number];

export function readSetting(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeSetting(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // The artifact can still be used with storage disabled.
  }
}

export function resolveTheme(value: string | null | undefined): Theme {
  return themes.find((theme) => theme === value) ?? "system";
}
