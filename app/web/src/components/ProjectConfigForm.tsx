"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  FolderOpen,
  FolderPlus,
  Loader2,
  Settings2,
  Trash2,
  X,
} from "lucide-react";
import {
  FolderBrowser,
  type BrowseFolderItem,
} from "@ag-workbench/components/FolderBrowser";
import { DEFAULT_MODEL_OPTIONS } from "@ag-workbench/constants";
import type { ModelOption } from "@ag-workbench/types";
import { AgentEndpointField } from "@/components/AgentEndpointField";
import { apiUrl } from "@/lib/basePath";
import {
  detectEndpointTarget,
  extractOverrideModesFromConfig,
} from "@/lib/endpointTarget";
import {
  DEFAULT_JUDGE_MODEL_ID,
  resolveJudgeModelOptions,
} from "@/lib/judgeModels";
import {
  ENV_LABELS,
  ENV_ORDER,
  type EnvName,
  type EvalOverview,
  type EvalSuiteFull,
  type ProjectSummary,
} from "@/lib/types";

export interface ProjectConfigSavePayload {
  mode: "create" | "edit";
  projectId?: string;
  name: string;
  active_env: EnvName;
  environments: Partial<Record<EnvName, string>>;
  sharedSuite: {
    name: string;
    judgeModel: string;
    judgeLocation: string;
    judgeProjectId: string;
    rubricMd: string;
    applyToAllEnvs: boolean;
  };
  envSuiteConfigs: Partial<
    Record<
      EnvName,
      {
        suiteId: string | null;
        suiteName: string;
        endpoint: string;
        resolvedEndpoint?: string;
        authOverride: string;
        requestOverride: string;
        responseOverride: string;
        sourceTarget?: string;
        displayName?: string;
        extraConfig: Record<string, unknown>;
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
  activeSuiteId?: string;
  availableModels?: ModelOption[];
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
  suiteId: string | null;
  suiteName: string;
  extraConfig: Record<string, unknown>;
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
  suiteId: null,
  suiteName: "",
  extraConfig: {},
});

const API_ROOT = apiUrl("/api");

function inferProjectName(envs: Partial<Record<EnvName, string>>): string {
  for (const env of ENV_ORDER) {
    const val = (envs[env] || "").trim();
    if (!val) continue;
    const tail = val.split("/").filter(Boolean).pop();
    if (tail) return tail;
  }
  return "New Project";
}

