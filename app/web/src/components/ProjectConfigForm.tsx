"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  Check,
  FolderOpen,
  FolderPlus,
  Loader2,
  Server,
  Settings2,
  SlidersHorizontal,
  Trash2,
  X,
} from "lucide-react";
import {
  FolderBrowser,
  type BrowseFolderItem,
} from "@ag-workbench/components/FolderBrowser";
import { AgentEndpointField } from "@/components/AgentEndpointField";
import { apiUrl } from "@/lib/basePath";
import {
  detectEndpointTarget,
  extractOverrideModesFromConfig,
} from "@/lib/endpointTarget";
import { inferProjectNameFromConfig } from "@/lib/projectEnvConfig";
import {
  ENV_LABELS,
  ENV_ORDER,
  type EnvName,
  type ProjectSummary,
} from "@/lib/types";

export type ProjectConfigSectionTab = "general" | "environments";

export interface ProjectConfigSavePayload {
  mode: "create" | "edit";
  projectId?: string;
  name: string;
  active_env: EnvName;
  environments: Partial<Record<EnvName, string>>;
  envEndpoints: Partial<
    Record<
      EnvName,
      {
        endpoint: string;
        resolvedEndpoint?: string;
        authOverride: string;
        requestOverride: string;
        responseOverride: string;
        sourceTarget?: string;
        displayName?: string;
      }
    >
  >;
}

export interface ProjectConfigFormProps {
  variant?: "modal" | "page";
  active?: boolean;
  mode: "create" | "edit";
  project?: ProjectSummary | null;
  activeEnv?: EnvName;
  cancelHref?: string;
  onClose?: () => void;
  onSaveConfig: (payload: ProjectConfigSavePayload) => Promise<void>;
  onDeleteProject?: (projectId: string) => Promise<void>;
}

interface EnvTabState {
  repoPath: string;
  endpoint: string;
  resolvedEndpoint: string;
  authOverride: string;
  requestOverride: string;
  responseOverride: string;
  sourceTarget: string;
  displayName: string;
}

const EMPTY_TAB = (): EnvTabState => ({
  repoPath: "",
  endpoint: "",
  resolvedEndpoint: "",
  authOverride: "auto",
  requestOverride: "auto",
  responseOverride: "auto",
  sourceTarget: "",
  displayName: "",
});

const API_ROOT = apiUrl("/api");

function buildInitialTabState(
  project: ProjectSummary,
  env: EnvName
): EnvTabState {
  const repoPath = project.environments[env] || "";
  const rawEpCfg = (project.env_endpoints?.[env] || {}) as Record<
    string,
    unknown
  >;
  const endpointVal = String(
    rawEpCfg.endpoint || project.env_eval?.[env]?.endpoint || ""
  );
  const overrides = extractOverrideModesFromConfig({
    ...rawEpCfg,
    endpoint: endpointVal,
  });
  return {
    repoPath,
    endpoint: endpointVal,
    resolvedEndpoint: "",
    authOverride: overrides.authOverride,
    requestOverride: overrides.requestOverride,
    responseOverride: overrides.responseOverride,
    sourceTarget: String(rawEpCfg.source_target || ""),
    displayName: String(rawEpCfg.display_name || ""),
  };
}

