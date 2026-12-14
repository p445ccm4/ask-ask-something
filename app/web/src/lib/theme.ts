export const THEME_STORAGE_KEY = "ag-workbench-theme";

export type ThemePreference = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";

export function normalizeThemePreference(
  raw: string | null | undefined
): ThemePreference {
  if (raw === "light" || raw === "dark") {
    return raw;
  }
  return "system";
}

export function resolveThemePreference(
  preference: ThemePreference,
  systemPrefersDark: boolean
): ResolvedTheme {
  if (preference === "light" || preference === "dark") {
    return preference;
  }
  return systemPrefersDark ? "dark" : "light";
}

export function readStoredThemePreference(
  storage?: Pick<Storage, "getItem"> | null
): ThemePreference {
  const target =
    storage !== undefined
      ? storage
      : typeof window !== "undefined"
      ? window.localStorage
      : null;
  if (!target) return "system";
  try {
    return normalizeThemePreference(target.getItem(THEME_STORAGE_KEY));
  } catch {
    return "system";
  }
}

export function writeStoredThemePreference(
  preference: ThemePreference,
  storage?: Pick<Storage, "setItem" | "removeItem"> | null
): void {
  const target =
    storage !== undefined
      ? storage
      : typeof window !== "undefined"
      ? window.localStorage
      : null;
  if (!target) return;
  try {
    if (preference === "system") {
      target.removeItem(THEME_STORAGE_KEY);
    } else {
      target.setItem(THEME_STORAGE_KEY, preference);
    }
  } catch {
    // Ignore storage write errors in restricted environments
  }
}

export function getSystemPrefersDark(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  try {
    return window.matchMedia("(prefers-color-scheme: dark)").matches;
  } catch {
    return false;
  }
}

export function applyThemeToDocument(
  resolved: ResolvedTheme,
  root?: Pick<HTMLElement, "classList" | "style"> | null
): void {
  const target =
    root !== undefined
      ? root
      : typeof document !== "undefined"
      ? document.documentElement
      : null;
  if (!target) return;
  target.classList.toggle("dark", resolved === "dark");
  target.style.colorScheme = resolved;
}