export function ProjectConfigForm({
  variant = "modal",
  active = true,
  mode,
  project,
  activeEnv = "dev",
  activeSuiteId,
  availableModels = DEFAULT_MODEL_OPTIONS,
  cancelHref = "/?pick=1",
  onClose,
  onSaveConfig,
  onDeleteProject,
}: ProjectConfigFormProps) {
  const [name, setName] = useState("");
  const [autoFilledName, setAutoFilledName] = useState("");
  const [defaultEnv, setDefaultEnv] = useState<EnvName>("dev");
  const [envTab, setEnvTab] = useState<EnvName>("dev");

  // Project / Shared Eval Suite Config Fields
  const [suiteName, setSuiteName] = useState("");
  const [judgeModel, setJudgeModel] = useState(DEFAULT_JUDGE_MODEL_ID);
  const [judgeLocation, setJudgeLocation] = useState("global");
  const [judgeProjectId, setJudgeProjectId] = useState("");
  const [rubricMd, setRubricMd] = useState("");
  const [showRubric, setShowRubric] = useState(false);
  const [applyToAllEnvs, setApplyToAllEnvs] = useState(true);

  const judgeModelOptions = useMemo(
    () => resolveJudgeModelOptions(availableModels, judgeModel),
    [availableModels, judgeModel]
  );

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

  const [loadingSuites, setLoadingSuites] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Initialize form state & fetch per-env suite configs when editing
  useEffect(() => {
    if (!active) return;
    setError(null);
    setConfirmDelete(false);
    setBrowserOpen(mode === "create" && variant === "page");
    setShowRubric(false);

    if (mode === "create" || !project) {
      setName("");
      setAutoFilledName("");
      setDefaultEnv("dev");
      setEnvTab("dev");
      setSuiteName("Default Eval Suite");
      setJudgeModel(DEFAULT_JUDGE_MODEL_ID);
      setJudgeLocation("global");
      setJudgeProjectId("");
      setRubricMd("");
      setApplyToAllEnvs(true);
      setTabStates({
        sbx: EMPTY_TAB(),
        dev: EMPTY_TAB(),
        uat: EMPTY_TAB(),
        prod: EMPTY_TAB(),
      });
      setBrowseTargetPath(undefined);
      setBrowseTrigger(0);
      setLoadingSuites(false);
      return;
    }

    const initialTab: EnvName = project.configured_envs.includes(activeEnv)
      ? activeEnv
      : project.active_env || project.configured_envs[0] || "dev";

    setName(project.name);
    setAutoFilledName("");
    setDefaultEnv(project.active_env || initialTab);
    setEnvTab(initialTab);
    setApplyToAllEnvs(true);

    const baseTabs: Record<EnvName, EnvTabState> = {
      sbx: { ...EMPTY_TAB(), repoPath: project.environments.sbx || "" },
      dev: { ...EMPTY_TAB(), repoPath: project.environments.dev || "" },
      uat: { ...EMPTY_TAB(), repoPath: project.environments.uat || "" },
      prod: { ...EMPTY_TAB(), repoPath: project.environments.prod || "" },
    };
    setTabStates(baseTabs);
    setBrowseTargetPath(baseTabs[initialTab].repoPath || undefined);

    let mounted = true;
    setLoadingSuites(true);

    Promise.all(
      project.configured_envs.map(async (env) => {
        const params = new URLSearchParams({ env });
        if (env === activeEnv && activeSuiteId) {
          params.set("suite_id", activeSuiteId);
        }
        const res = await fetch(
          apiUrl(
            `/api/projects/${encodeURIComponent(
              project.id
            )}/eval/overview?${params.toString()}`
          )
        );
        if (!res.ok) return [env, null, null] as const;
        const ov = (await res.json()) as EvalOverview;
        let fullSuite: EvalSuiteFull | null = null;
        if (ov.active_suite?.id) {
          const sRes = await fetch(
            apiUrl(
              `/api/projects/${encodeURIComponent(
                project.id
              )}/eval/suites/${encodeURIComponent(ov.active_suite.id)}`
            )
          );
          if (sRes.ok) {
            const sJson = await sRes.json();
            fullSuite = (sJson.suite as EvalSuiteFull) || null;
          }
        }
        return [env, ov, fullSuite] as const;
      })
    )
      .then((results) => {
        if (!mounted) return;
        const nextTabs: Record<EnvName, EnvTabState> = {
          sbx: { ...baseTabs.sbx },
          dev: { ...baseTabs.dev },
          uat: { ...baseTabs.uat },
          prod: { ...baseTabs.prod },
        };
        let primarySuite: EvalSuiteFull | null = null;
        let primaryOverview: EvalOverview | null = null;

        for (const [env, ov, fullSuite] of results) {
          if (!ov) continue;
          const cfg = (fullSuite?.config || ov.config || {}) as Record<
            string,
            unknown
          >;
          const endpointVal = String(
            cfg.endpoint || ov.active_suite?.endpoint || ""
          );
          const overrides = extractOverrideModesFromConfig({
            ...cfg,
            endpoint: endpointVal,
          });
          nextTabs[env] = {
            ...nextTabs[env],
            endpoint: endpointVal,
            authOverride: overrides.authOverride,
            requestOverride: overrides.requestOverride,
            responseOverride: overrides.responseOverride,
            sourceTarget: String(cfg.source_target || ""),
            displayName: String(cfg.display_name || ""),
            suiteId: ov.active_suite?.id || null,
            suiteName: ov.active_suite?.name || "",
            extraConfig: cfg,
          };
          if (env === initialTab) {
            primarySuite = fullSuite;
            primaryOverview = ov;
          } else if (!primarySuite && fullSuite) {
            primarySuite = fullSuite;
            primaryOverview = ov;
          }
        }

        setTabStates(nextTabs);
        const cfg = (primarySuite?.config ||
          primaryOverview?.config ||
          {}) as Record<string, unknown>;
        const judgeCfg = (cfg.judge || {}) as Record<string, unknown>;

        setSuiteName(
          primarySuite?.name ||
            primaryOverview?.active_suite?.name ||
            "Default Eval Suite"
        );
        setJudgeModel(String(judgeCfg.model || DEFAULT_JUDGE_MODEL_ID));
        setJudgeLocation(String(judgeCfg.location || "global"));
        setJudgeProjectId(String(judgeCfg.project_id || ""));
        const rubric =
          primarySuite?.rubric_md || primaryOverview?.rubric_preview || "";
        setRubricMd(rubric);
        if (rubric.trim()) setShowRubric(false);
      })
      .catch((err) => {
        if (mounted) {
          setError(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => {
        if (mounted) setLoadingSuites(false);
      });

    return () => {
      mounted = false;
    };
  }, [active, variant, mode, project, activeEnv, activeSuiteId]);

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

  const configuredEnvs = ENV_ORDER.filter(
    (e) => tabStates[e].repoPath.trim().length > 0
  );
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
    for (const env of ENV_ORDER) {
      const val = tabStates[env].repoPath.trim();
      if (val) cleanedEnvs[env] = val;
    }
    if (Object.keys(cleanedEnvs).length === 0) {
      setError(
        "Please configure at least one environment repository path in the tabs below."
      );
      return;
    }

    for (const env of ENV_ORDER) {
      if (!cleanedEnvs[env]) continue;
      const ep = tabStates[env].endpoint.trim();
      if (ep) {
        const det = detectEndpointTarget(ep);
        if (det.targetKind === "invalid" && det.error) {
          setEnvTab(env);
          setError(`${env.toUpperCase()} endpoint: ${det.error}`);
          return;
        }
      }
    }

    const chosenActiveEnv: EnvName = cleanedEnvs[defaultEnv]
      ? defaultEnv
      : (ENV_ORDER.find((env) => Boolean(cleanedEnvs[env])) as EnvName);
    const targetName = name.trim() || inferProjectName(cleanedEnvs);

    const envSuiteConfigs: ProjectConfigSavePayload["envSuiteConfigs"] = {};
    for (const env of ENV_ORDER) {
      if (!cleanedEnvs[env]) continue;
      envSuiteConfigs[env] = {
        suiteId: tabStates[env].suiteId,
        suiteName:
          tabStates[env].suiteName || suiteName.trim() || "Default Eval Suite",
        endpoint: tabStates[env].endpoint.trim(),
        resolvedEndpoint: tabStates[env].resolvedEndpoint || undefined,
        authOverride: tabStates[env].authOverride,
        requestOverride: tabStates[env].requestOverride,
        responseOverride: tabStates[env].responseOverride,
        sourceTarget: tabStates[env].sourceTarget || undefined,
        displayName: tabStates[env].displayName || undefined,
        extraConfig: tabStates[env].extraConfig,
      };
    }

    setSaving(true);
    setError(null);
    try {
      await onSaveConfig({
        mode,
        projectId: mode === "edit" ? project?.id : undefined,
        name: targetName,
        active_env: chosenActiveEnv,
        environments: cleanedEnvs,
        sharedSuite: {
          name: suiteName.trim() || "Default Eval Suite",
          judgeModel: judgeModel.trim() || DEFAULT_JUDGE_MODEL_ID,
          judgeLocation: judgeLocation.trim() || "global",
          judgeProjectId: judgeProjectId.trim(),
          rubricMd,
          applyToAllEnvs,
        },
        envSuiteConfigs,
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

  return (
    <form
      onClick={(e) => e.stopPropagation()}
      onSubmit={handleSubmit}
      className={
        isPage
          ? "card mx-auto flex w-full max-w-3xl flex-col gap-4 p-6"
          : "modal-panel flex max-h-[92vh] max-w-3xl flex-col gap-4 overflow-y-auto p-6"
      }
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="white-on-solar flex size-10 shrink-0 items-center justify-center rounded-xl shadow-xs">
            {mode === "edit" ? (
              <Settings2 className="size-5 shrink-0" aria-hidden="true" />
            ) : (
              <FolderPlus className="size-5 shrink-0" aria-hidden="true" />
            )}
          </div>
          <div>
            <h1 className={isPage ? "text-page-title" : "text-section-title"}>
              {mode === "edit"
                ? `Project & Eval Settings — ${project?.name || ""}`
                : "Create New Project"}
            </h1>
            <p className="hint-text mt-0.5">
              Configure judge defaults and per-environment repository paths &amp; agent endpoints.
            </p>
          </div>
        </div>

        {!isPage && onClose && (
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            aria-label="Close modal"
            className="btn btn-sm btn-icon btn-ghost shrink-0"
          >
            <X className="size-4 shrink-0" aria-hidden="true" />
          </button>
        )}
      </div>

      {error && (
        <div className="alert alert-danger items-start gap-3 text-xs">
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
      )}

      {/* TOP SECTION: Project-Level & Judge Config */}
      <div className="space-y-3 rounded-xl border border-bea-border bg-bea-surface-subtle p-4">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-bold tracking-wide text-bea-text-strong uppercase">
            Project &amp; Eval Judge Defaults
          </span>
          {loadingSuites && (
            <span className="hint-text inline-flex items-center gap-1.5">
              <Loader2
                className="size-3.5 shrink-0 animate-spin text-solar-red"
                aria-hidden="true"
              />
              <span>Loading suite settings...</span>
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="sm:col-span-2">
            <label className="mb-1 block text-xs font-semibold text-bea-text-strong">
              Project Name *
            </label>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. AskHR, AskLegal"
              className="input input-sm"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-bea-text-strong">
              Active Environment
            </label>
            <select
              value={defaultEnv}
              onChange={(e) => setDefaultEnv(e.target.value as EnvName)}
              className="select select-sm font-semibold"
            >
              {ENV_ORDER.map((env) => (
                <option
                  key={env}
                  value={env}
                  disabled={
                    configuredEnvs.length > 0 && !tabStates[env].repoPath.trim()
                  }
                >
                  {ENV_LABELS[env].toUpperCase() !== env.toUpperCase()
                    ? `${env.toUpperCase()} (${ENV_LABELS[env]})`
                    : env.toUpperCase()}
                  {!tabStates[env].repoPath.trim() ? " — empty" : ""}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
          <div className="sm:col-span-2">
            <label className="mb-1 block text-xs font-semibold text-bea-text-strong">
              Eval Suite Name
            </label>
            <input
              type="text"
              value={suiteName}
              onChange={(e) => setSuiteName(e.target.value)}
              placeholder="Default Eval Suite"
              className="input input-sm"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-bea-text-strong">
              Judge Model
            </label>
            <select
              value={judgeModel}
              onChange={(e) => setJudgeModel(e.target.value)}
              className="select select-sm font-mono"
            >
              {judgeModelOptions.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-bea-text-strong">
              Judge Location
            </label>
            <input
              type="text"
              value={judgeLocation}
              onChange={(e) => setJudgeLocation(e.target.value)}
              className="input input-sm font-mono"
            />
          </div>
        </div>

        <div>
          <label className="mb-1 block text-xs font-semibold text-bea-text-strong">
            Vertex Judge Project ID
          </label>
          <input
            type="text"
            value={judgeProjectId}
            onChange={(e) => setJudgeProjectId(e.target.value)}
            placeholder="Optional (defaults to active gcloud / GOOGLE_CLOUD_PROJECT)"
            className="input input-sm font-mono"
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
          <button
            type="button"
            aria-expanded={showRubric}
            onClick={() => setShowRubric((v) => !v)}
            className="btn btn-sm btn-ghost px-2 text-xs text-bea-text-strong"
          >
            {showRubric ? (
              <ChevronUp className="size-3.5 shrink-0" aria-hidden="true" />
            ) : (
              <ChevronDown className="size-3.5 shrink-0" aria-hidden="true" />
            )}
            <span>
              Domain Judge Rubric (Markdown)
              {rubricMd.trim() ? " · configured" : ""}
            </span>
          </button>

          <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-bea-text-primary">
            <input
              type="checkbox"
              checked={applyToAllEnvs}
              onChange={(e) => setApplyToAllEnvs(e.target.checked)}
              className="checkbox"
            />
            <span>Sync judge &amp; rubric across configured environments</span>
          </label>
        </div>

        {showRubric && (
          <textarea
            rows={4}
            value={rubricMd}
            onChange={(e) => setRubricMd(e.target.value)}
            placeholder="Domain-specific evaluation criteria for LLM-as-a-Judge..."
            className="textarea font-mono text-xs"
          />
        )}
      </div>

      {/* BOTTOM SECTION: Tabbed Environment Container (SBX / DEV / UAT / PROD) */}
      <div className="overflow-hidden rounded-xl border border-bea-border bg-bea-card">
        <div
          className="tabs-list overflow-x-auto bg-bea-surface-subtle px-3"
          role="tablist"
          aria-label="Environment Configuration Tabs"
        >
          {ENV_ORDER.map((env) => {
            const isSelected = envTab === env;
            const hasRepo = Boolean(tabStates[env].repoPath.trim());
            const hasEndpoint = Boolean(tabStates[env].endpoint.trim());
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
                {hasRepo && (
                  <span
                    title={
                      hasEndpoint
                        ? "Repo path & endpoint configured"
                        : "Repo path configured (no endpoint)"
                    }
                    className={`size-2 shrink-0 rounded-full ${
                      hasEndpoint ? "bg-bea-emerald" : "bg-solar-orange"
                    }`}
                  />
                )}
              </button>
            );
          })}
        </div>

        <div className="space-y-3.5 p-4" role="tabpanel">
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
                  {currentTab.repoPath.trim() ? "Configured" : "Not set"}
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
                    [envTab]: { ...prev[envTab], repoPath: e.target.value },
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
                title={browserOpen ? "Hide folder browser" : "Browse folders"}
                aria-label={
                  browserOpen ? "Hide folder browser" : "Browse folders"
                }
                className={`btn btn-sm btn-icon shrink-0 ${
                  browserOpen ? "btn-primary" : "btn-secondary"
                }`}
              >
                <FolderOpen className="size-3.5 shrink-0" aria-hidden="true" />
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
                  envTab === "uat" || envTab === "prod" ? "teal" : "brand"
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
                const changed = nextValue.trim() !== prevTab.endpoint.trim();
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
            onResolvedRemote={(resolved) =>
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
              }))
            }
          />
        </div>
      </div>

      {/* Footer */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-bea-border pt-3">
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
