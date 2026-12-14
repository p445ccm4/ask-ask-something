"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeftRight,
  ArrowRight,
  CheckCircle2,
  FileCode2,
  GitBranch,
  Info,
  Lock,
  RefreshCw,
  Rocket,
  ShieldCheck,
  X,
} from "lucide-react";
import { apiUrl } from "@/lib/basePath";
import { getDiffForFile, splitDiffByFile } from "@/lib/diffUtils";
import { getRepoEnvs } from "@/lib/projectEnvConfig";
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

interface TooltipBadgeProps {
  icon: React.ReactNode;
  label: string;
  toneClass: string;
  children: (close: () => void) => React.ReactNode;
  widthClass?: string;
}

function TooltipBadge({
  icon,
  label,
  toneClass,
  children,
  widthClass = "w-80",
}: TooltipBadgeProps) {
  const [hoverOpen, setHoverOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const isOpen = hoverOpen || pinned;

  useEffect(() => {
    if (!pinned) return;
    const onPointerDown = (e: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setPinned(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setPinned(false);
        setHoverOpen(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [pinned]);

  const toneButtonClass =
    toneClass === "tag-warning"
      ? "border-solar-orange/45 bg-solar-orange/12 text-bea-text-strong hover:bg-solar-orange/20"
      : "btn-secondary";

  return (
    <div
      ref={containerRef}
      className="relative inline-flex"
      onMouseEnter={() => setHoverOpen(true)}
      onMouseLeave={() => setHoverOpen(false)}
    >
      <button
        type="button"
        onClick={() => setPinned((prev) => !prev)}
        aria-expanded={isOpen}
        className={`btn btn-sm ${toneButtonClass} ${
          pinned ? "ring-2 ring-solar-red/30" : ""
        }`}
      >
        {icon}
        <span>{label}</span>
      </button>

      {isOpen && (
        <div className={`absolute right-0 top-full z-40 pt-1.5 ${widthClass}`}>
          <div className="dropdown-menu w-full space-y-2 p-3 text-xs text-bea-text-primary">
            {children(() => {
              setPinned(false);
              setHoverOpen(false);
            })}
          </div>
        </div>
      )}
    </div>
  );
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
  const configuredEnvs = useMemo(() => getRepoEnvs(project), [project]);

  const [targetEnv, setTargetEnv] = useState<TargetEnv>(activeEnv);
  const [sourceEnv, setSourceEnv] = useState<TargetEnv | "">("");
  const [deployLoading, setDeployLoading] = useState(false);
  const [preview, setPreview] = useState<DeployPreview | null>(null);
  const [selectedFiles, setSelectedFiles] = useState<string[]>([]);
  const [focusedFile, setFocusedFile] = useState<string | null>(null);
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
    setFocusedFile(null);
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
    if (!open || !project || configuredEnvs.length === 0) return;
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
      setFocusedFile((curr) =>
        curr && prev.changed_files.some((f) => f.path === curr) ? curr : null
      );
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
    configuredEnvs.length,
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

  const diffByFile = useMemo(
    () => splitDiffByFile(preview?.diff || "", preview?.service_subpath),
    [preview?.diff, preview?.service_subpath]
  );

  if (!open || !project) return null;

  const envLabel = targetEnv.toUpperCase();
  const orderedTargetEnvs = ENV_ORDER.filter((e) => configuredEnvs.includes(e));
  const availSources = (
    preview?.available_source_envs?.length
      ? preview.available_source_envs
      : orderedTargetEnvs
  ).filter((e) => e !== targetEnv);

  const effectiveMode =
    preview?.mode ?? (deployMode === "promote" ? "promote" : "direct_push");
  const isPromote = effectiveMode !== "direct_push";
  const resolvedSourceEnv: EnvName | null = isPromote
    ? sourceEnv || preview?.source_env || availSources[0] || null
    : null;
  const activeSourceKey: "local" | EnvName =
    deployMode === "direct_push"
      ? "local"
      : deployMode === "promote" || deployMode === "promote_from_dev"
      ? sourceEnv || preview?.source_env || availSources[0] || "local"
      : preview?.target_env === targetEnv
      ? preview.mode === "direct_push"
        ? "local"
        : preview.source_env || availSources[0] || "local"
      : targetEnv === "sbx" || targetEnv === "dev"
      ? "local"
      : availSources[0] || "local";

  const resolvedSourceLabel =
    activeSourceKey === "local" ? "Local" : activeSourceKey.toUpperCase();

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

  const toggleAllFiles = () => {
    if (!preview) return;
    if (selectedFiles.length === preview.changed_files.length) {
      setSelectedFiles([]);
    } else {
      setSelectedFiles(preview.changed_files.map((f) => f.path));
    }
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
            source_env: resolvedSourceEnv || undefined,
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

  const focusedFileItem = focusedFile
    ? preview?.changed_files.find((f) => f.path === focusedFile) ?? null
    : null;
  const displayedDiff = focusedFile
    ? getDiffForFile(diffByFile, focusedFile)
    : preview?.diff || "";
  const diffEmptyMessage = focusedFile
    ? `No text diff preview available for ${focusedFile}.`
    : preview && preview.unpushed_commits.length > 0
    ? "No uncommitted file diffs (existing unpushed commits shown in sidebar)."
    : isPromote && resolvedSourceLabel !== "Local"
    ? `${resolvedSourceLabel} and ${envLabel} service files are in sync.`
    : `Working tree clean for ${envLabel}.`;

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
        className="modal-panel flex h-[86vh] max-h-[90vh] w-[95vw] max-w-6xl flex-col overflow-hidden p-0"
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-bea-border px-5 py-3">
          <div className="flex min-w-0 items-center gap-2.5">
            {headerIcon}
            <div className="min-w-0">
              <h2 className="text-section-title truncate leading-tight">
                {project.name} — Compare &amp; Deploy
              </h2>
              <p className="hint-text truncate">
                {resolvedSourceLabel} → {envLabel} · scoped path{" "}
                <code className="text-bea-text-strong">
                  {preview?.service_subpath || "."}/
                </code>
                {preview?.remote_url ? ` · ${preview.remote_url}` : ""}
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

        {/* Control & Status Bar (Source / Target + Tooltip Warnings) */}
        {!result && (
          <div className="relative z-20 flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-bea-border bg-bea-surface-subtle px-5 py-2.5 text-xs">
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-semibold text-bea-text-secondary">
                  Source:
                </span>
                <div className="inline-flex flex-wrap items-center gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      setDeployMode("direct_push");
                      setSourceEnv("");
                      setForceOverwrite(false);
                      setFocusedFile(null);
                    }}
                    className={`btn btn-sm ${
                      activeSourceKey === "local"
                        ? "btn-primary"
                        : "btn-secondary"
                    }`}
                  >
                    <span>Local</span>
                  </button>
                  {availSources.map((src) => (
                    <button
                      key={src}
                      type="button"
                      onClick={() => {
                        setSourceEnv(src);
                        setDeployMode("promote");
                        setFocusedFile(null);
                      }}
                      className={`btn btn-sm uppercase ${
                        activeSourceKey === src
                          ? "btn-primary"
                          : "btn-secondary"
                      }`}
                    >
                      <span>{src}</span>
                    </button>
                  ))}
                </div>
              </div>

              <ArrowRight className="size-3.5 shrink-0 text-bea-text-secondary" aria-hidden="true" />

              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-semibold text-bea-text-secondary">
                  Target:
                </span>
                <div className="inline-flex flex-wrap items-center gap-1">
                  {orderedTargetEnvs.map((env) => {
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
                          setFocusedFile(null);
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
                  })}
                </div>
              </div>
            </div>

            {/* Right: Branch status + Tooltip-hidden Warnings */}
            {preview && !deployLoading && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="tag tag-neutral font-mono">
                  {isPromote && preview.source_env
                    ? `${preview.source_env.toUpperCase()} (${
                        preview.source_branch || "?"
                      }) → ${envLabel} (${preview.branch || "?"})`
                    : `${envLabel} (${preview.branch || "?"})`}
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

                {isPromote && directConflictCount > 0 && (
                  <TooltipBadge
                    icon={<AlertTriangle className="size-3.5 shrink-0" />}
                    label={`${directConflictCount} local edit${
                      directConflictCount === 1 ? "" : "s"
                    }`}
                    toneClass="tag-warning"
                    widthClass="w-80"
                  >
                    {(close) => (
                      <>
                        <div className="font-semibold text-bea-text-strong">
                          Direct uncommitted changes exist in {envLabel}
                        </div>
                        <div className="max-h-24 overflow-y-auto rounded bg-bea-surface-subtle p-1.5 font-mono text-[11px] text-bea-text-primary">
                          {directConflictFiles.join(", ")}
                        </div>
                        {(preview.overlap_conflict_files?.length ?? 0) > 0 && (
                          <label className="flex cursor-pointer items-start gap-2 pt-0.5 font-medium text-bea-text-strong">
                            <input
                              type="checkbox"
                              checked={forceOverwrite}
                              onChange={(e) =>
                                setForceOverwrite(e.target.checked)
                              }
                              className="checkbox mt-0.5 shrink-0"
                            />
                            <span>
                              Overwrite overlapping {envLabel} edits (
                              <code className="font-mono">
                                {preview.overlap_conflict_files?.join(", ")}
                              </code>
                              ) with {resolvedSourceLabel}
                            </span>
                          </label>
                        )}
                        <div className="flex justify-end pt-1">
                          <button
                            type="button"
                            onClick={() => {
                              setDeployMode("direct_push");
                              setSourceEnv("");
                              setForceOverwrite(false);
                              setFocusedFile(null);
                              close();
                            }}
                            className="btn btn-sm btn-secondary"
                          >
                            Switch source to Local
                          </button>
                        </div>
                      </>
                    )}
                  </TooltipBadge>
                )}

                {isPromote && (protectedFiles.length > 0 || includeConfigPy) && (
                  <TooltipBadge
                    icon={<Lock className="size-3.5 shrink-0 text-bea-teal" />}
                    label={
                      includeConfigPy
                        ? "config.py included"
                        : "config.py protected"
                    }
                    toneClass={includeConfigPy ? "tag-warning" : "tag-neutral"}
                    widthClass="w-72"
                  >
                    {() => (
                      <>
                        <div className="font-semibold text-bea-text-strong">
                          {includeConfigPy
                            ? `Including Protected ${envLabel} Configuration`
                            : `Protected ${envLabel} Configuration Preserved`}
                        </div>
                        <p className="text-bea-text-secondary">
                          <code>src/config.py</code> differs between environments
                          {includeConfigPy
                            ? " and is currently staged for overwrite."
                            : " and is excluded automatically."}
                        </p>
                        <label className="flex cursor-pointer items-center gap-2 pt-1 font-medium text-bea-text-strong">
                          <input
                            type="checkbox"
                            checked={includeConfigPy}
                            onChange={(e) =>
                              setIncludeConfigPy(e.target.checked)
                            }
                            className="checkbox shrink-0"
                          />
                          <span>Override &amp; include src/config.py</span>
                        </label>
                      </>
                    )}
                  </TooltipBadge>
                )}

                {isPromote && targetOnlyFiles.length > 0 && (
                  <TooltipBadge
                    icon={<Info className="size-3.5 shrink-0 text-bea-blue" />}
                    label={`${targetOnlyFiles.length} ${envLabel}-only`}
                    toneClass="tag-neutral"
                    widthClass="w-72"
                  >
                    {() => (
                      <>
                        <div className="font-semibold text-bea-text-strong">
                          Files present only in {envLabel}
                        </div>
                        <p className="text-bea-text-secondary">
                          Preserved automatically and not deleted by promotion:
                        </p>
                        <div className="flex max-h-28 flex-wrap gap-1 overflow-y-auto pt-0.5">
                          {targetOnlyFiles.map((filePath) => (
                            <span
                              key={filePath}
                              className="tag tag-neutral font-mono"
                            >
                              {filePath}
                            </span>
                          ))}
                        </div>
                      </>
                    )}
                  </TooltipBadge>
                )}

                {!preview.can_deploy && preview.blocking_reason && (
                  <TooltipBadge
                    icon={<AlertTriangle className="size-3.5 shrink-0" />}
                    label="Push blocked"
                    toneClass="tag-warning"
                    widthClass="w-72"
                  >
                    {() => (
                      <>
                        <div className="font-semibold text-bea-text-strong">
                          Cannot push right now
                        </div>
                        <p className="text-bea-text-primary">
                          {preview.blocking_reason}
                        </p>
                      </>
                    )}
                  </TooltipBadge>
                )}
              </div>
            )}
          </div>
        )}

        {/* Body */}
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-bea-canvas/40">
          {deployLoading && (
            <div className="flex flex-1 items-center justify-center p-8 text-sm text-bea-text-secondary">
              Inspecting {resolvedSourceLabel} → {envLabel} and computing diff...
            </div>
          )}

          {deployError && !deployLoading && !preview && (
            <div className="p-5">
              <div className="alert alert-danger text-xs">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                <div className="whitespace-pre-wrap">{deployError}</div>
              </div>
            </div>
          )}

          {result && (
            <div className="flex-1 space-y-3 overflow-y-auto p-5">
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
                <pre className="log-panel max-h-72 overflow-auto rounded-lg p-3 font-mono text-[11px]">
                  {result.logs.join("\n")}
                </pre>
              </div>
            </div>
          )}

          {/* Split-Pane Workspace: Left File List Sidebar + Main Middle Diff Section */}
          {preview && !result && !deployLoading && (
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden md:flex-row">
              {/* Left Sidebar: Changed Files & Unpushed Commits */}
              <aside className="flex max-h-56 w-full shrink-0 flex-col border-b border-bea-border bg-bea-card md:max-h-none md:w-72 md:border-b-0 md:border-r lg:w-80">
                <div className="flex shrink-0 items-center justify-between gap-2 border-b border-bea-border px-3 py-2 text-xs">
                  <span className="font-semibold tracking-wide text-bea-text-secondary uppercase">
                    Files (
                    {preview.can_deploy
                      ? `${selectedFiles.length}/${preview.changed_files.length}`
                      : preview.changed_files.length}
                    )
                  </span>
                  {preview.can_deploy && preview.changed_files.length > 0 && (
                    <button
                      type="button"
                      onClick={toggleAllFiles}
                      className="link text-xs"
                    >
                      {selectedFiles.length === preview.changed_files.length
                        ? "Deselect all"
                        : "Select all"}
                    </button>
                  )}
                </div>

                <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto p-1.5">
                  {preview.changed_files.length === 0 ? (
                    <div className="px-2 py-4 text-center text-xs text-bea-text-secondary">
                      No changed files
                    </div>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => setFocusedFile(null)}
                        className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors ${
                          focusedFile === null
                            ? "bg-bea-canvas font-semibold text-bea-text-strong"
                            : "text-bea-text-primary hover:bg-bea-surface-subtle"
                        }`}
                      >
                        <span className="flex min-w-0 items-center gap-1.5">
                          <FileCode2 className="size-3.5 shrink-0 text-bea-text-secondary" />
                          <span className="truncate">All changed files</span>
                        </span>
                        <span className="tag tag-neutral font-mono">
                          {preview.changed_files.length}
                        </span>
                      </button>

                      {preview.changed_files.map((f) => {
                        const isFocused = focusedFile === f.path;
                        const isChecked = selectedFiles.includes(f.path);
                        return (
                          <div
                            key={f.path}
                            className={`flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs transition-colors ${
                              isFocused
                                ? "bg-bea-canvas font-semibold text-bea-text-strong"
                                : "hover:bg-bea-surface-subtle"
                            }`}
                          >
                            <input
                              type="checkbox"
                              disabled={!preview.can_deploy}
                              checked={isChecked}
                              onChange={() => toggleFile(f.path)}
                              aria-label={`Stage ${f.path}`}
                              className="checkbox shrink-0"
                            />
                            <button
                              type="button"
                              onClick={() =>
                                setFocusedFile((curr) =>
                                  curr === f.path ? null : f.path
                                )
                              }
                              title={f.path}
                              className="flex min-w-0 flex-1 items-center justify-between gap-1.5 text-left"
                            >
                              <span className="truncate font-mono text-bea-text-strong">
                                {f.path}
                              </span>
                              <span
                                className={`tag shrink-0 font-mono ${
                                  f.status === "A"
                                    ? "tag-success"
                                    : f.status === "D"
                                    ? "tag-danger"
                                    : "tag-warning"
                                }`}
                              >
                                {f.status}
                              </span>
                            </button>
                          </div>
                        );
                      })}
                    </>
                  )}
                </div>

                {preview.unpushed_commits.length > 0 && (
                  <div className="max-h-32 shrink-0 overflow-y-auto border-t border-bea-border bg-bea-surface-subtle p-2.5 text-xs">
                    <div className="font-semibold text-bea-text-strong">
                      Unpushed Commits ({preview.unpushed_commits.length})
                    </div>
                    <ul className="mt-1 space-y-0.5 font-mono text-[11px] text-bea-text-secondary">
                      {preview.unpushed_commits.map((c, idx) => (
                        <li key={idx} className="truncate" title={c}>
                          {c}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </aside>

              {/* Main Middle Section: Diff Viewer + Commit Message */}
              <main className="flex min-h-0 min-w-0 flex-1 flex-col">
                <div className="flex shrink-0 items-center justify-between gap-2 border-b border-bea-border bg-bea-surface-subtle px-4 py-2 text-xs">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="font-semibold tracking-wide text-bea-text-secondary uppercase">
                      Git Diff
                    </span>
                    <span className="text-bea-text-secondary">·</span>
                    {focusedFile ? (
                      <>
                        <code className="truncate font-mono font-semibold text-bea-text-strong">
                          {focusedFile}
                        </code>
                        {focusedFileItem && (
                          <span
                            className={`tag shrink-0 font-mono ${
                              focusedFileItem.status === "A"
                                ? "tag-success"
                                : focusedFileItem.status === "D"
                                ? "tag-danger"
                                : "tag-warning"
                            }`}
                          >
                            {focusedFileItem.status}
                          </span>
                        )}
                      </>
                    ) : (
                      <span className="text-bea-text-primary">
                        All files ({preview.changed_files.length})
                      </span>
                    )}
                  </div>

                  {focusedFile && (
                    <button
                      type="button"
                      onClick={() => setFocusedFile(null)}
                      className="link shrink-0 text-xs"
                    >
                      <span>Show all files</span>
                    </button>
                  )}
                </div>

                <div className="flex min-h-0 flex-1 flex-col p-3">
                  <DiffViewer
                    diff={displayedDiff}
                    emptyMessage={diffEmptyMessage}
                    maxHeightClass="h-full min-h-0 flex-1"
                  />
                </div>

                {deployError && (
                  <div className="shrink-0 px-3 pb-2">
                    <div className="alert alert-danger py-2 text-xs">
                      <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                      <div className="whitespace-pre-wrap">{deployError}</div>
                    </div>
                  </div>
                )}

                {preview.can_deploy && selectedFiles.length > 0 && (
                  <div className="flex shrink-0 items-center gap-3 border-t border-bea-border bg-bea-card px-4 py-2.5">
                    <label
                      htmlFor="git-deploy-commit-msg"
                      className="shrink-0 text-xs font-semibold text-bea-text-strong"
                    >
                      Commit Message
                    </label>
                    <input
                      id="git-deploy-commit-msg"
                      type="text"
                      value={commitMessage}
                      onChange={(e) => {
                        commitMessageTouchedRef.current = true;
                        setCommitMessage(e.target.value);
                      }}
                      placeholder={`fix(${preview.service_subpath}): describe your fix`}
                      className="input input-sm flex-1"
                    />
                  </div>
                )}
              </main>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-bea-border bg-bea-card px-5 py-3">
          <div className="flex items-center gap-1.5 text-xs text-bea-text-secondary">
            <ShieldCheck className="size-4 shrink-0 text-bea-emerald" aria-hidden="true" />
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
              <span>{result ? "Close" : "Cancel"}</span>
            </button>
            {!result && (
              <button
                type="button"
                disabled={!canSubmit}
                onClick={handleDeploy}
                title={
                  !preview?.can_deploy && preview?.blocking_reason
                    ? preview.blocking_reason
                    : undefined
                }
                className="btn btn-sm btn-primary"
              >
                <Rocket className="size-3.5 shrink-0" aria-hidden="true" />
                <span>
                  {executing
                    ? "Committing & Pushing..."
                    : isPromote && resolvedSourceLabel !== "Local"
                    ? `Promote ${resolvedSourceLabel} → ${envLabel}`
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
