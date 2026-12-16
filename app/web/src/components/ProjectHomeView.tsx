"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import {
  AlertTriangle,
  ExternalLink,
  FlaskConical,
  FolderGit2,
  FolderPlus,
  GitBranch,
  Loader2,
  RefreshCw,
  Search,
  Settings2,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { clearWorkspaceSessionStorage } from "@ag-workbench/utils/workbenchStorage";
import { useProjects } from "@/components/ProjectsProvider";
import {
  deleteProjectById,
  saveProjectAndSyncSuites,
} from "@/lib/projectConfigClient";
import {
  getProjectPrimaryEndpoint,
  getRepoEnvs,
  projectMatchesQuery,
} from "@/lib/projectEnvConfig";
import {
  getNewProjectHref,
  getProjectHref,
  readStoredProjectId,
  writeStoredProjectId,
} from "@/lib/projectSelection";
import type { ProjectSummary } from "@/lib/types";

const ProjectConfigModal = dynamic(
  () =>
    import("@/components/ProjectConfigModal").then(
      (mod) => mod.ProjectConfigModal
    ),
  { ssr: false }
);

function isPlainLeftClick(e: React.MouseEvent<HTMLAnchorElement>): boolean {
  return (
    !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0
  );
}

export function ProjectHomeView() {
  const { projects, projectsLoading, projectsError, reloadProjects } =
    useProjects();

  const [search, setSearch] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [editingProject, setEditingProject] = useState<ProjectSummary | null>(
    null
  );

  const filteredProjects = useMemo(() => {
    return projects.filter((p) => projectMatchesQuery(p, search));
  }, [projects, search]);

  const handleDeleteProject = async (projectId: string) => {
    if (deletingId) return;
    setDeletingId(projectId);
    setActionError(null);
    try {
      await deleteProjectById(projectId);
      clearWorkspaceSessionStorage(projectId);
      if (readStoredProjectId() === projectId) {
        writeStoredProjectId("");
      }
      setConfirmDeleteId(null);
      await reloadProjects();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setDeletingId(null);
    }
  };

  if (projectsLoading) {
    return (
      <div
        aria-busy="true"
        className="flex-1 overflow-y-auto px-4 py-8 sm:px-6"
      >
        <span className="sr-only" role="status">
          Loading projects...
        </span>
        <div aria-hidden="true" className="mx-auto max-w-5xl space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-2">
              <div className="skeleton skeleton-title w-40" />
              <div className="skeleton skeleton-text w-72" />
            </div>
            <div className="skeleton skeleton-control w-36 rounded-lg" />
          </div>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
            {Array.from({ length: 3 }).map((_, idx) => (
              <div key={idx} className="card space-y-4">
                <div className="flex items-start justify-between gap-2">
                  <div className="space-y-2">
                    <div className="skeleton skeleton-title w-32" />
                    <div className="skeleton skeleton-text w-24" />
                  </div>
                  <div className="skeleton size-8 rounded-lg" />
                </div>
                <div className="space-y-2">
                  <div className="skeleton skeleton-text w-full" />
                  <div className="skeleton skeleton-text w-2/3" />
                </div>
                <div className="flex gap-2 pt-1">
                  <div className="skeleton h-6 w-14" />
                  <div className="skeleton h-6 w-14" />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  if (projectsError && projects.length === 0) {
    return (
      <div className="flex flex-1 items-center justify-center p-6">
        <div className="card w-full max-w-md space-y-4 text-center">
          <div className="mx-auto flex size-11 items-center justify-center rounded-xl bg-bea-coral/25 text-solar-red">
            <AlertTriangle className="size-5 shrink-0" aria-hidden="true" />
          </div>
          <div>
            <h1 className="text-section-title">Unable to load projects</h1>
            <p className="mt-1 text-xs text-bea-text-secondary">
              {projectsError}
            </p>
          </div>
          <div className="flex justify-center gap-2">
            <button
              type="button"
              onClick={() => void reloadProjects()}
              className="btn btn-sm btn-secondary"
            >
              <RefreshCw className="size-3.5 shrink-0" aria-hidden="true" />
              <span>Retry</span>
            </button>
            <Link href={getNewProjectHref()} className="btn btn-sm btn-solar">
              <FolderPlus className="size-3.5 shrink-0" aria-hidden="true" />
              <span>New Project</span>
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (projects.length === 0) {
    return (
      <div className="flex flex-1 items-center justify-center overflow-y-auto p-6">
        <div className="card w-full max-w-xl space-y-5 p-8 text-center">
          <div className="white-on-solar mx-auto flex size-12 items-center justify-center rounded-2xl shadow-sm">
            <Sparkles className="size-6 shrink-0" aria-hidden="true" />
          </div>
          <div className="space-y-1.5">
            <h1 className="text-page-title">
              Create Your First AskAsk* Project
            </h1>
            <p className="text-muted mx-auto max-w-md">
              Register one or more environment repositories (SBX, DEV, UAT,
              PROD) to run concurrent multi-turn Evals, compare environments, and
              debug with the Maintainer Agent.
            </p>
          </div>

          <div className="grid grid-cols-1 gap-2.5 text-left sm:grid-cols-3">
            <div className="rounded-xl border border-bea-border bg-bea-surface-subtle p-3">
              <div className="flex items-center gap-1.5 text-xs font-bold text-bea-text-strong">
                <FolderGit2
                  className="size-3.5 shrink-0 text-solar-red"
                  aria-hidden="true"
                />
                <span>1. Map Repos</span>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-bea-text-secondary">
                Link local agent directories per environment without writing
                test artifacts into target repos.
              </p>
            </div>
            <div className="rounded-xl border border-bea-border bg-bea-surface-subtle p-3">
              <div className="flex items-center gap-1.5 text-xs font-bold text-bea-text-strong">
                <FlaskConical
                  className="size-3.5 shrink-0 text-bea-teal"
                  aria-hidden="true"
                />
                <span>2. Run N-Run Evals</span>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-bea-text-secondary">
                Import .xlsx suites into SQLite and measure Mean ± StdDev,
                Pass@N, and Pass^N.
              </p>
            </div>
            <div className="rounded-xl border border-bea-border bg-bea-surface-subtle p-3">
              <div className="flex items-center gap-1.5 text-xs font-bold text-bea-text-strong">
                <GitBranch
                  className="size-3.5 shrink-0 text-solar-orange"
                  aria-hidden="true"
                />
                <span>3. Fix &amp; Promote</span>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-bea-text-secondary">
                Inspect failing turns with the AI Maintainer, verify full
                regressions, and promote safely.
              </p>
            </div>
          </div>

          <div className="pt-1">
            <Link href={getNewProjectHref()} className="btn btn-solar">
              <FolderPlus className="size-4 shrink-0" aria-hidden="true" />
              <span>Create New Project</span>
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <main className="min-h-0 flex-1 overflow-y-auto p-6">
      <div className="mx-auto w-full max-w-4xl space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-page-title">All Projects</h1>
            <p className="hint-text mt-0.5">
              Choose a project workspace to open, or open multiple projects in
              separate browser tabs.
            </p>
          </div>

          {projects.length > 3 && (
            <div className="relative">
              <Search
                className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 shrink-0 -translate-y-1/2 text-bea-text-secondary"
                aria-hidden="true"
              />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter projects..."
                aria-label="Filter projects"
                className="input input-sm w-52 pr-7 pl-8"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch("")}
                  aria-label="Clear filter"
                  className="btn btn-sm btn-icon btn-ghost absolute top-1/2 right-1 h-6 min-h-0 w-6 -translate-y-1/2"
                >
                  <X className="size-3.5 shrink-0" aria-hidden="true" />
                </button>
              )}
            </div>
          )}
        </div>

        {(actionError || projectsError) && (
          <div className="alert alert-danger text-xs">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <span>{actionError || projectsError}</span>
          </div>
        )}

        {filteredProjects.length === 0 ? (
          <div className="card border-dashed py-10 text-center text-xs text-bea-text-secondary">
            No projects match &ldquo;{search}&rdquo;.
          </div>
        ) : (
          <div className="space-y-3">
            {filteredProjects.map((proj) => {
              const defaultHref = getProjectHref(proj.id, {
                env: proj.active_env,
              });
              const isConfirming = confirmDeleteId === proj.id;
              const isDeleting = deletingId === proj.id;
              const hasAnyRepo = getRepoEnvs(proj).length > 0;
              const primaryEndpoint = getProjectPrimaryEndpoint(proj);
              const subtitle = proj.path || primaryEndpoint;

              return (
                <div
                  key={proj.id}
                  className="group card flex flex-col gap-3 p-4 transition hover:border-solar-orange/60"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <Link
                          href={defaultHref}
                          onClick={(e) => {
                            if (isPlainLeftClick(e)) {
                              writeStoredProjectId(proj.id);
                            }
                          }}
                          className="inline-flex items-center gap-2 rounded-sm text-base font-bold text-bea-text-strong hover:text-solar-red focus:outline-none focus-visible:ring-2 focus-visible:ring-solar-red"
                        >
                          <FolderGit2
                            className="size-4 shrink-0 text-solar-red-orange"
                            aria-hidden="true"
                          />
                          <span>{proj.name}</span>
                        </Link>
                        <span className="tag tag-neutral font-mono">
                          {proj.id}
                        </span>
                        {!hasAnyRepo && (
                          <span className="tag tag-neutral font-mono">
                            Endpoint-only
                          </span>
                        )}
                        {proj.branch && (
                          <span className="tag tag-neutral font-mono">
                            <GitBranch
                              className="size-3.5 shrink-0 text-bea-text-secondary"
                              aria-hidden="true"
                            />
                            <span>{proj.branch}</span>
                          </span>
                        )}
                      </div>
                      {subtitle && (
                        <div
                          title={subtitle}
                          className="truncate font-mono text-xs text-bea-text-secondary"
                        >
                          {subtitle}
                        </div>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      {isConfirming ? (
                        <>
                          <button
                            type="button"
                            disabled={deletingId !== null}
                            onClick={() => void handleDeleteProject(proj.id)}
                            className="btn btn-sm btn-danger"
                          >
                            {isDeleting ? (
                              <Loader2
                                className="size-3.5 shrink-0 animate-spin"
                                aria-hidden="true"
                              />
                            ) : (
                              <Trash2
                                className="size-3.5 shrink-0"
                                aria-hidden="true"
                              />
                            )}
                            <span>
                              {isDeleting ? "Deleting..." : "Confirm Delete"}
                            </span>
                          </button>
                          <button
                            type="button"
                            disabled={isDeleting}
                            onClick={() => setConfirmDeleteId(null)}
                            className="btn btn-sm btn-secondary"
                          >
                            <X className="size-3.5 shrink-0" aria-hidden="true" />
                            <span>Cancel</span>
                          </button>
                        </>
                      ) : (
                        <>
                          <Link
                            href={defaultHref}
                            target="_blank"
                            rel="noopener noreferrer"
                            title={`Open ${proj.name} in new tab`}
                            aria-label={`Open ${proj.name} in new tab`}
                            className="btn btn-sm btn-icon btn-ghost opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100"
                          >
                            <ExternalLink
                              className="size-3.5 shrink-0"
                              aria-hidden="true"
                            />
                          </Link>
                          <button
                            type="button"
                            disabled={deletingId !== null}
                            onClick={() => setEditingProject(proj)}
                            title={`Configure ${proj.name}`}
                            aria-label={`Configure ${proj.name}`}
                            className="btn btn-sm btn-icon btn-ghost opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100"
                          >
                            <Settings2
                              className="size-3.5 shrink-0"
                              aria-hidden="true"
                            />
                          </button>
                          <button
                            type="button"
                            disabled={deletingId !== null}
                            onClick={() => {
                              setActionError(null);
                              setConfirmDeleteId(proj.id);
                            }}
                            title={`Delete ${proj.name}`}
                            aria-label={`Delete ${proj.name}`}
                            className="btn btn-sm btn-icon btn-ghost text-bea-burgundy opacity-0 transition-opacity hover:bg-bea-coral/20 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100"
                          >
                            <Trash2
                              className="size-3.5 shrink-0"
                              aria-hidden="true"
                            />
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  {/* Per-Environment Direct Links */}
                  <div className="flex flex-wrap items-center gap-2 border-t border-bea-border/70 pt-2.5">
                    {proj.configured_envs.map((env) => {
                      const envEval = proj.env_eval?.[env];
                      const envGit = proj.env_git?.[env];
                      const dirty = envGit?.dirty_count ?? 0;
                      const evaluated = envEval?.evaluated_cases ?? 0;
                      const total = envEval?.total_cases ?? 0;
                      const scorePct = Math.round(envEval?.score_pct ?? 0);
                      const isPrimaryEnv = env === proj.active_env;

                      return (
                        <Link
                          key={env}
                          href={getProjectHref(proj.id, { env })}
                          onClick={(e) => {
                            if (isPlainLeftClick(e)) {
                              writeStoredProjectId(proj.id);
                            }
                          }}
                          title={`Open ${proj.name} (${env.toUpperCase()})`}
                          className={`btn btn-sm font-semibold ${
                            isPrimaryEnv
                              ? "border-solar-red/45 bg-bea-coral/10 text-bea-text-strong hover:border-solar-red hover:bg-bea-coral/15"
                              : "btn-secondary"
                          }`}
                        >
                          <span className="font-mono uppercase">{env}</span>
                          {dirty > 0 && (
                            <span
                              title={`${dirty} modified file(s)`}
                              className="size-1.5 shrink-0 rounded-full bg-solar-orange"
                            />
                          )}
                          {evaluated > 0 ? (
                            <span
                              className={`font-mono text-[11px] tabular-nums ${
                                scorePct >= 80
                                  ? "text-bea-teal"
                                  : scorePct >= 50
                                  ? "text-solar-orange"
                                  : "text-solar-red"
                              }`}
                            >
                              {scorePct}%
                            </span>
                          ) : total > 0 ? (
                            <span className="font-mono text-[11px] text-bea-text-secondary tabular-nums">
                              {total} cases
                            </span>
                          ) : null}
                        </Link>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {editingProject && (
        <ProjectConfigModal
          open={Boolean(editingProject)}
          mode="edit"
          project={editingProject}
          activeEnv={editingProject.active_env}
          onClose={() => setEditingProject(null)}
          onSaveConfig={async (payload) => {
            await saveProjectAndSyncSuites(payload);
            await reloadProjects();
          }}
          onDeleteProject={handleDeleteProject}
        />
      )}
    </main>
  );
}
