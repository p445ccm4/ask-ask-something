"use client";

import React, { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  ChevronDown,
  ExternalLink,
  FolderGit2,
  FolderPlus,
  GitBranch,
  LayoutGrid,
  Monitor,
  Moon,
  Settings2,
  Sparkles,
  Sun,
} from "lucide-react";
import { useOptionalProjects } from "@/components/ProjectsProvider";
import {
  APP_UI_VERSION,
  resolveAskHeaderVersionBadge,
} from "@/lib/appVersion";
import { getRepoEnvs } from "@/lib/projectEnvConfig";
import {
  getHomePickerHref,
  getNewProjectHref,
  getProjectHref,
} from "@/lib/projectSelection";
import {
  applyThemeToDocument,
  getSystemPrefersDark,
  readStoredThemePreference,
  resolveThemePreference,
  writeStoredThemePreference,
  type ThemePreference,
} from "@/lib/theme";
import {
  ENV_LABELS,
  ENV_ORDER,
  type EnvName,
  type HostAppVersionInfo,
  type ProjectSummary,
} from "@/lib/types";

interface HeaderBarProps {
  currentRoute?: "home" | "new" | "project";
  projects: ProjectSummary[];
  activeProjectId?: string;
  activeEnv?: EnvName;
  hostVersion?: HostAppVersionInfo | null;
  onSelectProject?: (projectId: string) => void;
  onSelectEnv?: (env: EnvName) => void;
  onOpenConfig?: (project: ProjectSummary) => void;
  onOpenGitDeploy?: (env?: EnvName) => void;
}

function isPlainLeftClick(e: React.MouseEvent<HTMLAnchorElement>): boolean {
  return (
    !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0
  );
}

const THEME_OPTIONS: Array<{
  value: ThemePreference;
  label: string;
  Icon: typeof Sun;
}> = [
  { value: "light", label: "Light", Icon: Sun },
  { value: "dark", label: "Dark", Icon: Moon },
  { value: "system", label: "System", Icon: Monitor },
];