export function ProjectConfigForm({
  variant = "modal",
  active = true,
  mode,
  project,
  activeEnv = "dev",
  cancelHref = "/?pick=1",
  onClose,
  onSaveConfig,
  onDeleteProject,
}: ProjectConfigFormProps) {
  const [sectionTab, setSectionTab] = useState<ProjectConfigSectionTab>(
    mode === "create" ? "environments" : "general"
  );
  const [name, setName] = useState("");
  const [autoFilledName, setAutoFilledName] = useState("");
  const [defaultEnv, setDefaultEnv] = useState<EnvName>("dev");
  const [envTab, setEnvTab] = useState<EnvName>("dev");

  // Per-Environment Repo Path & Endpoint state
  const [tabStates, setTabStates] = useState<Record<EnvName, EnvTabState>>({
    sbx: EMPTY_TAB(),
    dev: EMPTY_TAB(),
    uat: EMPTY_TAB(),
    prod: EMPTY_TAB(),
  });

  // On-demand FolderBrowser state
  const [browserOpen, setBrowserOpen] = useState(false);
  const [browseTargetPath, setBrowseTargetPath] = useState<string | undefined>(
    undefined
  );
  const [browseTrigger, setBrowseTrigger] = useState(0);

  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Initialize form state from project + env_endpoints
  useEffect(() => {
    if (!active) return;
    setError(null);
    setConfirmDelete(false);
    setSectionTab(mode === "create" ? "environments" : "general");
    setBrowserOpen(mode === "create" && variant === "page");

    if (mode === "create" || !project) {
      setName("");
      setAutoFilledName("");
      setDefaultEnv("dev");
      setEnvTab("dev");
      setTabStates({
        sbx: EMPTY_TAB(),
        dev: EMPTY_TAB(),
        uat: EMPTY_TAB(),
        prod: EMPTY_TAB(),
      });
      setBrowseTargetPath(undefined);
      setBrowseTrigger(0);
      return;
    }

    const initialTab: EnvName = project.configured_envs.includes(activeEnv)
      ? activeEnv
      : project.active_env || project.configured_envs[0] || "dev";

    setName(project.name);
    setAutoFilledName("");
    setDefaultEnv(project.active_env || initialTab);
    setEnvTab(initialTab);

    const nextTabs: Record<EnvName, EnvTabState> = {
      sbx: buildInitialTabState(project, "sbx"),
      dev: buildInitialTabState(project, "dev"),
      uat: buildInitialTabState(project, "uat"),
      prod: buildInitialTabState(project, "prod"),
    };
    setTabStates(nextTabs);
    setBrowseTargetPath(nextTabs[initialTab].repoPath || undefined);
  }, [active, variant, mode, project, activeEnv]);

  const handleSelectFolder = useCallback(
    (folderPath: string, folderName: string) => {
      setTabStates((prev) => ({
        ...prev,
        [envTab]: { ...prev[envTab], repoPath: folderPath },
      }));
      if (!name.trim() || name === autoFilledName) {
        setName(folderName);
        setAutoFilledName(folderName);
      }
    },
    [envTab, name, autoFilledName]
  );

  const renderFolderBadges = useCallback(
    (folder: BrowseFolderItem) => {
      const matched = ENV_ORDER.filter(
        (env) => tabStates[env].repoPath.trim() === folder.path
      );
      if (matched.length === 0) return null;
      return (
        <>
          {matched.map((env) => (
            <span
              key={env}
              className={`font-mono text-[10px] font-bold uppercase ${
                env === "uat" || env === "prod"
                  ? "text-bea-teal"
                  : "text-solar-red"
              }`}
            >
              {env}
            </span>
          ))}
        </>
      );
    },
    [tabStates]
  );

  const isEnvConfigured = (env: EnvName) =>
    tabStates[env].repoPath.trim().length > 0 ||
    tabStates[env].endpoint.trim().length > 0;

  const configuredEnvs = ENV_ORDER.filter(isEnvConfigured);
  const currentTab = tabStates[envTab];

  const handleOpenBrowserForCurrentTab = () => {
    const trimmed = currentTab.repoPath.trim();
    setBrowseTargetPath(trimmed || undefined);
    setBrowseTrigger((n) => n + 1);
    setBrowserOpen((prev) => !prev);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanedEnvs: Partial<Record<EnvName, string>> = {};
    const hasConfigured: Partial<Record<EnvName, boolean>> = {};
    for (const env of ENV_ORDER) {
      const repoVal = tabStates[env].repoPath.trim();
      const epVal = tabStates[env].endpoint.trim();
      if (repoVal) cleanedEnvs[env] = repoVal;
      if (repoVal || epVal) hasConfigured[env] = true;
    }
    if (Object.keys(hasConfigured).length === 0) {
      setSectionTab("environments");
      setError(
        "Please configure at least one environment (repository path, agent endpoint, or both)."
      );
      return;
    }

    for (const env of ENV_ORDER) {
      const ep = tabStates[env].endpoint.trim();
      if (ep) {
        const det = detectEndpointTarget(ep);
        if (det.targetKind === "invalid" && det.error) {
          setSectionTab("environments");
          setEnvTab(env);
          setError(`${env.toUpperCase()} endpoint: ${det.error}`);
          return;
        }
      }
    }

    const chosenActiveEnv: EnvName = hasConfigured[defaultEnv]
      ? defaultEnv
      : (ENV_ORDER.find((env) => Boolean(hasConfigured[env])) as EnvName);

    const envEndpoints: ProjectConfigSavePayload["envEndpoints"] = {};
    for (const env of ENV_ORDER) {
      const ep = tabStates[env].endpoint.trim();
      if (!hasConfigured[env] && mode !== "edit") continue;
      if (!ep && !cleanedEnvs[env] && mode !== "edit") continue;
      envEndpoints[env] = {
        endpoint: ep,
        resolvedEndpoint: tabStates[env].resolvedEndpoint || undefined,
        authOverride: tabStates[env].authOverride,
        requestOverride: tabStates[env].requestOverride,
        responseOverride: tabStates[env].responseOverride,
        sourceTarget: tabStates[env].sourceTarget || undefined,
        displayName: tabStates[env].displayName || undefined,
      };
    }

    const targetName =
      name.trim() || inferProjectNameFromConfig(cleanedEnvs, envEndpoints);

    setSaving(true);
    setError(null);
    try {
      await onSaveConfig({
        mode,
        projectId: mode === "edit" ? project?.id : undefined,
        name: targetName,
        active_env: chosenActiveEnv,
        environments: cleanedEnvs,
        envEndpoints,
      });
      onClose?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!project || !onDeleteProject) return;
    setSaving(true);
    setError(null);
    try {
      await onDeleteProject(project.id);
      onClose?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const isPage = variant === "page";

  const sectionTabs: Array<{
    id: ProjectConfigSectionTab;
    label: string;
    icon: React.ReactNode;
    badge?: string;
  }> = [
    {
      id: "general",
      label: "General",
      icon: <SlidersHorizontal className="size-4 shrink-0" aria-hidden="true" />,
    },
    {
      id: "environments",
      label: "Environments",
      icon: <Server className="size-4 shrink-0" aria-hidden="true" />,
      badge: `${configuredEnvs.length}/4`,
    },
  ];

  return (
    <form
      role={isPage ? undefined : "dialog"}
      aria-modal={isPage ? undefined : true}
      aria-labelledby="project-config-title"
      onClick={(e) => e.stopPropagation()}
      onSubmit={handleSubmit}
      className={
        isPage
          ? "mx-auto flex w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-bea-border bg-bea-card text-bea-text-primary shadow-sm"
          : "flex h-[min(86vh,640px)] max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-bea-border bg-bea-card text-bea-text-primary shadow-xl"
      }
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-3 border-b border-bea-border px-5 py-4">
        <div className="flex min-w-0 items-center gap-3">
          <div className="white-on-solar flex size-9 shrink-0 items-center justify-center rounded-xl shadow-xs">
            {mode === "edit" ? (
              <Settings2 className="size-4 shrink-0" aria-hidden="true" />
            ) : (
              <FolderPlus className="size-4 shrink-0" aria-hidden="true" />
            )}
          </div>
          <div className="min-w-0">
            <h1
              id="project-config-title"
              className="truncate text-base font-bold text-bea-text-strong"
            >
              {mode === "edit"
                ? `Project Settings — ${project?.name || ""}`
                : "Create New Project"}
            </h1>
            <p className="text-xs text-bea-text-secondary">
              Configure project identity, per-environment repository paths, and target agent endpoints.
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {!isPage && onClose && (
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              aria-label="Close settings"
              className="inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-bea-border bg-bea-card text-bea-text-secondary transition hover:bg-bea-surface-subtle hover:text-bea-text-strong disabled:opacity-50"
            >
              <X className="size-4 shrink-0" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="border-b border-bea-border px-5 py-3">
          <div className="alert alert-danger items-start gap-3 py-2 text-xs">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <span className="min-w-0 flex-1">{error}</span>
            <button
              type="button"
              onClick={() => setError(null)}
              aria-label="Dismiss error"
              title="Dismiss error"
              className="btn btn-sm btn-icon btn-ghost shrink-0"
            >
              <X className="size-3.5 shrink-0" aria-hidden="true" />
            </button>
          </div>
        </div>
      )}

      {/* Mobile Tabs */}
      <div className="flex gap-1 border-b border-bea-border bg-bea-surface-subtle/60 px-4 py-2 sm:hidden">
        {sectionTabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setSectionTab(tab.id)}
            className={`inline-flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition ${
              sectionTab === tab.id
                ? "bg-bea-card text-bea-text-strong shadow-2xs ring-1 ring-bea-border"
                : "text-bea-text-secondary hover:text-bea-text-strong"
            }`}
          >
            {tab.icon}
            <span className="truncate">{tab.label}</span>
          </button>
        ))}
      </div>

      {/* Body: Left Sidebar + Right Content */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Desktop Left Nav */}
        <nav
          aria-label="Project settings sections"
          className="hidden w-52 shrink-0 flex-col gap-1 border-r border-bea-border bg-bea-surface-subtle/50 p-3 sm:flex"
        >
          {sectionTabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSectionTab(tab.id)}
              className={`flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm font-medium transition ${
                sectionTab === tab.id
                  ? "bg-bea-card font-semibold text-bea-text-strong shadow-2xs ring-1 ring-bea-border"
                  : "text-bea-text-secondary hover:bg-bea-card/60 hover:text-bea-text-strong"
              }`}
            >
              {tab.icon}
              <span className="flex-1 truncate">{tab.label}</span>
              {tab.badge && (
                <span className="font-mono text-[11px] font-semibold text-bea-text-secondary tabular-nums">
                  {tab.badge}
                </span>
              )}
            </button>
          ))}
        </nav>

        {/* Right Content Panel */}
        <div className="min-h-0 flex-1 overflow-y-auto p-5">
          {sectionTab === "general" && (
            <div className="space-y-5">
              <section>
                <h2 className="text-sm font-semibold text-bea-text-strong">
                  Project Identity
                </h2>
                <p className="mt-0.5 text-xs text-bea-text-secondary">
                  Name your project and pick which environment opens by default.
                </p>

                <div className="mt-3 space-y-3.5">
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-bea-text-strong">
                      Project Name *
                    </label>
                    <input
                      type="text"
                      required
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="e.g. AskHR, AskLegal (auto-filled from folder or endpoint)"
                      className="input input-sm"
                    />
                  </div>

                  <div>
                    <label className="mb-1 block text-xs font-semibold text-bea-text-strong">
                      Active Environment
                    </label>
                    <select
                      value={
                        configuredEnvs.length === 0 ||
                        isEnvConfigured(defaultEnv)
                          ? defaultEnv
                          : configuredEnvs[0]
                      }
                      onChange={(e) =>
                        setDefaultEnv(e.target.value as EnvName)
                      }
                      className="select select-sm max-w-xs font-semibold"
                    >
                      {ENV_ORDER.map((env) => {
                        const configured = isEnvConfigured(env);
                        return (
                          <option
                            key={env}
                            value={env}
                            disabled={configuredEnvs.length > 0 && !configured}
                          >
                            {ENV_LABELS[env].toUpperCase() !== env.toUpperCase()
                              ? `${env.toUpperCase()} (${ENV_LABELS[env]})`
                              : env.toUpperCase()}
                            {!configured ? " — empty" : ""}
                          </option>
                        );
                      })}
                    </select>
                  </div>
                </div>
              </section>
            </div>
          )}

          {sectionTab === "environments" && (
            <div className="space-y-4">
              <div>
                <h2 className="text-sm font-semibold text-bea-text-strong">
                  Environment Repositories &amp; Endpoints
                </h2>
                <p className="mt-0.5 text-xs text-bea-text-secondary">
                  Configure at least one environment with a repository path, a target agent endpoint, or both.
                </p>
              </div>

              <div className="overflow-hidden rounded-xl border border-bea-border bg-bea-card">
                <div
                  className="tabs-list flex-wrap bg-bea-surface-subtle px-3"
                  role="tablist"
                  aria-label="Environment Configuration Tabs"
                >
                  {ENV_ORDER.map((env) => {
                    const isSelected = envTab === env;
                    const hasRepo = Boolean(tabStates[env].repoPath.trim());
                    const hasEndpoint = Boolean(tabStates[env].endpoint.trim());
                    const isAnyConfigured = hasRepo || hasEndpoint;
                    const dotTitle =
                      hasRepo && hasEndpoint
                        ? "Repo path & endpoint configured"
                        : hasRepo
                        ? "Repo path only (no endpoint)"
                        : "Endpoint only (no local repo)";
                    const dotClass =
                      hasRepo && hasEndpoint
                        ? "bg-bea-emerald"
                        : hasRepo
                        ? "bg-solar-orange"
                        : "bg-bea-teal";
                    return (
                      <button
                        key={env}
                        type="button"
                        role="tab"
                        aria-selected={isSelected}
                        onClick={() => {
                          setEnvTab(env);
                          setBrowserOpen(false);
                        }}
                        className="tab-item whitespace-nowrap"
                      >
                        <span className="uppercase">{env}</span>
                        {ENV_LABELS[env].toUpperCase() !== env.toUpperCase() && (
                          <span className="text-xs font-normal text-bea-text-secondary">
                            ({ENV_LABELS[env]})
                          </span>
                        )}
                        {isAnyConfigured && (
                          <span
                            title={dotTitle}
                            className={`size-2 shrink-0 rounded-full ${dotClass}`}
                          />
                        )}
                      </button>
                    );
                  })}
                </div>

                <div className="space-y-4 p-4" role="tabpanel">
                  {/* Repo Path Input + On-Demand FolderBrowser Toggle */}
                  <div>
                    <div className="mb-1 flex items-center justify-between gap-2">
                      <label className="text-xs font-semibold text-bea-text-strong">
                        {envTab.toUpperCase()} Repository Path
                      </label>
                      <span
                        className={`inline-flex items-center gap-1.5 text-xs font-medium ${
                          currentTab.repoPath.trim()
                            ? "text-bea-teal"
                            : "text-bea-text-secondary"
                        }`}
                      >
                        <span
                          className={`size-1.5 rounded-full ${
                            currentTab.repoPath.trim()
                              ? "bg-bea-emerald"
                              : "bg-bea-border-strong"
                          }`}
                        />
                        <span>
                          {currentTab.repoPath.trim()
                            ? "Configured"
                            : currentTab.endpoint.trim()
                            ? "Optional (endpoint-only)"
                            : "Not set"}
                        </span>
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={currentTab.repoPath}
                        onChange={(e) =>
                          setTabStates((prev) => ({
                            ...prev,
                            [envTab]: {
                              ...prev[envTab],
                              repoPath: e.target.value,
                            },
                          }))
                        }
                        placeholder={`/path/to/${envTab}/service`}
                        className="input input-sm min-w-0 flex-1 font-mono"
                      />
                      {currentTab.repoPath.trim() && (
                        <button
                          type="button"
                          onClick={() =>
                            setTabStates((prev) => ({
                              ...prev,
                              [envTab]: { ...prev[envTab], repoPath: "" },
                            }))
                          }
                          title={`Clear ${envTab.toUpperCase()} repo path`}
                          aria-label={`Clear ${envTab.toUpperCase()} repo path`}
                          className="btn btn-sm btn-icon btn-ghost"
                        >
                          <X className="size-3.5 shrink-0" aria-hidden="true" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={handleOpenBrowserForCurrentTab}
                        title={
                          browserOpen ? "Hide folder browser" : "Browse folders"
                        }
                        aria-label={
                          browserOpen ? "Hide folder browser" : "Browse folders"
                        }
                        className={`btn btn-sm btn-icon shrink-0 ${
                          browserOpen
                            ? "border-solar-red/60 bg-bea-surface-subtle text-solar-red"
                            : "btn-secondary"
                        }`}
                      >
                        <FolderOpen
                          className="size-3.5 shrink-0"
                          aria-hidden="true"
                        />
                      </button>
                    </div>
                  </div>

                  {browserOpen && (
                    <div className="rounded-lg border border-bea-border bg-bea-surface-subtle p-2.5">
                      <FolderBrowser
                        apiBase={API_ROOT}
                        browsePath={browseTargetPath}
                        browseTrigger={browseTrigger}
                        selectedPath={currentTab.repoPath}
                        highlightTone={
                          envTab === "uat" || envTab === "prod"
                            ? "teal"
                            : "brand"
                        }
                        renderFolderBadges={renderFolderBadges}
                        useCurrentFolderLabel={`Use Current Folder (${envTab.toUpperCase()})`}
                        onSelectPath={handleSelectFolder}
                        maxHeightClass="max-h-48"
                      />
                    </div>
                  )}

                  {/* Agent Endpoint (single human-readable field with auto-detection) */}
                  <AgentEndpointField
                    label={`${envTab.toUpperCase()} Agent Endpoint`}
                    value={currentTab.endpoint}
                    authOverride={currentTab.authOverride}
                    requestOverride={currentTab.requestOverride}
                    responseOverride={currentTab.responseOverride}
                    sourceTarget={currentTab.sourceTarget}
                    displayName={currentTab.displayName}
                    placeholder={
                      envTab === "dev"
                        ? "Cloud Run URL, Gemini Enterprise URL, Agent Engine ID, or localhost:8080/chat"
                        : `Paste ${envTab.toUpperCase()} Cloud Run URL, Gemini Enterprise URL, or Agent Engine ID`
                    }
                    onChangeValue={(nextValue) =>
                      setTabStates((prev) => {
                        const prevTab = prev[envTab];
                        const changed =
                          nextValue.trim() !== prevTab.endpoint.trim();
                        return {
                          ...prev,
                          [envTab]: {
                            ...prevTab,
                            endpoint: nextValue,
                            ...(changed
                              ? {
                                  resolvedEndpoint: "",
                                  sourceTarget: "",
                                  displayName: "",
                                }
                              : {}),
                          },
                        };
                      })
                    }
                    onChangeOverrides={(next) =>
                      setTabStates((prev) => ({
                        ...prev,
                        [envTab]: {
                          ...prev[envTab],
                          authOverride: next.authOverride,
                          requestOverride: next.requestOverride,
                          responseOverride: next.responseOverride,
                        },
                      }))
                    }
                    onResolvedRemote={(resolved) => {
                      setTabStates((prev) => ({
                        ...prev,
                        [envTab]: {
                          ...prev[envTab],
                          resolvedEndpoint: resolved.normalized_endpoint,
                          sourceTarget:
                            resolved.raw_target &&
                            resolved.raw_target.trim() !==
                              resolved.normalized_endpoint.trim()
                              ? resolved.raw_target
                              : "",
                          displayName: resolved.display_name || "",
                        },
                      }));
                      const dn = (resolved.display_name || "").trim();
                      if (dn && (!name.trim() || name === autoFilledName)) {
                        setName(dn);
                        setAutoFilledName(dn);
                      }
                    }}
                  />
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Footer */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-bea-border px-5 py-3.5">
        <div>
          {mode === "edit" &&
            project &&
            onDeleteProject &&
            (confirmDelete ? (
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-bea-burgundy">
                  Delete project &amp; eval DB data?
                </span>
                <button
                  type="button"
                  disabled={saving}
                  onClick={handleDelete}
                  className="btn btn-sm btn-danger"
                >
                  {saving ? (
                    <Loader2
                      className="size-3.5 shrink-0 animate-spin"
                      aria-hidden="true"
                    />
                  ) : (
                    <Trash2 className="size-3.5 shrink-0" aria-hidden="true" />
                  )}
                  <span>Confirm Delete</span>
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => setConfirmDelete(false)}
                  className="btn btn-sm btn-secondary"
                >
                  <X className="size-3.5 shrink-0" aria-hidden="true" />
                  <span>Keep</span>
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={saving}
                onClick={() => setConfirmDelete(true)}
                className="btn btn-sm btn-ghost text-bea-burgundy hover:bg-bea-coral/20"
              >
                <Trash2 className="size-3.5 shrink-0" aria-hidden="true" />
                <span>Delete Project</span>
              </button>
            ))}
        </div>

        <div className="flex items-center gap-2">
          {isPage ? (
            <Link
              href={cancelHref}
              className={`btn btn-secondary ${
                saving ? "pointer-events-none opacity-50" : ""
              }`}
            >
              <X
                className="size-4 shrink-0 text-bea-text-secondary"
                aria-hidden="true"
              />
              <span>Cancel</span>
            </Link>
          ) : (
            onClose && (
              <button
                type="button"
                onClick={onClose}
                disabled={saving}
                className="btn btn-secondary"
              >
                <X
                  className="size-4 shrink-0 text-bea-text-secondary"
                  aria-hidden="true"
                />
                <span>Cancel</span>
              </button>
            )
          )}
          <button
            type="submit"
            disabled={saving || configuredEnvs.length === 0}
            className="btn btn-solar"
          >
            {saving ? (
              <Loader2
                className="size-4 shrink-0 animate-spin"
                aria-hidden="true"
              />
            ) : mode === "edit" ? (
              <Check className="size-4 shrink-0" aria-hidden="true" />
            ) : (
              <FolderPlus className="size-4 shrink-0" aria-hidden="true" />
            )}
            <span>
              {saving
                ? "Saving..."
                : mode === "edit"
                ? "Save Configuration"
                : "Create Project"}
            </span>
          </button>
        </div>
      </div>
    </form>
  );
}
