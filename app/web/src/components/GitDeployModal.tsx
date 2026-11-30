"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeftRight,
  CheckCircle2,
  GitBranch,
  Lock,
  RefreshCw,
  Rocket,
  ShieldCheck,
  X,
} from "lucide-react";
import { apiUrl } from "@/lib/basePath";
import {
  ENV_ORDER,
  type CompareEnvsResult,
  type DeployMode,
  type DeployPreview,
  type DeployResult,
  type EnvName,
  type ProjectSummary,
  type TargetEnv,
  type WorkspaceGitInfo,
} from "@/lib/types";
import { DiffViewer } from "./DiffViewer";

type ModalTab = "inspect" | "compare" | "deploy";

interface GitDeployModalProps {
  open: boolean;
  onClose: () => void;
  project: ProjectSummary | null;
  activeEnv: EnvName;
  gitInfoByEnv: Partial<Record<EnvName, WorkspaceGitInfo>>;
  loading: boolean;
  onRefresh: () => void;
  onDeployed: () => void;
}

export function GitDeployModal({
  open,
  onClose,
  project,
  activeEnv,
  gitInfoByEnv,
  loading,
  onRefresh,
  onDeployed,
}: GitDeployModalProps) {
  const configuredEnvs = useMemo(
    () => project?.configured_envs ?? [],
    [project?.configured_envs]
  );

  const [tab, setTab] = useState<ModalTab>("inspect");

  // Inspect tab state
  const [inspectEnv, setInspectEnv] = useState<EnvName>(activeEnv);

  // Compare tab state
  const [compareSourceEnv, setCompareSourceEnv] = useState<EnvName>("dev");
  const [compareTargetEnv, setCompareTargetEnv] = useState<EnvName>("uat");
  const [compareIncludeConfigPy, setCompareIncludeConfigPy] = useState(false);
  const [compareData, setCompareData] = useState<CompareEnvsResult | null>(null);
  const [compareLoading, setCompareLoading] = useState(false);
  const [compareError, setCompareError] = useState<string | null>(null);

  // Deploy tab state
  const [targetEnv, setTargetEnv] = useState<TargetEnv>(activeEnv);
  const [sourceEnv, setSourceEnv] = useState<TargetEnv | "">("");
  const [deployLoading, setDeployLoading] = useState(false);
  const [preview, setPreview] = useState<DeployPreview | null>(null);
  const [selectedFiles, setSelectedFiles] = useState<string[]>([]);
  const [includeConfigPy, setIncludeConfigPy] = useState(false);
  const [deployMode, setDeployMode] = useState<DeployMode>("auto");
  const [forceOverwrite, setForceOverwrite] = useState(false);
  const [commitMessage, setCommitMessage] = useState("");
  const commitMessageTouchedRef = useRef(false);
  const [executing, setExecuting] = useState(false);
  const [result, setResult] = useState<DeployResult | null>(null);
  const [deployError, setDeployError] = useState<string | null>(null);

  // Reset modal state on open
  useEffect(() => {
    if (!open) return;
    const defaultEnv: EnvName = configuredEnvs.includes(activeEnv)
      ? activeEnv
      : configuredEnvs[0] || "dev";
    setTab("inspect");
    setInspectEnv(defaultEnv);
    setTargetEnv(defaultEnv);
    setSourceEnv("");
    setCommitMessage("");
    commitMessageTouchedRef.current = false;
    setIncludeConfigPy(false);
    setDeployMode("auto");
    setForceOverwrite(false);
    setResult(null);
    setDeployError(null);
    setCompareError(null);
  }, [open, activeEnv, project?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Ensure compare source/target stay valid
  useEffect(() => {
    if (!open || configuredEnvs.length < 2) return;
    if (!configuredEnvs.includes(compareTargetEnv)) {
      setCompareTargetEnv(configuredEnvs[configuredEnvs.length - 1]);
    }
    if (
      !configuredEnvs.includes(compareSourceEnv) ||
      compareSourceEnv === compareTargetEnv
    ) {
      const other = configuredEnvs.find((e) => e !== compareTargetEnv);
      if (other) setCompareSourceEnv(other);
    }
  }, [open, configuredEnvs, compareSourceEnv, compareTargetEnv]);

  // Escape closes modal
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !executing) onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, executing, onClose]);

  const loadComparison = useCallback(async () => {
    if (
      !project ||
      configuredEnvs.length < 2 ||
      compareSourceEnv === compareTargetEnv
    ) {
      return;
    }
    setCompareLoading(true);
    setCompareError(null);
    try {
      const res = await fetch(
        apiUrl(
          `/api/projects/${encodeURIComponent(
            project.id
          )}/compare?source_env=${compareSourceEnv}&target_env=${compareTargetEnv}&include_config_py=${compareIncludeConfigPy}`
        )
      );
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.detail || "Failed to compare environments");
      }
      setCompareData(data as CompareEnvsResult);
    } catch (err) {
      setCompareError(err instanceof Error ? err.message : String(err));
    } finally {
      setCompareLoading(false);
    }
  }, [
    project,
    configuredEnvs.length,
    compareSourceEnv,
    compareTargetEnv,
    compareIncludeConfigPy,
  ]);

  useEffect(() => {
    if (open && tab === "compare") {
      void loadComparison();
    }
  }, [open, tab, loadComparison]);

  const loadDeployPreview = useCallback(async () => {
    if (!open || !project || tab !== "deploy") return;
    setDeployLoading(true);
    setDeployError(null);
    try {
      const params = new URLSearchParams({
        target_env: targetEnv,
        include_config_py: String(includeConfigPy),
        deploy_mode: deployMode,
        force_overwrite: String(forceOverwrite),
      });
      if (sourceEnv && sourceEnv !== targetEnv) {
        params.set("source_env", sourceEnv);
      }
      const res = await fetch(
        apiUrl(
          `/api/projects/${encodeURIComponent(
            project.id
          )}/deploy/preview?${params.toString()}`
        )
      );
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.detail || "Failed to load deploy preview");
      }
      const prev = data as DeployPreview;
      setPreview(prev);
      setSelectedFiles(prev.changed_files.map((f) => f.path));
      if (!commitMessageTouchedRef.current) {
        setCommitMessage(prev.suggested_commit_message);
      }
    } catch (err) {
      setDeployError(err instanceof Error ? err.message : String(err));
    } finally {
      setDeployLoading(false);
    }
  }, [
    open,
    project,
    tab,
    targetEnv,
    sourceEnv,
    includeConfigPy,
    deployMode,
    forceOverwrite,
  ]);

  useEffect(() => {
    if (open && tab === "deploy" && !result) {
      void loadDeployPreview();
    }
  }, [open, tab, result, loadDeployPreview]);

  if (!open || !project) return null;

  const shownEnv: EnvName = configuredEnvs.includes(inspectEnv)
    ? inspectEnv
    : configuredEnvs[0] || "dev";
  const shownGit = gitInfoByEnv[shownEnv] || null;
  const envLabel = targetEnv.toUpperCase();
  const availSources = (preview?.available_source_envs || []).filter(
    (e) => e !== targetEnv
  );
  const directConflictCount =
    preview?.direct_target_files?.length ??
    preview?.direct_uat_files?.length ??
    0;
  const directConflictFiles =
    preview?.direct_target_files ?? preview?.direct_uat_files ?? [];
  const canSubmit =
    Boolean(preview?.can_deploy) &&
    !executing &&
    !result &&
    (selectedFiles.length > 0 || (preview?.unpushed_commits.length ?? 0) > 0) &&
    (selectedFiles.length === 0 || commitMessage.trim().length > 0);

  const toggleFile = (filePath: string) => {
    setSelectedFiles((prev) =>
      prev.includes(filePath)
        ? prev.filter((p) => p !== filePath)
        : [...prev, filePath]
    );
  };

  const handleDeploy = async () => {
    if (!preview || !preview.can_deploy) return;
    setExecuting(true);
    setDeployError(null);
    try {
      const res = await fetch(
        apiUrl(`/api/projects/${encodeURIComponent(project.id)}/deploy/execute`),
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            target_env: targetEnv,
            source_env: sourceEnv || preview.source_env || undefined,
            commit_message: commitMessage,
            selected_files: selectedFiles,
            include_config_py: includeConfigPy,
            deploy_mode: deployMode,
            force_overwrite: forceOverwrite,
          }),
        }
      );
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.detail || "Deploy push failed");
      }
      setResult(data as DeployResult);
      onDeployed();
    } catch (err) {
      setDeployError(err instanceof Error ? err.message : String(err));
    } finally {
      setExecuting(false);
    }
  };

  const handleRefreshTab = () => {
    if (tab === "compare") {
      void loadComparison();
    } else if (tab === "deploy") {
      setResult(null);
      void loadDeployPreview();
    } else {
      onRefresh();
    }
  };

  const isRefreshing = loading || compareLoading || deployLoading;

  return (
    <div
      onClick={() => {
        if (!executing) onClose();
      }}
      className="modal-backdrop"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="modal-panel flex max-h-[90vh] max-w-4xl flex-col overflow-hidden p-0"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-bea-border px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-2.5">
            {tab === "deploy" ? (
              <Rocket className="size-4 shrink-0 text-solar-red" />
            ) : tab === "compare" ? (
              <ArrowLeftRight className="size-4 shrink-0 text-bea-teal" />
            ) : (
              <GitBranch className="size-4 shrink-0 text-solar-red" />
            )}
            <div className="min-w-0">
              <h2 className="truncate text-section-title text-sm leading-tight">
                {project.name} — Git &amp; Deploy
              </h2>
              <p className="truncate text-xs text-bea-text-secondary">
                {tab === "inspect" ? (
                  <>
                    Path{" "}
                    <code className="text-bea-text-strong">
                      {shownGit?.service_subpath || "."}
                    </code>{" "}
                    · branch{" "}
                    <code className="font-semibold text-bea-teal">
                      {shownGit?.branch || "unknown"}
                    </code>
                  </>
                ) : tab === "compare" ? (
                  <>
                    Compare {compareSourceEnv.toUpperCase()} →{" "}
                    {compareTargetEnv.toUpperCase()}
                  </>
                ) : (
                  <>
                    Stage scoped service files and push to {envLabel}
                  </>
                )}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={handleRefreshTab}
              disabled={isRefreshing || executing}
              title="Refresh git diff & preview"
              aria-label="Refresh"
              className="btn btn-sm btn-icon btn-secondary"
            >
              <RefreshCw
                className={`size-3.5 shrink-0 ${
                  isRefreshing ? "animate-spin" : ""
                }`}
              />
            </button>
            <button
              type="button"
              onClick={onClose}
              disabled={executing}
              title="Close modal"
              aria-label="Close"
              className="btn btn-sm btn-icon btn-ghost"
            >
              <X className="size-4 shrink-0" />
            </button>
          </div>
        </div>

        {/* Top Modal Tabs */}
        <div
          className="tabs-list bg-bea-surface-subtle px-5"
          role="tablist"
          aria-label="Git and Deploy Views"
        >
          <button
            type="button"
            role="tab"
            aria-selected={tab === "inspect"}
            onClick={() => setTab("inspect")}
            className="tab-item text-xs"
          >
            <GitBranch className="size-3.5 shrink-0" />
            <span>Inspect Changes</span>
          </button>

          {configuredEnvs.length >= 2 && (
            <button
              type="button"
              role="tab"
              aria-selected={tab === "compare"}
              onClick={() => setTab("compare")}
              className="tab-item text-xs"
            >
              <ArrowLeftRight className="size-3.5 shrink-0" />
              <span>Compare Envs</span>
            </button>
          )}

          <button
            type="button"
            role="tab"
            aria-selected={tab === "deploy"}
            onClick={() => setTab("deploy")}
            className="tab-item text-xs"
          >
            <Rocket className="size-3.5 shrink-0" />
            <span>Deploy / Promote</span>
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-4 overflow-y-auto bg-bea-canvas/40 p-5">
          {tab === "inspect" && (
            <>
              {/* Env Switcher */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-bea-border bg-bea-card px-3.5 py-2.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  {ENV_ORDER.filter((e) => configuredEnvs.includes(e)).map(
                    (env) => {
                      const dirty =
                        gitInfoByEnv[env]?.changed_files.length ??
                        project.env_git?.[env]?.dirty_count ??
                        0;
                      const unpushed =
                        gitInfoByEnv[env]?.unpushed_commits.length ??
                        project.env_git?.[env]?.unpushed_count ??
                        0;
                      const isSelected = shownEnv === env;
                      return (
                        <button
                          key={env}
                          type="button"
                          onClick={() => setInspectEnv(env)}
                          className={`btn btn-sm uppercase ${
                            isSelected ? "btn-primary" : "btn-secondary"
                          }`}
                        >
                          <span>{env}</span>
                          {(dirty > 0 || unpushed > 0) && (
                            <span
                              className={`size-1.5 shrink-0 rounded-full ${
                                isSelected ? "bg-white" : "bg-solar-orange"
                              }`}
                              title={`${dirty} modified, ${unpushed} unpushed`}
                            />
                          )}
                        </button>
                      );
                    }
                  )}
                </div>

                {shownGit?.remote_url && (
                  <code
                    title={shownGit.remote_url}
                    className="max-w-sm truncate font-mono text-[11px] text-bea-blue"
                  >
                    {shownGit.remote_url}
                  </code>
                )}
              </div>

              {shownGit && shownGit.unpushed_commits.length > 0 && (
                <div className="rounded-xl border border-solar-orange/40 bg-solar-orange/10 p-3.5">
                  <div className="text-xs font-semibold text-bea-burgundy">
                    Unpushed Local Commits ({shownGit.unpushed_commits.length})
                  </div>
                  <ul className="mt-1.5 space-y-1 font-mono text-[11px] text-bea-text-primary">
                    {shownGit.unpushed_commits.map((c, idx) => (
                      <li key={idx}>{c}</li>
                    ))}
                  </ul>
                </div>
              )}

              <div>
                <h3 className="mb-2 text-xs font-semibold tracking-wide text-bea-text-secondary uppercase">
                  Modified Service Files ({shownGit?.changed_files.length ?? 0})
                </h3>
                {shownGit && shownGit.changed_files.length > 0 ? (
                  <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                    {shownGit.changed_files.map((f) => (
                      <div
                        key={f.path}
                        className="flex items-center gap-2 rounded-lg border border-bea-border bg-bea-card px-2.5 py-1.5 text-xs"
                      >
                        <span className="font-mono text-[11px] font-bold text-solar-orange">
                          {f.status}
                        </span>
                        <span className="truncate font-mono text-bea-text-strong">
                          {f.path}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-bea-text-secondary">
                    Working tree clean for {shownEnv.toUpperCase()}.
                  </p>
                )}
              </div>

              <div>
                <h3 className="mb-2 text-xs font-semibold tracking-wide text-bea-text-secondary uppercase">
                  Unified Diff
                </h3>
                <DiffViewer
                  diff={shownGit?.diff || ""}
                  maxHeightClass="max-h-[48vh]"
                />
              </div>
            </>
          )}

          {tab === "compare" && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-bea-border bg-bea-card p-3.5 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-bea-text-secondary">
                    Source
                  </span>
                  <select
                    value={compareSourceEnv}
                    onChange={(e) =>
                      setCompareSourceEnv(e.target.value as EnvName)
                    }
                    className="select select-sm w-auto font-bold uppercase"
                  >
                    {configuredEnvs.map((e) => (
                      <option
                        key={e}
                        value={e}
                        disabled={e === compareTargetEnv}
                      >
                        {e.toUpperCase()}
                      </option>
                    ))}
                  </select>
                  <span className="font-bold text-bea-text-secondary">→</span>
                  <span className="font-semibold text-bea-text-secondary">
                    Target
                  </span>
                  <select
                    value={compareTargetEnv}
                    onChange={(e) =>
                      setCompareTargetEnv(e.target.value as EnvName)
                    }
                    className="select select-sm w-auto font-bold uppercase"
                  >
                    {configuredEnvs.map((e) => (
                      <option
                        key={e}
                        value={e}
                        disabled={e === compareSourceEnv}
                      >
                        {e.toUpperCase()}
                      </option>
                    ))}
                  </select>
                </div>

                <label className="flex cursor-pointer items-center gap-1.5 font-medium text-bea-text-primary">
                  <input
                    type="checkbox"
                    checked={compareIncludeConfigPy}
                    onChange={(e) =>
                      setCompareIncludeConfigPy(e.target.checked)
                    }
                    className="checkbox"
                  />
                  <span>
                    Include <code>src/config.py</code>
                  </span>
                </label>
              </div>

              {compareError && (
                <div className="alert border-solar-red/40 bg-bea-coral/20 text-xs text-bea-burgundy">
                  {compareError}
                </div>
              )}

              {compareLoading ? (
                <div className="py-12 text-center text-xs text-bea-text-secondary">
                  Comparing {compareSourceEnv.toUpperCase()} and{" "}
                  {compareTargetEnv.toUpperCase()}...
                </div>
              ) : compareData ? (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-bea-border bg-bea-card px-4 py-3 text-xs">
                    <div className="flex flex-wrap items-center gap-3">
                      <span
                        className={`inline-flex items-center gap-1.5 font-semibold ${
                          compareData.in_sync
                            ? "text-bea-teal"
                            : "text-solar-orange"
                        }`}
                      >
                        <span
                          className={`size-2 shrink-0 rounded-full ${
                            compareData.in_sync
                              ? "bg-bea-emerald"
                              : "bg-solar-orange"
                          }`}
                        />
                        <span>
                          {compareData.in_sync
                            ? "In Sync"
                            : `${compareData.changed_files.length} differing · ${compareData.target_only_files.length} target-only`}
                        </span>
                      </span>
                      <span className="text-bea-text-secondary">
                        Branches:{" "}
                        <code className="text-bea-text-strong">
                          {compareData.source_branch || "?"}
                        </code>{" "}
                        →{" "}
                        <code className="text-bea-text-strong">
                          {compareData.target_branch || "?"}
                        </code>
                      </span>
                    </div>
                    {compareData.protected_files.length > 0 && (
                      <span className="inline-flex items-center gap-1 text-bea-teal">
                        <Lock className="size-3.5 shrink-0" />
                        <code>src/config.py</code> excluded
                      </span>
                    )}
                  </div>

                  {(compareData.changed_files.length > 0 ||
                    compareData.target_only_files.length > 0) && (
                    <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                      {compareData.changed_files.map((f) => (
                        <div
                          key={f.path}
                          className="flex items-center gap-2 rounded-lg border border-bea-border bg-bea-card px-2.5 py-1.5 text-xs"
                        >
                          <span className="font-mono text-[11px] font-bold text-solar-orange">
                            {f.status}
                          </span>
                          <span className="truncate font-mono text-bea-text-strong">
                            {f.path}
                          </span>
                        </div>
                      ))}
                      {compareData.target_only_files.map((p) => (
                        <div
                          key={p}
                          className="flex items-center gap-2 rounded-lg border border-bea-border bg-bea-card px-2.5 py-1.5 text-xs"
                        >
                          <span className="font-mono text-[10px] font-bold text-solar-red">
                            TARGET
                          </span>
                          <span className="truncate font-mono text-bea-text-strong">
                            {p}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  <DiffViewer
                    diff={compareData.diff}
                    emptyMessage={`${compareSourceEnv.toUpperCase()} and ${compareTargetEnv.toUpperCase()} are identical.`}
                    maxHeightClass="max-h-[45vh]"
                  />
                </>
              ) : null}
            </>
          )}

          {tab === "deploy" && (
            <>
              {!result && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-bea-border bg-bea-card px-4 py-2.5 text-xs">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-bea-text-secondary">
                      Target:
                    </span>
                    <div className="inline-flex items-center gap-1">
                      {ENV_ORDER.filter((e) => configuredEnvs.includes(e)).map(
                        (env) => (
                          <button
                            key={env}
                            type="button"
                            onClick={() => {
                              setTargetEnv(env);
                              setSourceEnv("");
                              setDeployMode("auto");
                              setForceOverwrite(false);
                              commitMessageTouchedRef.current = false;
                            }}
                            className={`btn btn-sm uppercase ${
                              targetEnv === env
                                ? "btn-primary"
                                : "btn-secondary"
                            }`}
                          >
                            {env}
                          </button>
                        )
                      )}
                    </div>
                  </div>

                  {availSources.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-semibold text-bea-text-secondary">
                        Mode:
                      </span>
                      {(
                        [
                          ["auto", "Auto"],
                          ["direct_push", `Push Direct`],
                          ["promote", "Promote From"],
                        ] as const
                      ).map(([value, label]) => {
                        const selected =
                          deployMode === value ||
                          (value === "promote" &&
                            deployMode === "promote_from_dev");
                        return (
                          <button
                            key={value}
                            type="button"
                            onClick={() => {
                              setDeployMode(value);
                              if (value !== "promote") setForceOverwrite(false);
                            }}
                            className={`btn btn-sm ${
                              selected ? "btn-primary" : "btn-secondary"
                            }`}
                          >
                            {label}
                          </button>
                        );
                      })}

                      {(deployMode === "promote" ||
                        deployMode === "auto" ||
                        preview?.mode === "promote" ||
                        preview?.mode === "promote_from_dev") && (
                        <select
                          value={
                            sourceEnv ||
                            preview?.source_env ||
                            availSources[0] ||
                            ""
                          }
                          onChange={(e) => {
                            setSourceEnv(e.target.value as EnvName);
                            setDeployMode("promote");
                          }}
                          aria-label="Promotion source environment"
                          className="select select-sm w-auto font-bold uppercase"
                        >
                          {availSources.map((src) => (
                            <option key={src} value={src}>
                              {src.toUpperCase()}
                            </option>
                          ))}
                        </select>
                      )}
                    </div>
                  )}
                </div>
              )}

              {deployLoading && (
                <div className="py-12 text-center text-sm text-bea-text-secondary">
                  Computing {envLabel} deploy preview...
                </div>
              )}

              {deployError && (
                <div className="alert border-solar-red/40 bg-bea-coral/20 text-xs text-bea-burgundy">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0 text-solar-red" />
                  <div className="whitespace-pre-wrap">{deployError}</div>
                </div>
              )}

              {result && (
                <div className="space-y-3 rounded-xl border border-bea-emerald/50 bg-bea-emerald/10 p-4">
                  <div className="flex items-center gap-2 text-sm font-bold text-bea-teal">
                    <CheckCircle2 className="size-5 shrink-0 text-bea-emerald" />
                    <span>
                      Pushed to {envLabel} (<code>{result.branch}</code>
                      {result.commit_sha ? ` @ ${result.commit_sha}` : ""})
                    </span>
                  </div>
                  {result.remote_url && (
                    <p className="text-xs text-bea-text-primary">
                      Remote updated:{" "}
                      <code className="text-bea-blue">{result.remote_url}</code>
                    </p>
                  )}
                  <pre className="max-h-56 overflow-auto rounded-lg border border-bea-border bg-bea-card p-3 font-mono text-[11px] text-bea-text-primary">
                    {result.logs.join("\n")}
                  </pre>
                </div>
              )}

              {preview && !result && !deployLoading && (
                <>
                  <div className="grid grid-cols-1 gap-3 rounded-xl border border-bea-border bg-bea-card p-4 text-xs sm:grid-cols-2">
                    <div>
                      <span className="text-bea-text-secondary">
                        Target Remote
                      </span>
                      <div className="mt-0.5 break-all font-mono text-bea-blue">
                        {preview.remote_url || "None"}
                      </div>
                    </div>
                    <div>
                      <span className="text-bea-text-secondary">
                        Scoped Path &amp; Strategy
                      </span>
                      <div className="mt-0.5 flex flex-wrap items-center gap-2 font-mono text-bea-text-strong">
                        <span>
                          {preview.service_subpath}/ (
                          {preview.branch || "unknown"})
                        </span>
                        <span className="font-sans text-[11px] font-semibold text-bea-teal">
                          {preview.mode !== "direct_push"
                            ? `${(preview.source_env || "SRC").toUpperCase()} → ${envLabel}`
                            : `Direct ${envLabel}`}
                        </span>
                      </div>
                    </div>
                  </div>

                  {preview.mode !== "direct_push" &&
                    (preview.has_direct_target_changes ||
                      preview.has_direct_uat_changes) &&
                    directConflictCount > 0 && (
                      <div className="space-y-2 rounded-xl border border-solar-orange/45 bg-solar-orange/10 p-3.5 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="font-semibold text-bea-burgundy">
                            Direct uncommitted changes exist in {envLabel} (
                            {directConflictCount}):{" "}
                            <code className="font-mono text-[11px]">
                              {directConflictFiles.join(", ")}
                            </code>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              setDeployMode("direct_push");
                              setForceOverwrite(false);
                            }}
                            className="btn btn-sm btn-secondary"
                          >
                            Switch to Direct {envLabel} Push
                          </button>
                        </div>
                        {(preview.overlap_conflict_files?.length ?? 0) > 0 && (
                          <label className="flex cursor-pointer items-center gap-2 font-medium text-bea-burgundy">
                            <input
                              type="checkbox"
                              checked={forceOverwrite}
                              onChange={(e) =>
                                setForceOverwrite(e.target.checked)
                              }
                              className="checkbox"
                            />
                            <span>
                              Overwrite overlapping direct {envLabel} edits (
                              <code className="font-mono">
                                {preview.overlap_conflict_files?.join(", ")}
                              </code>
                              ) with{" "}
                              {(preview.source_env || "source").toUpperCase()}{" "}
                              version
                            </span>
                          </label>
                        )}
                      </div>
                    )}

                  {preview.protected_files.length > 0 && (
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-bea-teal/30 bg-bea-teal/5 p-3.5 text-xs">
                      <div className="flex items-start gap-2.5">
                        <Lock className="mt-0.5 size-4 shrink-0 text-bea-teal" />
                        <div>
                          <div className="font-semibold text-bea-teal">
                            Protected {envLabel} Configuration Preserved
                          </div>
                          <p className="mt-0.5 text-bea-text-primary">
                            <code>src/config.py</code> differs between
                            environments and is excluded automatically.
                          </p>
                        </div>
                      </div>
                      <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-[11px] font-medium text-bea-text-primary">
                        <input
                          type="checkbox"
                          checked={includeConfigPy}
                          onChange={(e) => setIncludeConfigPy(e.target.checked)}
                          className="checkbox"
                        />
                        <span>Override &amp; include</span>
                      </label>
                    </div>
                  )}

                  {!preview.can_deploy && preview.blocking_reason && (
                    <div className="alert border-solar-orange/40 bg-solar-orange/10 text-xs text-bea-burgundy">
                      <AlertTriangle className="size-4 shrink-0 text-solar-orange" />
                      <span>{preview.blocking_reason}</span>
                    </div>
                  )}

                  {preview.changed_files.length > 0 && (
                    <div>
                      <h3 className="mb-2 text-xs font-semibold tracking-wide text-bea-text-secondary uppercase">
                        Files to Stage &amp; Push ({selectedFiles.length}/
                        {preview.changed_files.length})
                      </h3>
                      <div className="max-h-36 space-y-1 overflow-y-auto rounded-xl border border-bea-border bg-bea-card p-2">
                        {preview.changed_files.map((f) => (
                          <label
                            key={f.path}
                            className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1 text-xs hover:bg-bea-canvas"
                          >
                            <input
                              type="checkbox"
                              checked={selectedFiles.includes(f.path)}
                              onChange={() => toggleFile(f.path)}
                              className="checkbox"
                            />
                            <span className="font-mono text-[11px] font-bold text-solar-orange">
                              {f.status}
                            </span>
                            <span className="font-mono text-bea-text-strong">
                              {f.path}
                            </span>
                          </label>
                        ))}
                      </div>
                    </div>
                  )}

                  {preview.unpushed_commits.length > 0 && (
                    <div className="rounded-xl border border-bea-border bg-bea-card p-3 text-xs">
                      <div className="font-semibold text-bea-text-strong">
                        Unpushed commits that will also be pushed:
                      </div>
                      <ul className="mt-1 space-y-0.5 font-mono text-[11px] text-bea-text-secondary">
                        {preview.unpushed_commits.map((c, idx) => (
                          <li key={idx}>{c}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  <div>
                    <h3 className="mb-2 text-xs font-semibold tracking-wide text-bea-text-secondary uppercase">
                      Diff Preview
                    </h3>
                    <DiffViewer
                      diff={preview.diff}
                      emptyMessage="No file diffs (only existing unpushed commits will be pushed)."
                      maxHeightClass="max-h-56"
                    />
                  </div>

                  {selectedFiles.length > 0 && (
                    <div>
                      <label className="mb-1.5 block text-xs font-semibold text-bea-text-strong">
                        Commit Message
                      </label>
                      <input
                        type="text"
                        value={commitMessage}
                        onChange={(e) => {
                          commitMessageTouchedRef.current = true;
                          setCommitMessage(e.target.value);
                        }}
                        placeholder={`fix(${preview.service_subpath}): describe your fix`}
                        className="input input-sm text-xs"
                      />
                    </div>
                  )}
                </>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-bea-border bg-bea-card px-5 py-3">
          <div className="flex items-center gap-1.5 text-xs text-bea-text-secondary">
            <ShieldCheck className="size-4 shrink-0 text-bea-emerald" />
            <span>
              {tab === "deploy"
                ? "Sibling monorepo services are excluded from staging"
                : "AI agents cannot run git push — deploy actions are human-only"}
            </span>
          </div>

          <div className="flex items-center gap-2">
            {tab === "inspect" && (
              <>
                <button
                  type="button"
                  onClick={onClose}
                  className="btn btn-sm btn-secondary"
                >
                  Close
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setTargetEnv(shownEnv);
                    setSourceEnv("");
                    setDeployMode("auto");
                    setForceOverwrite(false);
                    commitMessageTouchedRef.current = false;
                    setResult(null);
                    setTab("deploy");
                  }}
                  className="btn btn-sm btn-primary"
                >
                  <Rocket className="size-3.5 shrink-0" />
                  <span className="uppercase">Deploy {shownEnv}</span>
                </button>
              </>
            )}

            {tab === "compare" && (
              <>
                <button
                  type="button"
                  onClick={onClose}
                  className="btn btn-sm btn-secondary"
                >
                  Close
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setTargetEnv(compareTargetEnv);
                    setSourceEnv(compareSourceEnv);
                    setDeployMode("promote");
                    setIncludeConfigPy(compareIncludeConfigPy);
                    setForceOverwrite(false);
                    commitMessageTouchedRef.current = false;
                    setResult(null);
                    setTab("deploy");
                  }}
                  className="btn btn-sm btn-primary"
                >
                  <Rocket className="size-3.5 shrink-0" />
                  <span className="uppercase">
                    Promote {compareSourceEnv} → {compareTargetEnv}
                  </span>
                </button>
              </>
            )}

            {tab === "deploy" && (
              <>
                <button
                  type="button"
                  onClick={onClose}
                  disabled={executing}
                  className="btn btn-sm btn-secondary"
                >
                  {result ? "Close" : "Cancel"}
                </button>
                {!result && (
                  <button
                    type="button"
                    disabled={!canSubmit}
                    onClick={handleDeploy}
                    className="btn btn-sm btn-primary"
                  >
                    <Rocket className="size-3.5 shrink-0" />
                    <span>
                      {executing
                        ? "Committing & Pushing..."
                        : `Push to ${envLabel} (${preview?.branch || "main"})`}
                    </span>
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
