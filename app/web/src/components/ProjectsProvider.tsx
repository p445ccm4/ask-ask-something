"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
} from "react";
import { apiUrl } from "@/lib/basePath";
import type { HostAppVersionInfo, ProjectSummary } from "@/lib/types";

interface ProjectsContextValue {
  projects: ProjectSummary[];
  projectsLoading: boolean;
  projectsError: string | null;
  hostVersion: HostAppVersionInfo | null;
  reloadProjects: () => Promise<ProjectSummary[] | null>;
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

  return (
    <ProjectsContext.Provider
      value={{
        projects,
        projectsLoading,
        projectsError,
        hostVersion,
        reloadProjects,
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
