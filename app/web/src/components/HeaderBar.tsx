"use client";

import React, { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  Check,
  ChevronDown,
  ExternalLink,
  FolderGit2,
  FolderPlus,
  GitBranch,
  LayoutGrid,
  Rocket,
  Settings2,
  Sparkles,
} from "lucide-react";
import {
  getHomePickerHref,
  getNewProjectHref,
  getProjectHref,
} from "@/lib/projectSelection";
import {
  ENV_LABELS,
  ENV_ORDER,
  type EnvName,
  type ProjectSummary,
} from "@/lib/types";

interface HeaderBarProps {
  currentRoute?: "home" | "new" | "project";
  projects: ProjectSummary[];
  activeProjectId?: string;
  activeEnv?: EnvName;
  onSelectProject?: (projectId: string) => void;
  onSelectEnv?: (env: EnvName) => void;
  onOpenConfig?: () => void;
  onOpenGitDeploy?: (env?: EnvName) => void;
}

function isPlainLeftClick(e: React.MouseEvent<HTMLAnchorElement>): boolean {
  return (
    !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0
  );
}

export function HeaderBar({
  currentRoute = "project",
  projects,
  activeProjectId = "",
  activeEnv = "dev",
  onSelectProject,
  onSelectEnv,
  onOpenConfig,
  onOpenGitDeploy,
}: HeaderBarProps) {
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const switcherRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!switcherOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (
        switcherRef.current &&
        !switcherRef.current.contains(e.target as Node)
      ) {
        setSwitcherOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setSwitcherOpen(false);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [switcherOpen]);

  const activeProject =
    projects.find((p) => p.id === activeProjectId) || null;
  const activeGit = activeProject?.env_git?.[activeEnv];
  const dirtyCount = activeGit?.dirty_count ?? activeProject?.dirty_count ?? 0;
  const unpushedCount =
    activeGit?.unpushed_count ?? activeProject?.unpushed_count ?? 0;
  const hasChanges = dirtyCount > 0 || unpushedCount > 0;

  return (
    <header className="app-header flex-wrap px-5 py-2.5 shadow-2xs">
      {/* Left: Brand + Route-Specific Controls */}
      <div className="flex flex-wrap items-center gap-3">
        {/* Brand lockup (links to Home Project Picker) */}
        <div className="flex items-center gap-2.5">
          <Link
            href={getHomePickerHref()}
            tabIndex={-1}
            aria-hidden="true"
            title="Browse all projects"
            className="white-on-solar flex size-8 shrink-0 items-center justify-center rounded-lg text-xs font-extrabold tracking-tight shadow-xs transition hover:opacity-95"
          >
            <span className="leading-none">A</span>
            <Sparkles className="ml-0.5 size-3 shrink-0 text-solar-yellow" />
          </Link>
          <div className="leading-tight">
            <Link
              href={getHomePickerHref()}
              title="Browse all projects"
              className="solar-on-white block rounded-sm text-sm font-extrabold tracking-tight focus:outline-none focus-visible:ring-2 focus-visible:ring-solar-red"
            >
              AskAsk* Workbench
            </Link>
            <div className="text-[11px] font-medium text-bea-text-secondary">
              Multi-Env Eval &amp; Maintainer
            </div>
          </div>
        </div>

        {currentRoute === "project" && (
          <>
            <div className="hidden h-5 w-px bg-bea-border sm:block" />

            {/* Project Link Switcher Popover */}
            <div ref={switcherRef} className="relative">
              <button
                type="button"
                aria-haspopup="dialog"
                aria-expanded={switcherOpen}
                aria-label="Switch or browse projects"
                onClick={() => setSwitcherOpen((prev) => !prev)}
                className={`btn btn-sm max-w-[240px] justify-between gap-2 px-2.5 font-semibold ${
                  switcherOpen
                    ? "border-solar-red bg-bea-canvas text-bea-text-strong"
                    : "btn-secondary"
                }`}
              >
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <FolderGit2
                    className="size-3.5 shrink-0 text-solar-red-orange"
                    aria-hidden="true"
                  />
                  <span className="truncate">
                    {activeProject ? activeProject.name : "Select project..."}
                  </span>
                </span>
                <ChevronDown
                  className={`size-3.5 shrink-0 text-bea-text-secondary transition-transform ${
                    switcherOpen ? "rotate-180" : ""
                  }`}
                />
              </button>

              {switcherOpen && (
                <div
                  role="dialog"
                  aria-label="Projects"
                  className="dropdown-menu absolute left-0 z-40 mt-1.5 w-80 max-w-[calc(100vw-2rem)] p-2"
                >
                  {projects.length > 0 ? (
                    <div className="max-h-72 space-y-1 overflow-y-auto pr-0.5">
                      {projects.map((p) => {
                        const isActive = p.id === activeProject?.id;
                        const href = getProjectHref(p.id, {
                          env: p.active_env,
                        });
                        return (
                          <div
                            key={p.id}
                            className={`group flex items-center justify-between gap-1 rounded-lg border px-2 py-1.5 transition ${
                              isActive
                                ? "border-solar-red/50 bg-bea-coral/15"
                                : "border-transparent hover:border-bea-border hover:bg-bea-canvas"
                            }`}
                          >
                            <Link
                              href={href}
                              onClick={(e) => {
                                if (isPlainLeftClick(e)) {
                                  onSelectProject?.(p.id);
                                  setSwitcherOpen(false);
                                }
                              }}
                              className="flex min-w-0 flex-1 items-center gap-2 rounded-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-solar-red"
                            >
                              <FolderGit2 className="size-3.5 shrink-0 text-solar-red-orange" />
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5">
                                  <span className="truncate text-xs font-semibold text-bea-text-strong">
                                    {p.name}
                                  </span>
                                  {isActive && (
                                    <Check
                                      className="size-3.5 shrink-0 text-solar-red"
                                      aria-label="Active project"
                                    />
                                  )}
                                </div>
                                <div className="truncate font-mono text-[10px] text-bea-text-secondary">
                                  {p.configured_envs
                                    .map((e) => e.toUpperCase())
                                    .join(" · ")}
                                </div>
                              </div>
                            </Link>
                            <Link
                              href={href}
                              target="_blank"
                              rel="noopener noreferrer"
                              title={`Open ${p.name} in new tab`}
                              aria-label={`Open ${p.name} in new tab`}
                              className="inline-flex size-6 shrink-0 items-center justify-center rounded text-bea-text-secondary opacity-70 transition hover:bg-bea-card hover:text-bea-text-strong group-hover:opacity-100"
                            >
                              <ExternalLink className="size-3" />
                            </Link>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="px-2 py-3 text-center text-xs text-bea-text-secondary">
                      No projects registered yet.
                    </div>
                  )}

                  <div className="mt-2 flex items-center gap-1.5 border-t border-bea-border pt-2">
                    <div className="flex flex-1 items-center overflow-hidden rounded-lg border border-bea-border bg-bea-surface-subtle">
                      <Link
                        href={getNewProjectHref()}
                        onClick={() => setSwitcherOpen(false)}
                        className="flex flex-1 items-center justify-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold text-bea-text-strong transition hover:bg-bea-canvas"
                      >
                        <FolderPlus className="size-3.5 shrink-0 text-solar-red" />
                        <span>New Project</span>
                      </Link>
                      <Link
                        href={getNewProjectHref()}
                        target="_blank"
                        rel="noopener noreferrer"
                        title="Create new project in new tab (preserves current workspace)"
                        aria-label="Create new project in new tab"
                        className="border-l border-bea-border px-2 py-1.5 text-bea-text-secondary transition hover:bg-bea-canvas hover:text-bea-text-strong"
                      >
                        <ExternalLink className="size-3" />
                      </Link>
                    </div>
                    <Link
                      href={getHomePickerHref()}
                      onClick={() => setSwitcherOpen(false)}
                      title="Open project home page"
                      className="btn btn-sm btn-secondary px-2.5 text-xs"
                    >
                      <LayoutGrid className="size-3.5 shrink-0" />
                      <span>All</span>
                    </Link>
                  </div>
                </div>
              )}
            </div>

            {/* Environment Tabs (SBX | DEV | UAT | PROD) */}
            <div
              className="inline-flex items-center border-b border-bea-border"
              role="tablist"
              aria-label="Environment"
            >
              {ENV_ORDER.map((env) => {
                const configured = Boolean(
                  activeProject?.configured_envs?.includes(env)
                );
                const isActive = activeEnv === env;
                const envDirty = activeProject?.env_git?.[env]?.dirty_count ?? 0;
                return (
                  <button
                    key={env}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    disabled={!activeProject || !configured}
                    onClick={() => onSelectEnv?.(env)}
                    title={
                      configured
                        ? `Switch to ${ENV_LABELS[env]} (${env.toUpperCase()})`
                        : `${env.toUpperCase()} not configured — click Settings`
                    }
                    className={`tab-item h-[var(--control-height-sm)] px-2.5 py-0 text-xs uppercase ${
                      !configured
                        ? "cursor-not-allowed opacity-40 line-through"
                        : ""
                    }`}
                  >
                    <span>{env}</span>
                    {configured && envDirty > 0 && (
                      <span
                        className={`size-1.5 shrink-0 rounded-full ${
                          isActive ? "bg-solar-red" : "bg-solar-orange"
                        }`}
                        title={`${envDirty} modified file(s)`}
                      />
                    )}
                  </button>
                );
              })}
            </div>

            {/* Edit Current Project Config Button */}
            {activeProject && onOpenConfig && (
              <button
                type="button"
                onClick={onOpenConfig}
                title="Configure project name, eval suite settings, repo paths, and endpoints"
                aria-label="Configure project"
                className="btn btn-sm btn-icon btn-secondary"
              >
                <Settings2 className="size-3.5 shrink-0 text-bea-text-secondary" />
              </button>
            )}
          </>
        )}
      </div>

      {/* Right: Route-Specific Actions */}
      <div className="flex flex-wrap items-center gap-2">
        {currentRoute === "project" && (
          <button
            type="button"
            disabled={!activeProject}
            onClick={() => onOpenGitDeploy?.(activeEnv)}
            title={
              hasChanges
                ? `Git Diff & Deploy (${activeEnv.toUpperCase()}): ${dirtyCount} modified, ${unpushedCount} unpushed`
                : `Git Diff, Compare & Deploy (${activeEnv.toUpperCase()}) — Clean`
            }
            aria-label="Git Diff and Deploy"
            className="btn btn-sm btn-secondary gap-1.5 px-2.5"
          >
            <GitBranch className="size-3.5 shrink-0 text-solar-red" />
            <Rocket className="size-3.5 shrink-0 text-bea-text-strong" />
            <span
              className={`size-2 shrink-0 rounded-full ${
                hasChanges ? "bg-solar-orange" : "bg-bea-emerald"
              }`}
            />
          </button>
        )}

        {currentRoute === "home" && projects.length > 0 && (
          <Link href={getNewProjectHref()} className="btn btn-sm btn-solar">
            <FolderPlus className="size-3.5 shrink-0" />
            <span>New Project</span>
          </Link>
        )}

        {currentRoute === "new" && (
          <Link
            href={getHomePickerHref()}
            className="btn btn-sm btn-secondary"
          >
            <ArrowLeft className="size-3.5 shrink-0" />
            <span>All Projects</span>
          </Link>
        )}
      </div>
    </header>
  );
}
