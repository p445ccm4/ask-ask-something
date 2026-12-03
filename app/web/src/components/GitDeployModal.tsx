"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeftRight,
  CheckCircle2,
  GitBranch,
  Info,
  Lock,
  RefreshCw,
  Rocket,
  ShieldCheck,
  X,
} from "lucide-react";
import { apiUrl } from "@/lib/basePath";
import {
  ENV_ORDER,
  type DeployMode,
  type DeployPreview,
  type DeployResult,
  type EnvName,
  type ProjectSummary,
  type TargetEnv,
  type WorkspaceGitInfo,
} from "@/lib/types";
import { DiffViewer } from "./DiffViewer";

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

  useEffect(() => {
    if (!open) return;
    const defaultEnv: EnvName = configuredEnvs.includes(activeEnv)
      ? activeEnv
      : configuredEnvs[0] || "dev";
    setTargetEnv(defaultEnv);
    setSourceEnv("");
    setCommitMessage("");
    commitMessageTouchedRef.current = false;
    setIncludeConfigPy(false);
    setDeployMode("auto");
    setForceOverwrite(false);
    setResult(null);
    setDeployError(null);
  }, [open, activeEnv, project?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !executing) onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, executing, onClose]);

  const loadDeployPreview = useCallback(async () => {
    if (!open || !project) return;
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
        throw new Error(data.detail || "Failed to load git & deploy preview");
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
    targetEnv,
    sourceEnv,
    includeConfigPy,
    deployMode,
    forceOverwrite,
  ]);

  useEffect(() => {
    if (open && !result) {
      void loadDeployPreview();
    }
  }, [open, result, loadDeployPreview]);

  if (!open || !project) return null;

  const envLabel = targetEnv.toUpperCase();
  const availSources = (preview?.available_source_envs || []).filter(
    (e) => e !== targetEnv
  );
  const effectiveMode = preview?.mode ?? (deployMode === "promote" ? "promote" : "direct_push");
  const isPromote = effectiveMode !== "direct_push";
  const resolvedSourceLabel = (
    sourceEnv ||
    preview?.source_env ||
    availSources[0] ||
    ""
  ).toUpperCase();

  const directConflictFiles =
    preview?.direct_target_files ?? preview?.direct_uat_files ?? [];
  const directConflictCount = directConflictFiles.length;
  const targetOnlyFiles = preview?.target_only_files ?? [];
  const protectedFiles = preview?.protected_files ?? [];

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

  const handleRefreshAll = () => {
    setResult(null);
    onRefresh();
    void loadDeployPreview();
  };

  const isRefreshing = loading || deployLoading;
  const headerIcon = isPromote ? (
    <ArrowLeftRight className="size-4 shrink-0 text-bea-teal" />
  ) : (
    <GitBranch className="size-4 shrink-0 text-solar-red" />
  );

  return (
    <div
      onClick={() => {
        if (!executing) onClose();
      }}
      className="modal-backdrop"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`${project.name} Git Compare & Deploy`}
        onClick={(e) => e.stopPropagation()}
        className="modal-panel flex max-h-[90vh] max-w-4xl flex-col overflow-hidden p-0"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-bea-border px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-2.5">
            {headerIcon}
            <div className="min-w-0">
              <h2 className="text-section-title truncate leading-tight">
                {project.name} — Compare &amp; Deploy
              </h2>
              <p className="hint-text truncate">
                {isPromote && resolvedSourceLabel ? (
                  <>
                    Compare {resolvedSourceLabel} → {envLabel} · scoped path{" "}
                    <code className="text-bea-text-strong">
                      {preview?.service_subpath || "."}
                    </code>
                  </>
                ) : (
                  <>
                    Inspect scoped{" "}
                    <code className="text-bea-text-strong">
                      {preview?.service_subpath || "."}
                    </code>{" "}
                    changes and push to {envLabel}
                  </>
                )}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={handleRefreshAll}
              disabled={isRefreshing || executing}
              title="Refresh git status, env comparison & deploy preview"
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

        {/* Body */}
        <div className="flex-1 space-y-4 overflow-y-auto bg-bea-canvas/40 p-5">
          {/* Unified Control Bar: Target Env + Source/Mode */}
          {!result && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-bea-border bg-bea-card px-4 py-2.5 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-bea-text-secondary">
                  Target:
                </span>
                <div className="inline-flex flex-wrap items-center gap-1">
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
                      const isSelected = targetEnv === env;
                      return (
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
              </div>

              {availSources.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-semibold text-bea-text-secondary">
                    Source:
                  </span>
                  {(
                    [
                      ["auto", "Auto"],
                      ["direct_push", "Local Changes"],
                      ["promote", "Compare & Promote"],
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
                    isPromote) && (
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
                          From {src.toUpperCase()}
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
              Inspecting {envLabel} repository and computing diff...
            </div>
          )}

          {deployError && (
            <div className="alert alert-danger text-xs">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" />
              <div className="whitespace-pre-wrap">{deployError}</div>
            </div>
          )}

          {result && (
            <div className="space-y-3 rounded-xl border border-bea-emerald/50 bg-bea-card p-4">
              <div className="alert alert-success text-sm font-semibold">
                <CheckCircle2 className="mt-0.5 size-4 shrink-0" />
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
              <pre className="log-panel max-h-56 overflow-auto rounded-lg p-3 font-mono text-[11px]">
                {result.logs.join("\n")}
              </pre>
            </div>
          )}

          {preview && !result && !deployLoading && (
            <>
              {/* Unified Metadata & Sync Status Card */}
              <div className="grid grid-cols-1 gap-3 rounded-xl border border-bea-border bg-bea-card p-4 text-xs sm:grid-cols-2">
                <div className="space-y-1">
                  <span className="text-bea-text-secondary">Target Remote</span>
                  <div className="break-all font-mono text-bea-blue">
                    {preview.remote_url || "None configured"}
                  </div>
                </div>
                <div className="space-y-1">
                  <span className="text-bea-text-secondary">
                    Scoped Path, Branches &amp; Status
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    <code className="font-mono font-semibold text-bea-text-strong">
                      {preview.service_subpath}/
                    </code>
                    <span className="tag tag-neutral font-mono">
                      {isPromote && preview.source_env
                        ? `${preview.source_env.toUpperCase()} (${
                            preview.source_branch || "?"
                          }) → ${envLabel} (${preview.branch || "?"})`
                        : `Direct ${envLabel} (${preview.branch || "?"})`}
                    </span>
                    {preview.changed_files.length === 0 &&
                    preview.unpushed_commits.length === 0 ? (
                      <span className="tag tag-success">
                        {isPromote ? "In Sync" : "Clean"}
                      </span>
                    ) : (
                      <span className="tag tag-warning">
                        {preview.changed_files.length} changed
                        {preview.unpushed_commits.length > 0
                          ? ` · ${preview.unpushed_commits.length} unpushed`
                          : ""}
                      </span>
                    )}
                  </div>
                </div>
              </div>

              {/* Direct Uncommitted Changes Conflict Warning */}
              {isPromote && directConflictCount > 0 && (
                <div className="alert alert-warning flex-col gap-2 text-xs">
                  <div className="flex w-full flex-wrap items-center justify-between gap-2">
                    <div className="flex items-start gap-2">
                      <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                      <div>
                        <span className="font-semibold">
                          Direct uncommitted changes exist in {envLabel} (
                          {directConflictCount}):{" "}
                        </span>
                        <code className="font-mono text-[11px]">
                          {directConflictFiles.join(", ")}
                        </code>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setDeployMode("direct_push");
                        setForceOverwrite(false);
                      }}
                      className="btn btn-sm btn-secondary"
                    >
                      Switch to Local Changes
                    </button>
                  </div>
                  {(preview.overlap_conflict_files?.length ?? 0) > 0 && (
                    <label className="flex cursor-pointer items-center gap-2 pl-6 font-medium">
                      <input
                        type="checkbox"
                        checked={forceOverwrite}
                        onChange={(e) => setForceOverwrite(e.target.checked)}
                        className="checkbox"
                      />
                      <span>
                        Overwrite overlapping direct {envLabel} edits (
                        <code className="font-mono">
                          {preview.overlap_conflict_files?.join(", ")}
                        </code>
                        ) with{" "}
                        {(preview.source_env || "source").toUpperCase()} version
                      </span>
                    </label>
                  )}
                </div>
              )}

              {/* Protected src/config.py Banner (always toggleable in promote mode when protected or overridden) */}
              {isPromote && (protectedFiles.length > 0 || includeConfigPy) && (
                <div className="alert alert-info flex-wrap items-center justify-between gap-3 text-xs">
                  <div className="flex items-start gap-2.5">
                    <Lock className="mt-0.5 size-4 shrink-0 text-bea-teal" />
                    <div>
                      <div className="font-semibold text-bea-teal">
                        {includeConfigPy
                          ? `Including Protected ${envLabel} Configuration`
                          : `Protected ${envLabel} Configuration Preserved`}
                      </div>
                      <p className="mt-0.5 text-bea-text-primary">
                        <code>src/config.py</code> differs between environments
                        {includeConfigPy
                          ? " and is currently staged for overwrite."
                          : " and is excluded automatically."}
                      </p>
                    </div>
                  </div>
                  <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-xs font-medium text-bea-text-strong">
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

              {/* Target-Only Files Info Notice (from Compare Envs) */}
              {isPromote && targetOnlyFiles.length > 0 && (
                <div className="alert alert-info flex-col gap-2 text-xs">
                  <div className="flex items-center gap-2 font-semibold">
                    <Info className="size-4 shrink-0 text-bea-blue" />
                    <span>
                      Files present only in {envLabel} ({targetOnlyFiles.length}{" "}
                      — preserved, not deleted by promotion)
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1.5 pl-6">
                    {targetOnlyFiles.map((filePath) => (
                      <span
                        key={filePath}
                        className="tag tag-neutral font-mono"
                      >
                        {filePath}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {/* Blocking Reason Alert */}
              {!preview.can_deploy && preview.blocking_reason && (
                <div className="alert alert-warning text-xs">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                  <span>{preview.blocking_reason}</span>
                </div>
              )}

              {/* Changed Files Selection */}
              {preview.changed_files.length > 0 && (
                <div>
                  <h3 className="mb-2 text-xs font-semibold tracking-wide text-bea-text-secondary uppercase">
                    {preview.can_deploy
                      ? `Files to Stage & Push (${selectedFiles.length}/${preview.changed_files.length})`
                      : `Changed Service Files (${preview.changed_files.length})`}
                  </h3>
                  <div className="max-h-40 space-y-1 overflow-y-auto rounded-xl border border-bea-border bg-bea-card p-2">
                    {preview.changed_files.map((f) => (
                      <label
                        key={f.path}
                        className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1 text-xs hover:bg-bea-canvas"
                      >
                        <input
                          type="checkbox"
                          disabled={!preview.can_deploy}
                          checked={selectedFiles.includes(f.path)}
                          onChange={() => toggleFile(f.path)}
                          className="checkbox"
                        />
                        <span
                          className={`tag font-mono ${
                            f.status === "A"
                              ? "tag-success"
                              : f.status === "D"
                              ? "tag-danger"
                              : "tag-warning"
                          }`}
                        >
                          {f.status}
                        </span>
                        <span className="truncate font-mono text-bea-text-strong">
                          {f.path}
                        </span>
                      </label>
                    ))}
                  </div>
                </div>
              )}

              {/* Unpushed Commits */}
              {preview.unpushed_commits.length > 0 && (
                <div className="rounded-xl border border-bea-border bg-bea-card p-3 text-xs">
                  <div className="font-semibold text-bea-text-strong">
                    Unpushed Local Commits ({preview.unpushed_commits.length})
                  </div>
                  <ul className="mt-1 space-y-0.5 font-mono text-[11px] text-bea-text-secondary">
                    {preview.unpushed_commits.map((c, idx) => (
                      <li key={idx}>{c}</li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Unified Diff Viewer */}
              <div>
                <h3 className="mb-2 text-xs font-semibold tracking-wide text-bea-text-secondary uppercase">
                  Unified Diff
                </h3>
                <DiffViewer
                  diff={preview.diff}
                  emptyMessage={
                    preview.unpushed_commits.length > 0
                      ? "No uncommitted file diffs (existing unpushed commits shown above)."
                      : isPromote && resolvedSourceLabel
                      ? `${resolvedSourceLabel} and ${envLabel} service files are in sync.`
                      : `Working tree clean for ${envLabel}.`
                  }
                  maxHeightClass="max-h-60"
                />
              </div>

              {/* Commit Message */}
              {preview.can_deploy && selectedFiles.length > 0 && (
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
                    className="input input-sm"
                  />
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-bea-border bg-bea-card px-5 py-3">
          <div className="flex items-center gap-1.5 text-xs text-bea-text-secondary">
            <ShieldCheck className="size-4 shrink-0 text-bea-emerald" />
            <span>
              Human-only push — sibling monorepo services are excluded from
              staging
            </span>
          </div>

          <div className="flex items-center gap-2">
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
                    : isPromote && resolvedSourceLabel
                    ? `Promote & Push to ${envLabel}`
                    : `Push to ${envLabel} (${preview?.branch || "main"})`}
                </span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
