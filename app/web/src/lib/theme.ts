export const THEME_STORAGE_KEY = "ag-workbench-theme";

export type ThemePreference = "light" | "dark";
export type ResolvedTheme = "light" | "dark";

export function normalizeThemePreference(
  raw: string | null | undefined
): ThemePreference {
  if (raw === "dark") {
    return "dark";
  }
  return "light";
}

export function resolveThemePreference(
  preference: ThemePreference
): ResolvedTheme {
  return preference === "dark" ? "dark" : "light";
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
  if (!target) return "light";
  try {
    return normalizeThemePreference(target.getItem(THEME_STORAGE_KEY));
  } catch {
    return "light";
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
    target.setItem(THEME_STORAGE_KEY, normalizeThemePreference(preference));
  } catch {
    // Ignore storage write errors in restricted environments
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
