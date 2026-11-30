"use client";

import React from "react";
import {
  FolderPlus,
  GitBranch,
  Rocket,
  Settings2,
  Sparkles,
} from "lucide-react";
import {
  ENV_LABELS,
  ENV_ORDER,
  type EnvName,
  type ProjectSummary,
} from "@/lib/types";

interface HeaderBarProps {
  projects: ProjectSummary[];
  activeProjectId: string;
  activeEnv: EnvName;
  onSelectProject: (projectId: string) => void;
  onSelectEnv: (env: EnvName) => void;
  onOpenNewProject: () => void;
  onOpenConfig: () => void;
  onOpenGitDeploy: (env?: EnvName) => void;
}

const NEW_PROJECT_OPTION = "__new_project__";

export function HeaderBar({
  projects,
  activeProjectId,
  activeEnv,
  onSelectProject,
  onSelectEnv,
  onOpenNewProject,
  onOpenConfig,
  onOpenGitDeploy,
}: HeaderBarProps) {
  const activeProject =
    projects.find((p) => p.id === activeProjectId) || null;
  const activeGit = activeProject?.env_git?.[activeEnv];
  const dirtyCount = activeGit?.dirty_count ?? activeProject?.dirty_count ?? 0;
  const unpushedCount =
    activeGit?.unpushed_count ?? activeProject?.unpushed_count ?? 0;
  const hasChanges = dirtyCount > 0 || unpushedCount > 0;

  return (
    <header className="app-header flex-wrap px-5 py-2.5 shadow-2xs">
      {/* Left: Brand + Project + Env Switcher + Unified Config */}
      <div className="flex flex-wrap items-center gap-3">
        {/* Brand lockup */}
        <div className="flex items-center gap-2.5">
          <div className="white-on-solar flex size-8 shrink-0 items-center justify-center rounded-lg text-xs font-extrabold tracking-tight shadow-xs">
            <span className="leading-none">A</span>
            <Sparkles className="ml-0.5 size-3 shrink-0 text-solar-yellow" />
          </div>
          <div className="leading-tight">
            <div className="solar-on-white text-sm font-extrabold tracking-tight">
              AskAsk* Workbench
            </div>
            <div className="text-[11px] font-medium text-bea-text-secondary">
              Multi-Env Eval &amp; Maintainer
            </div>
          </div>
        </div>

        <div className="hidden h-5 w-px bg-bea-border sm:block" />

        {/* Project Selector */}
        <select
          value={activeProjectId}
          onChange={(e) => {
            if (e.target.value === NEW_PROJECT_OPTION) {
              onOpenNewProject();
              return;
            }
            onSelectProject(e.target.value);
          }}
          aria-label="Active Project"
          className="select select-sm w-auto min-w-[140px] max-w-[220px] font-semibold"
        >
          {projects.length === 0 ? (
            <option value="">No projects yet</option>
          ) : (
            projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))
          )}
          <option value={NEW_PROJECT_OPTION}>+ New Project...</option>
        </select>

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
                onClick={() => onSelectEnv(env)}
                title={
                  configured
                    ? `Switch to ${ENV_LABELS[env]} (${env.toUpperCase()})`
                    : `${env.toUpperCase()} not configured — click Settings`
                }
                className={`tab-item h-[var(--control-height-sm)] px-2.5 py-0 text-xs uppercase ${
                  !configured ? "cursor-not-allowed opacity-40 line-through" : ""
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

        {/* Single Unified Config Entry Button (icon-only when project active) */}
        {activeProject ? (
          <button
            type="button"
            onClick={onOpenConfig}
            title="Configure project name, eval suite settings, repo paths, and endpoints"
            aria-label="Configure project"
            className="btn btn-sm btn-icon btn-secondary"
          >
            <Settings2 className="size-3.5 shrink-0 text-bea-text-secondary" />
          </button>
        ) : (
          <button
            type="button"
            onClick={onOpenNewProject}
            title="Create new project"
            aria-label="Create new project"
            className="btn btn-sm btn-secondary"
          >
            <FolderPlus className="size-3.5 shrink-0 text-solar-red" />
            <span>New Project</span>
          </button>
        )}
      </div>

      {/* Right: Unified Git Diff & Deploy Button */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={!activeProject}
          onClick={() => onOpenGitDeploy(activeEnv)}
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
      </div>
    </header>
  );
}
