"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
} from "react";
import { apiUrl } from "@/lib/basePath";
import type { ProjectSummary } from "@/lib/types";

interface ProjectsContextValue {
  projects: ProjectSummary[];
  projectsLoading: boolean;
  projectsError: string | null;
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

  return (
    <ProjectsContext.Provider
      value={{ projects, projectsLoading, projectsError, reloadProjects }}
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
