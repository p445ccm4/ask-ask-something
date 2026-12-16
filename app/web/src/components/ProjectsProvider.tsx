"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  DEFAULT_EVAL_CONCURRENCY,
  normalizeAppSettings,
} from "@/lib/appSettings";
import { apiUrl } from "@/lib/basePath";
import {
  THEME_STORAGE_KEY,
  applyThemeToDocument,
  getSystemPrefersDark,
  readStoredThemePreference,
  resolveThemePreference,
  writeStoredThemePreference,
  type ResolvedTheme,
  type ThemePreference,
} from "@/lib/theme";
import type {
  AppSettings,
  HostAppVersionInfo,
  ProjectSummary,
} from "@/lib/types";

interface ProjectsContextValue {
  projects: ProjectSummary[];
  projectsLoading: boolean;
  projectsError: string | null;
  hostVersion: HostAppVersionInfo | null;
  reloadProjects: () => Promise<ProjectSummary[] | null>;
  themePreference: ThemePreference;
  resolvedTheme: ResolvedTheme;
  themeHydrated: boolean;
  setThemePreference: (next: ThemePreference) => void;
  evalConcurrency: number;
  appSettingsLoading: boolean;
  saveAppSettings: (patch: Partial<AppSettings>) => Promise<AppSettings>;
}

const ProjectsContext = createContext<ProjectsContextValue | null>(null);

export function ProjectsProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [projectsLoading, setProjectsLoading] = useState(true);
  const [projectsError, setProjectsError] = useState<string | null>(null);
  const [hostVersion, setHostVersion] = useState<HostAppVersionInfo | null>(
    null
  );
  const [themePreference, setThemePreferenceState] =
    useState<ThemePreference>("system");
  const [evalConcurrency, setEvalConcurrency] = useState<number>(
    DEFAULT_EVAL_CONCURRENCY
  );
  const [appSettingsLoading, setAppSettingsLoading] = useState(true);
  const [systemPrefersDark, setSystemPrefersDark] = useState(false);
  const [themeHydrated, setThemeHydrated] = useState(false);
  const hasMutatedSettingsRef = useRef(false);

  const reloadProjects = useCallback(async (): Promise<
    ProjectSummary[] | null
  > => {
    try {
      const res = await fetch(apiUrl("/api/projects"));
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setProjectsError(
          typeof data.detail === "string"
            ? data.detail
            : `Failed to load projects (${res.status})`
        );
        return null;
      }
      const data = await res.json();
      const list: ProjectSummary[] = Array.isArray(data.projects)
        ? data.projects
        : [];
      setProjects(list);
      setProjectsError(null);
      return list;
    } catch (err) {
      setProjectsError(
        err instanceof Error ? err.message : "Failed to load projects"
      );
      return null;
    } finally {
      setProjectsLoading(false);
    }
  }, []);

  useEffect(() => {
    void reloadProjects();
  }, [reloadProjects]);

  useEffect(() => {
    const controller = new AbortController();
    fetch(apiUrl("/api/health"), { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) return;
        const data = (await res.json()) as {
          host_version?: HostAppVersionInfo | null;
        };
        if (data && "host_version" in data) {
          setHostVersion(data.host_version ?? null);
        }
      })
      .catch(() => {
        // Ignore transient health errors; UI build version remains visible
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const initialPref = readStoredThemePreference();
    const initialSystemDark = getSystemPrefersDark();
    setThemePreferenceState(initialPref);
    setSystemPrefersDark(initialSystemDark);
    setThemeHydrated(true);
    applyThemeToDocument(resolveThemePreference(initialPref, initialSystemDark));

    const mediaQuery =
      typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-color-scheme: dark)")
        : null;
    const handleMediaChange = (e: MediaQueryListEvent) => {
      setSystemPrefersDark(e.matches);
    };
    mediaQuery?.addEventListener?.("change", handleMediaChange);

    const handleStorage = (e: StorageEvent) => {
      if (e.key === null || e.key === THEME_STORAGE_KEY) {
        setThemePreferenceState(readStoredThemePreference());
      }
    };
    window.addEventListener("storage", handleStorage);

    const settingsController = new AbortController();
    fetch(apiUrl("/api/settings"), { signal: settingsController.signal })
      .then(async (res) => {
        if (!res.ok) return;
        const data = await res.json();
        if (settingsController.signal.aborted || hasMutatedSettingsRef.current) {
          return;
        }
        const normalized = normalizeAppSettings(data);
        setEvalConcurrency(normalized.eval_concurrency);
        setThemePreferenceState(normalized.theme);
        writeStoredThemePreference(normalized.theme);
        applyThemeToDocument(
          resolveThemePreference(normalized.theme, getSystemPrefersDark())
        );
      })
      .catch(() => {
        // Fall back gracefully to localStorage theme & default concurrency if offline
      })
      .finally(() => {
        if (!settingsController.signal.aborted) {
          setAppSettingsLoading(false);
        }
      });

    return () => {
      settingsController.abort();
      mediaQuery?.removeEventListener?.("change", handleMediaChange);
      window.removeEventListener("storage", handleStorage);
    };
  }, []);

  const resolvedTheme = resolveThemePreference(
    themePreference,
    systemPrefersDark
  );

  useEffect(() => {
    if (!themeHydrated) return;
    applyThemeToDocument(resolvedTheme);
  }, [themeHydrated, resolvedTheme]);

  const setThemePreference = useCallback((next: ThemePreference) => {
    hasMutatedSettingsRef.current = true;
    setThemePreferenceState(next);
    writeStoredThemePreference(next);
    applyThemeToDocument(
      resolveThemePreference(next, getSystemPrefersDark())
    );
    void fetch(apiUrl("/api/settings"), {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ theme: next }),
    }).catch(() => {
      // Local preference already applied; ignore transient API failure
    });
  }, []);

  const saveAppSettings = useCallback(
    async (patch: Partial<AppSettings>): Promise<AppSettings> => {
      hasMutatedSettingsRef.current = true;
      const res = await fetch(apiUrl("/api/settings"), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg =
          typeof data?.detail === "string"
            ? data.detail
            : `Failed to save settings (${res.status})`;
        throw new Error(msg);
      }
      const saved = normalizeAppSettings(data);
      setEvalConcurrency(saved.eval_concurrency);
      setThemePreferenceState(saved.theme);
      writeStoredThemePreference(saved.theme);
      applyThemeToDocument(
        resolveThemePreference(saved.theme, getSystemPrefersDark())
      );
      return saved;
    },
    []
  );

  return (
    <ProjectsContext.Provider
      value={{
        projects,
        projectsLoading,
        projectsError,
        hostVersion,
        reloadProjects,
        themePreference,
        resolvedTheme,
        themeHydrated,
        setThemePreference,
        evalConcurrency,
        appSettingsLoading,
        saveAppSettings,
      }}
    >
      {children}
    </ProjectsContext.Provider>
  );
}

export function useProjects(): ProjectsContextValue {
  const ctx = useContext(ProjectsContext);
  if (!ctx) {
    throw new Error("useProjects must be used within a ProjectsProvider");
  }
  return ctx;
}

export function useOptionalProjects(): ProjectsContextValue | null {
  return useContext(ProjectsContext);
}