export function HeaderBar({
  currentRoute = "project",
  projects,
  activeProjectId = "",
  activeEnv = "dev",
  hostVersion,
  onSelectProject,
  onSelectEnv,
  onOpenConfig,
  onOpenGitDeploy,
}: HeaderBarProps) {
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const switcherRef = useRef<HTMLDivElement | null>(null);
  const [themeMenuOpen, setThemeMenuOpen] = useState(false);
  const themeMenuRef = useRef<HTMLDivElement | null>(null);
  const projectsCtx = useOptionalProjects();
  const [fallbackThemePref, setFallbackThemePref] =
    useState<ThemePreference>("system");
  const [fallbackHydrated, setFallbackHydrated] = useState(false);
  const [fallbackSystemDark, setFallbackSystemDark] = useState(false);

  useEffect(() => {
    if (projectsCtx) return;
    setFallbackThemePref(readStoredThemePreference());
    setFallbackSystemDark(getSystemPrefersDark());
    setFallbackHydrated(true);
  }, [projectsCtx]);

  const themeHydrated = projectsCtx ? projectsCtx.themeHydrated : fallbackHydrated;
  const themePreference = projectsCtx
    ? projectsCtx.themePreference
    : fallbackThemePref;
  const resolvedTheme = projectsCtx
    ? projectsCtx.resolvedTheme
    : resolveThemePreference(fallbackThemePref, fallbackSystemDark);

  const handleSelectTheme = (next: ThemePreference) => {
    if (projectsCtx) {
      projectsCtx.setThemePreference(next);
    } else {
      setFallbackThemePref(next);
      writeStoredThemePreference(next);
      applyThemeToDocument(resolveThemePreference(next, getSystemPrefersDark()));
    }
    setThemeMenuOpen(false);
  };

  const resolvedHostVersion =
    hostVersion !== undefined ? hostVersion : projectsCtx?.hostVersion ?? null;
  const versionBadge = resolveAskHeaderVersionBadge(
    APP_UI_VERSION,
    resolvedHostVersion
  );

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

  useEffect(() => {
    if (!themeMenuOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (
        themeMenuRef.current &&
        !themeMenuRef.current.contains(e.target as Node)
      ) {
        setThemeMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setThemeMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [themeMenuOpen]);

  const activeProject =
    projects.find((p) => p.id === activeProjectId) || null;
  const repoEnvs = getRepoEnvs(activeProject);
  const hasAnyRepo = repoEnvs.length > 0;
  const activeHasRepo = repoEnvs.includes(activeEnv);
  const activeGit = activeHasRepo ? activeProject?.env_git?.[activeEnv] : undefined;
  const dirtyCount = activeHasRepo
    ? activeGit?.dirty_count ?? activeProject?.dirty_count ?? 0
    : 0;
  const unpushedCount = activeHasRepo
    ? activeGit?.unpushed_count ?? activeProject?.unpushed_count ?? 0
    : 0;
  const hasChanges = dirtyCount > 0 || unpushedCount > 0;

  return (
    <header className="app-header flex-wrap px-5 py-2.5 shadow-2xs">
      {/* Left: Brand + Route-Specific Controls */}
      <div className="flex flex-wrap items-center gap-3">
        {/* Brand lockup (links to Home Project Picker) */}
        <div className="flex min-w-0 items-center gap-2.5">
          <Link
            href={getHomePickerHref()}
            target={currentRoute === "project" ? "_blank" : undefined}
            rel={currentRoute === "project" ? "noopener noreferrer" : undefined}
            tabIndex={-1}
            aria-hidden="true"
            title={
              currentRoute === "project"
                ? "Browse all projects in a new tab"
                : "Browse all projects"
            }
            className="white-on-solar flex size-8 shrink-0 items-center justify-center rounded-lg text-xs font-extrabold tracking-tight shadow-xs transition hover:opacity-95"
          >
            <span className="leading-none">A</span>
            <Sparkles
              className="ml-0.5 size-3.5 shrink-0 text-solar-yellow"
              aria-hidden="true"
            />
          </Link>
          <div className="flex min-w-0 flex-col items-start gap-0.5">
            <Link
              href={getHomePickerHref()}
              target={currentRoute === "project" ? "_blank" : undefined}
              rel={currentRoute === "project" ? "noopener noreferrer" : undefined}
              title={
                currentRoute === "project"
                  ? "Browse all projects in a new tab"
                  : "Browse all projects"
              }
              className="solar-on-white max-w-full truncate rounded-sm text-sm leading-tight font-extrabold tracking-tight focus:outline-none focus-visible:ring-2 focus-visible:ring-solar-red"
            >
              AskAsk* Workbench
            </Link>
            {versionBadge && (
              <span
                title={versionBadge.tooltip}
                className={`inline-flex items-center justify-center gap-1.5 font-mono text-[11px] font-medium leading-none tabular-nums ${
                  versionBadge.mismatch
                    ? "text-[#9A4D00] dark:text-amber-400"
                    : "text-bea-text-secondary"
                }`}
              >
                {versionBadge.mismatch && (
                  <AlertTriangle
                    className="size-3.5 shrink-0"
                    aria-hidden="true"
                  />
                )}
                <span>{versionBadge.label}</span>
              </span>
            )}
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
                  aria-hidden="true"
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
                          <div key={p.id} className="group relative">
                            <Link
                              href={href}
                              aria-selected={isActive}
                              onClick={(e) => {
                                if (isPlainLeftClick(e)) {
                                  onSelectProject?.(p.id);
                                  setSwitcherOpen(false);
                                }
                              }}
                              className="dropdown-item w-full min-w-0 justify-start"
                            >
                              <FolderGit2
                                className="size-3.5 shrink-0 text-solar-red-orange"
                                aria-hidden="true"
                              />
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5">
                                  <span className="truncate text-xs font-semibold">
                                    {p.name}
                                  </span>
                                  {isActive && (
                                    <Check
                                      className="size-3.5 shrink-0 text-solar-red"
                                      aria-label="Active project"
                                    />
                                  )}
                                </div>
                                <div className="truncate font-mono text-[10px] font-normal text-bea-text-secondary">
                                  {p.configured_envs
                                    .map((e) => e.toUpperCase())
                                    .join(" · ")}
                                </div>
                              </div>
                            </Link>

                            <div className="pointer-events-none absolute top-1/2 right-1.5 flex -translate-y-1/2 items-center gap-0.5 rounded-lg border border-bea-border/80 bg-bea-card/95 px-0.5 py-0.5 opacity-0 shadow-xs backdrop-blur-xs transition-opacity group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100">
                              {onOpenConfig && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    setSwitcherOpen(false);
                                    onOpenConfig(p);
                                  }}
                                  title={`Project settings — ${p.name}`}
                                  aria-label={`Project settings — ${p.name}`}
                                  className="btn btn-sm btn-icon btn-ghost size-6 min-h-0 text-bea-text-secondary hover:text-bea-text-strong"
                                >
                                  <Settings2
                                    className="size-3.5 shrink-0"
                                    aria-hidden="true"
                                  />
                                </button>
                              )}
                              <Link
                                href={href}
                                target="_blank"
                                rel="noopener noreferrer"
                                title={`Open ${p.name} in new tab`}
                                aria-label={`Open ${p.name} in new tab`}
                                className="btn btn-sm btn-icon btn-ghost size-6 min-h-0 text-bea-text-secondary hover:text-bea-text-strong"
                              >
                                <ExternalLink
                                  className="size-3.5 shrink-0"
                                  aria-hidden="true"
                                />
                              </Link>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="px-2 py-3 text-center text-xs text-bea-text-secondary">
                      No projects registered yet.
                    </div>
                  )}

                  <div className="mt-2 flex items-center gap-2 border-t border-bea-border pt-2">
                    <Link
                      href={getNewProjectHref()}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => setSwitcherOpen(false)}
                      title="Create a new project in a new tab"
                      className="btn btn-sm btn-secondary flex-1 hover:border-solar-red"
                    >
                      <FolderPlus
                        className="size-3.5 shrink-0 text-solar-red"
                        aria-hidden="true"
                      />
                      <span>New Project</span>
                    </Link>
                    <Link
                      href={getHomePickerHref()}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => setSwitcherOpen(false)}
                      title="Browse all projects in a new tab"
                      className="btn btn-sm btn-secondary shrink-0 hover:border-solar-red"
                    >
                      <LayoutGrid
                        className="size-3.5 shrink-0 text-bea-text-secondary"
                        aria-hidden="true"
                      />
                      <span>All</span>
                    </Link>
                  </div>
                </div>
              )}
            </div>

            {/* Environment Tabs (SBX | DEV | UAT | PROD) */}
            <div
              className="tabs-list w-auto"
              role="tablist"
              aria-label="Environment"
            >
              {ENV_ORDER.map((env) => {
                const configured = Boolean(
                  activeProject?.configured_envs?.includes(env)
                );
                const isActive = activeEnv === env;
                const envDirty = activeProject?.env_git?.[env]?.dirty_count ?? 0;
                const envTitleLabel =
                  ENV_LABELS[env].toUpperCase() !== env.toUpperCase()
                    ? `${ENV_LABELS[env]} (${env.toUpperCase()})`
                    : env.toUpperCase();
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
                        ? `Switch to ${envTitleLabel}`
                        : `${env.toUpperCase()} not configured — configure in Project Settings`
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
          </>
        )}
      </div>

      {/* Right: Route-Specific Actions */}
      <div className="flex flex-wrap items-center gap-2">
        {currentRoute === "project" && (
          <button
            type="button"
            disabled={!activeProject || !hasAnyRepo}
            onClick={() => onOpenGitDeploy?.(activeEnv)}
            title={
              !hasAnyRepo
                ? "Git & Deploy unavailable — no local repository configured on this project"
                : !activeHasRepo
                ? `No local repo on ${activeEnv.toUpperCase()} — open Git & Deploy for ${repoEnvs
                    .map((e) => e.toUpperCase())
                    .join(", ")}`
                : hasChanges
                ? `Git Diff & Deploy (${activeEnv.toUpperCase()}): ${dirtyCount} modified, ${unpushedCount} unpushed`
                : `Git Diff, Compare & Deploy (${activeEnv.toUpperCase()}) — Clean`
            }
            aria-label="Git & Deploy"
            className="btn btn-sm btn-secondary gap-1.5 px-2 disabled:opacity-45"
          >
            <GitBranch
              className="size-3.5 shrink-0 text-solar-red"
              aria-hidden="true"
            />
            {hasAnyRepo && (
              <span
                aria-hidden="true"
                className={`size-2 shrink-0 rounded-full ${
                  hasChanges ? "bg-solar-orange" : "bg-bea-emerald"
                }`}
              />
            )}
          </button>
        )}

        {currentRoute === "home" && projects.length > 0 && (
          <Link href={getNewProjectHref()} className="btn btn-sm btn-solar">
            <FolderPlus className="size-3.5 shrink-0" aria-hidden="true" />
            <span>New Project</span>
          </Link>
        )}

        {currentRoute === "new" && (
          <Link
            href={getHomePickerHref()}
            className="btn btn-sm btn-secondary"
          >
            <ArrowLeft className="size-3.5 shrink-0" aria-hidden="true" />
            <span>All Projects</span>
          </Link>
        )}

        {/* Theme Selector (Light / Dark / System) */}
        <div ref={themeMenuRef} className="relative">
          {(() => {
            const activeOption = themeHydrated
              ? THEME_OPTIONS.find((opt) => opt.value === themePreference) ??
                THEME_OPTIONS[2]
              : null;
            const TriggerIcon = activeOption ? activeOption.Icon : Monitor;
            const triggerLabel = activeOption ? activeOption.label : "Theme";
            const triggerTitle = !themeHydrated
              ? "Change theme"
              : themePreference === "system"
              ? `Theme: System (${resolvedTheme === "dark" ? "Dark" : "Light"})`
              : `Theme: ${triggerLabel}`;

            return (
              <>
                <button
                  type="button"
                  aria-haspopup="menu"
                  aria-expanded={themeMenuOpen}
                  aria-label={triggerTitle}
                  title={triggerTitle}
                  onClick={() => {
                    setSwitcherOpen(false);
                    setThemeMenuOpen((prev) => !prev);
                  }}
                  className={`btn btn-sm gap-1.5 px-2 ${
                    themeMenuOpen
                      ? "border-solar-red bg-bea-canvas text-bea-text-strong"
                      : "btn-secondary"
                  }`}
                >
                  <TriggerIcon
                    className={`size-3.5 shrink-0 ${
                      themeHydrated && resolvedTheme === "dark"
                        ? "text-solar-orange"
                        : "text-bea-text-secondary"
                    }`}
                    aria-hidden="true"
                  />
                  <span className="hidden sm:inline">{triggerLabel}</span>
                  <ChevronDown
                    className={`size-3.5 shrink-0 text-bea-text-secondary transition-transform ${
                      themeMenuOpen ? "rotate-180" : ""
                    }`}
                    aria-hidden="true"
                  />
                </button>

                {themeMenuOpen && (
                  <div
                    role="menu"
                    aria-label="Theme preference"
                    className="dropdown-menu absolute right-0 z-40 mt-1.5 w-44 max-w-[calc(100vw-2rem)] p-1.5"
                  >
                    {THEME_OPTIONS.map(({ value, label, Icon }) => {
                      const isSelected = themePreference === value;
                      const itemTitle =
                        value === "system"
                          ? `Match OS appearance (currently ${
                              resolvedTheme === "dark" ? "Dark" : "Light"
                            })`
                          : `Use ${label.toLowerCase()} theme`;
                      return (
                        <button
                          key={value}
                          type="button"
                          role="menuitemradio"
                          aria-checked={isSelected}
                          title={itemTitle}
                          onClick={() => handleSelectTheme(value)}
                          className="dropdown-item cursor-pointer text-xs"
                        >
                          <span className="inline-flex min-w-0 items-center gap-2 leading-none">
                            <Icon
                              className={`size-3.5 shrink-0 ${
                                isSelected
                                  ? "text-solar-red"
                                  : "text-bea-text-secondary"
                              }`}
                              aria-hidden="true"
                            />
                            <span className="truncate">{label}</span>
                          </span>
                          {isSelected && (
                            <Check
                              className="size-3.5 shrink-0 text-solar-red"
                              aria-hidden="true"
                            />
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </>
            );
          })()}
        </div>
      </div>
    </header>
  );
}
