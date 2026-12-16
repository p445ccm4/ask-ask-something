"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowLeftRight,
  ArrowRight,
  ArrowUpFromLine,
  CheckCircle2,
  FileCode2,
  GitBranch,
  Info,
  Loader2,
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
  type DeployPreview,
  type DeployResult,
  type EnvName,
  type ProjectSummary,
  type PullPreview,
  type PullResult,
  type TargetEnv,
  type WorkspaceGitInfo,
} from "@/lib/types";
import { DiffViewer } from "./DiffViewer";

type GitModalTab = "push" | "pull" | "promote";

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

function PreviewSkeleton() {
  return (
    <div
      aria-busy="true"
      className="flex min-h-0 flex-1 flex-col overflow-hidden md:flex-row"
    >
      <span className="sr-only" role="status">
        Loading...
      </span>
      <aside className="flex max-h-56 w-full shrink-0 flex-col gap-2 border-b border-bea-border bg-bea-card p-3 md:max-h-none md:w-72 md:border-b-0 md:border-r lg:w-80">
        <div className="skeleton skeleton-title w-28" aria-hidden="true" />
        <div className="skeleton skeleton-control w-full rounded-lg" aria-hidden="true" />
        <div className="skeleton skeleton-text w-11/12" aria-hidden="true" />
        <div className="skeleton skeleton-text w-4/5" aria-hidden="true" />
        <div className="skeleton skeleton-text w-5/6" aria-hidden="true" />
      </aside>
      <main className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 p-4">
        <div className="skeleton skeleton-title w-48" aria-hidden="true" />
        <div className="skeleton min-h-40 flex-1 rounded-lg" aria-hidden="true" />
      </main>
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
  const canPromoteBetweenEnvs = configuredEnvs.length >= 2;

  const [activeTab, setActiveTab] = useState<GitModalTab>("push");
  const [targetEnv, setTargetEnv] = useState<TargetEnv>(activeEnv);
  const [sourceEnv, setSourceEnv] = useState<TargetEnv | "">("");

  const [deployLoading, setDeployLoading] = useState(false);
  const [preview, setPreview] = useState<DeployPreview | null>(null);
  const [pullPreview, setPullPreview] = useState<PullPreview | null>(null);

  const [selectedFiles, setSelectedFiles] = useState<string[]>([]);
  const [focusedFile, setFocusedFile] = useState<string | null>(null);
  const [includeConfigPy, setIncludeConfigPy] = useState(false);
  const [forceOverwrite, setForceOverwrite] = useState(false);
  const [rebaseAutostash, setRebaseAutostash] = useState(false);
  const [commitMessage, setCommitMessage] = useState("");
  const commitMessageTouchedRef = useRef(false);

  const [executing, setExecuting] = useState(false);
  const [result, setResult] = useState<DeployResult | null>(null);
  const [pullResult, setPullResult] = useState<PullResult | null>(null);
  const [deployError, setDeployError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const defaultEnv: EnvName = configuredEnvs.includes(activeEnv)
      ? activeEnv
      : configuredEnvs[0] || "dev";
    const dirty =
      gitInfoByEnv[defaultEnv]?.changed_files.length ??
      project?.env_git?.[defaultEnv]?.dirty_count ??
      0;
    const unpushed =
      gitInfoByEnv[defaultEnv]?.unpushed_commits.length ??
      project?.env_git?.[defaultEnv]?.unpushed_count ??
      0;
    const shouldDefaultPromote =
      configuredEnvs.length >= 2 &&
      (defaultEnv === "uat" || defaultEnv === "prod") &&
      dirty === 0 &&
      unpushed === 0;

    setActiveTab(shouldDefaultPromote ? "promote" : "push");
    setTargetEnv(defaultEnv);
    setSourceEnv("");
    setFocusedFile(null);
    setCommitMessage("");
    commitMessageTouchedRef.current = false;
    setIncludeConfigPy(false);
    setForceOverwrite(false);
    setRebaseAutostash(false);
    setResult(null);
    setPullResult(null);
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

  const loadPreview = useCallback(async () => {
    if (!open || !project || configuredEnvs.length === 0) return;
    setDeployLoading(true);
    setDeployError(null);
    try {
      if (activeTab === "pull") {
        const params = new URLSearchParams({
          target_env: targetEnv,
          rebase_autostash: String(rebaseAutostash),
        });
        const res = await fetch(
          apiUrl(
            `/api/projects/${encodeURIComponent(
              project.id
            )}/git/pull/preview?${params.toString()}`
          )
        );
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.detail || "Failed to load git pull preview");
        }
        const prev = data as PullPreview;
        setPullPreview(prev);
        setFocusedFile((curr) =>
          curr && prev.changed_files.some((f) => f.path === curr) ? curr : null
        );
      } else {
        const modeParam = activeTab === "promote" ? "promote" : "direct_push";
        const params = new URLSearchParams({
          target_env: targetEnv,
          include_config_py: String(includeConfigPy),
          deploy_mode: modeParam,
          force_overwrite: String(forceOverwrite),
        });
        if (activeTab === "promote" && sourceEnv && sourceEnv !== targetEnv) {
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
    activeTab,
    targetEnv,
    sourceEnv,
    includeConfigPy,
    forceOverwrite,
    rebaseAutostash,
  ]);

  useEffect(() => {
    if (open && !result && !pullResult) {
      void loadPreview();
    }
  }, [open, result, pullResult, loadPreview]);

  const activeDiffText =
    activeTab === "pull" ? pullPreview?.diff || "" : preview?.diff || "";
  const activeSubpath =
    activeTab === "pull"
      ? pullPreview?.service_subpath
      : preview?.service_subpath;

  const diffByFile = useMemo(
    () => splitDiffByFile(activeDiffText, activeSubpath),
    [activeDiffText, activeSubpath]
  );

  if (!open || !project) return null;

  const envLabel = targetEnv.toUpperCase();
  const orderedTargetEnvs = ENV_ORDER.filter((e) => configuredEnvs.includes(e));
  const availSources = (
    preview?.available_source_envs?.length
      ? preview.available_source_envs
      : orderedTargetEnvs
  ).filter((e) => e !== targetEnv);

  const isPromote = activeTab === "promote";
  const isPull = activeTab === "pull";
  const resolvedSourceEnv: EnvName | null = isPromote
    ? sourceEnv && sourceEnv !== targetEnv
      ? sourceEnv
      : preview?.target_env === targetEnv && preview?.source_env
      ? preview.source_env
      : availSources[0] || null
    : null;
  const resolvedSourceLabel = resolvedSourceEnv
    ? resolvedSourceEnv.toUpperCase()
    : "";

  const sourceDirtyCount = resolvedSourceEnv
    ? gitInfoByEnv[resolvedSourceEnv]?.changed_files.length ??
      project.env_git?.[resolvedSourceEnv]?.dirty_count ??
      0
    : 0;
  const sourceUnpushedCount = resolvedSourceEnv
    ? gitInfoByEnv[resolvedSourceEnv]?.unpushed_commits.length ??
      project.env_git?.[resolvedSourceEnv]?.unpushed_count ??
      0
    : 0;

  const directConflictFiles =
    preview?.direct_target_files ?? preview?.direct_uat_files ?? [];
  const directConflictCount = directConflictFiles.length;
  const targetOnlyFiles = preview?.target_only_files ?? [];
  const protectedFiles = preview?.protected_files ?? [];

  const activeChangedFiles = isPull
    ? pullPreview?.changed_files ?? []
    : preview?.changed_files ?? [];
  const hasAnyResult = Boolean(result || pullResult);

  const canSubmit = isPull
    ? Boolean(pullPreview?.can_pull) && !executing && !hasAnyResult
    : Boolean(preview?.can_deploy) &&
      !executing &&
      !hasAnyResult &&
      (selectedFiles.length > 0 ||
        (preview?.unpushed_commits.length ?? 0) > 0) &&
      (selectedFiles.length === 0 || commitMessage.trim().length > 0);

  const switchTab = (nextTab: GitModalTab) => {
    if (nextTab === "promote" && !canPromoteBetweenEnvs) return;
    setActiveTab(nextTab);
    setFocusedFile(null);
    setDeployError(null);
    setResult(null);
    setPullResult(null);
    commitMessageTouchedRef.current = false;
    if (nextTab !== "promote") {
      setForceOverwrite(false);
    }
    if (nextTab !== "pull") {
      setRebaseAutostash(false);
    }
  };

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

  const handleSubmit = async () => {
    if (isPull) {
      if (!pullPreview || !pullPreview.can_pull) return;
      setExecuting(true);
      setDeployError(null);
      try {
        const res = await fetch(
          apiUrl(`/api/projects/${encodeURIComponent(project.id)}/git/pull`),
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              target_env: targetEnv,
              rebase_autostash: rebaseAutostash,
            }),
          }
        );
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.detail || "Git pull failed");
        }
        setPullResult(data as PullResult);
        onDeployed();
      } catch (err) {
        setDeployError(err instanceof Error ? err.message : String(err));
      } finally {
        setExecuting(false);
      }
      return;
    }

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
            source_env: isPromote ? resolvedSourceEnv || undefined : undefined,
            commit_message: commitMessage,
            selected_files: selectedFiles,
            include_config_py: isPromote ? includeConfigPy : false,
            deploy_mode: isPromote ? "promote" : "direct_push",
            force_overwrite: isPromote ? forceOverwrite : false,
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
    setPullResult(null);
    onRefresh();
    void loadPreview();
  };

  const isRefreshing = loading || deployLoading;
  const headerIcon = isPromote ? (
    <ArrowLeftRight className="size-4 shrink-0 text-bea-teal" aria-hidden="true" />
  ) : isPull ? (
    <ArrowDownToLine className="size-4 shrink-0 text-bea-blue" aria-hidden="true" />
  ) : (
    <GitBranch className="size-4 shrink-0 text-solar-red" aria-hidden="true" />
  );

  const activeBranch = isPull ? pullPreview?.branch : preview?.branch;
  const activeRemoteUrl = isPull ? pullPreview?.remote_url : preview?.remote_url;
  const flowSummary = isPull
    ? `origin/${activeBranch || "..."} → Local ${envLabel} working tree`
    : isPromote
    ? `Local ${resolvedSourceLabel || "..."} → Local ${envLabel} (commit & push origin/${activeBranch || "..."})`
    : `Local ${envLabel} working tree → origin/${activeBranch || "..."}`;

  const focusedFileItem = focusedFile
    ? activeChangedFiles.find((f) => f.path === focusedFile) ?? null
    : null;
  const displayedDiff = focusedFile
    ? getDiffForFile(diffByFile, focusedFile)
    : activeDiffText;

  const diffEmptyMessage = focusedFile
    ? `No text diff preview available for ${focusedFile}.`
    : isPull
    ? pullPreview && pullPreview.behind_count > 0
      ? `Remote has ${pullPreview.behind_count} incoming commit(s), with no changes inside ${
          pullPreview.service_subpath || "."
        }/.`
      : `${envLabel} is up to date with origin/${pullPreview?.branch || "main"}.`
    : preview && preview.unpushed_commits.length > 0
    ? "No uncommitted file diffs (existing unpushed commits shown in sidebar)."
    : isPromote && resolvedSourceLabel
    ? `Local ${resolvedSourceLabel} and Local ${envLabel} service files are in sync.`
    : `Working tree clean for Local ${envLabel}.`;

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
        aria-label={`${project.name} Git Sync & Deploy`}
        onClick={(e) => e.stopPropagation()}
        className="modal-panel flex h-[86vh] max-h-[90vh] w-[95vw] max-w-6xl flex-col overflow-hidden p-0"
      >
        {/* Header */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-bea-border px-5 py-3">
          <div className="flex min-w-0 items-center gap-2.5">
            {headerIcon}
            <div className="min-w-0">
              <h2 className="text-section-title truncate leading-tight">
                {project.name} — Git Sync &amp; Deploy
              </h2>
              <p className="hint-text truncate">
                {flowSummary} · scoped path{" "}
                <code className="text-bea-text-strong">
                  {activeSubpath || "."}/
                </code>
                {activeRemoteUrl ? ` · ${activeRemoteUrl}` : ""}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {/* Operation Tabs: Push | Pull | Promote */}
            <div
              className="tabs-list w-auto"
              role="tablist"
              aria-label="Git operation"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "push"}
                disabled={executing}
                onClick={() => switchTab("push")}
                title="Commit and push local changes from an environment checkout to its origin remote"
                className="tab-item h-[var(--control-height-sm)] gap-1.5 px-2.5 py-0 text-xs"
              >
                <ArrowUpFromLine className="size-3.5 shrink-0" aria-hidden="true" />
                <span>Push</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "pull"}
                disabled={executing}
                onClick={() => switchTab("pull")}
                title="Fetch and pull incoming commits from origin into a local environment checkout"
                className="tab-item h-[var(--control-height-sm)] gap-1.5 px-2.5 py-0 text-xs"
              >
                <ArrowDownToLine className="size-3.5 shrink-0" aria-hidden="true" />
                <span>Pull</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "promote"}
                disabled={executing || !canPromoteBetweenEnvs}
                onClick={() => switchTab("promote")}
                title={
                  canPromoteBetweenEnvs
                    ? "Copy changes from one local environment checkout to another and push"
                    : "Configure at least two repository environments to promote between them"
                }
                className="tab-item h-[var(--control-height-sm)] gap-1.5 px-2.5 py-0 text-xs"
              >
                <ArrowLeftRight className="size-3.5 shrink-0" aria-hidden="true" />
                <span>Promote</span>
              </button>
            </div>

            <button
              type="button"
              onClick={handleRefreshAll}
              disabled={isRefreshing || executing}
              title="Refresh git status, remote state & preview"
              aria-label="Refresh"
              className="btn btn-sm btn-icon btn-secondary"
            >
              <RefreshCw
                className={`size-3.5 shrink-0 ${
                  isRefreshing ? "animate-spin" : ""
                }`}
                aria-hidden="true"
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
              <X className="size-4 shrink-0" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Control & Status Bar */}
        {!hasAnyResult && (
          <div className="relative z-20 flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-bea-border bg-bea-surface-subtle px-5 py-2.5 text-xs">
            <div className="flex flex-wrap items-center gap-2.5">
              {isPromote ? (
                <>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-semibold text-bea-text-secondary">
                      From:
                    </span>
                    <div
                      role="tablist"
                      aria-label="Source environment"
                      className="tabs-list w-auto border-b-0"
                    >
                      {availSources.map((src) => {
                        const srcDirty =
                          gitInfoByEnv[src]?.changed_files.length ??
                          project.env_git?.[src]?.dirty_count ??
                          0;
                        const srcUnpushed =
                          gitInfoByEnv[src]?.unpushed_commits.length ??
                          project.env_git?.[src]?.unpushed_count ??
                          0;
                        const isSelected = resolvedSourceEnv === src;
                        return (
                          <button
                            key={src}
                            type="button"
                            role="tab"
                            aria-selected={isSelected}
                            onClick={() => {
                              setSourceEnv(src);
                              setFocusedFile(null);
                              commitMessageTouchedRef.current = false;
                            }}
                            className="tab-item h-[var(--control-height-sm)] gap-1.5 px-2.5 py-0 text-xs uppercase"
                          >
                            <span>{src}</span>
                            {(srcDirty > 0 || srcUnpushed > 0) && (
                              <span
                                className="size-1.5 shrink-0 rounded-full bg-solar-orange"
                                title={`Local ${src.toUpperCase()}: ${srcDirty} modified, ${srcUnpushed} unpushed`}
                              />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <ArrowRight
                    className="size-3.5 shrink-0 text-bea-text-secondary"
                    aria-hidden="true"
                  />

                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-semibold text-bea-text-secondary">
                      To:
                    </span>
                    <div
                      role="tablist"
                      aria-label="Target environment"
                      className="tabs-list w-auto border-b-0"
                    >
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
                            role="tab"
                            aria-selected={isSelected}
                            onClick={() => {
                              setTargetEnv(env);
                              setSourceEnv("");
                              setForceOverwrite(false);
                              setFocusedFile(null);
                              commitMessageTouchedRef.current = false;
                            }}
                            className="tab-item h-[var(--control-height-sm)] gap-1.5 px-2.5 py-0 text-xs uppercase"
                          >
                            <span>{env}</span>
                            {(dirty > 0 || unpushed > 0) && (
                              <span
                                className="size-1.5 shrink-0 rounded-full bg-solar-orange"
                                title={`Local ${env.toUpperCase()}: ${dirty} modified, ${unpushed} unpushed`}
                              />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </>
              ) : (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-semibold text-bea-text-secondary">
                    Environment:
                  </span>
                  <div
                    role="tablist"
                    aria-label="Repository environment"
                    className="tabs-list w-auto border-b-0"
                  >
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
                          role="tab"
                          aria-selected={isSelected}
                          onClick={() => {
                            setTargetEnv(env);
                            setFocusedFile(null);
                            setRebaseAutostash(false);
                            commitMessageTouchedRef.current = false;
                          }}
                          className="tab-item h-[var(--control-height-sm)] gap-1.5 px-2.5 py-0 text-xs uppercase"
                        >
                          <span>{env}</span>
                          {(dirty > 0 || unpushed > 0) && (
                            <span
                              className="size-1.5 shrink-0 rounded-full bg-solar-orange"
                              title={`Local ${env.toUpperCase()}: ${dirty} modified, ${unpushed} unpushed`}
                            />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {/* Right: Branch status + Context Badges */}
            {!deployLoading && !isPull && preview && (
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

                {isPromote &&
                  resolvedSourceEnv &&
                  (sourceDirtyCount > 0 || sourceUnpushedCount > 0) && (
                    <TooltipBadge
                      icon={<Info className="size-3.5 shrink-0 text-bea-blue" />}
                      label={`Local ${resolvedSourceLabel} edits`}
                      toneClass="tag-neutral"
                      widthClass="w-80"
                    >
                      {(close) => (
                        <>
                          <div className="font-semibold text-bea-text-strong">
                            Promoting from Local {resolvedSourceLabel} checkout
                          </div>
                          <p className="text-bea-text-secondary">
                            Local {resolvedSourceLabel} currently has{" "}
                            {sourceDirtyCount} modified file(s) and{" "}
                            {sourceUnpushedCount} unpushed commit(s). Promote
                            copies files directly from the Local{" "}
                            {resolvedSourceLabel} folder on disk.
                          </p>
                          <div className="flex justify-end pt-1">
                            <button
                              type="button"
                              onClick={() => {
                                setTargetEnv(resolvedSourceEnv);
                                switchTab("push");
                                close();
                              }}
                              className="btn btn-sm btn-secondary"
                            >
                              <span>Push {resolvedSourceLabel} first</span>
                            </button>
                          </div>
                        </>
                      )}
                    </TooltipBadge>
                  )}

                {isPromote && directConflictCount > 0 && (
                  <TooltipBadge
                    icon={<AlertTriangle className="size-3.5 shrink-0" />}
                    label={`${directConflictCount} ${envLabel} local edit${
                      directConflictCount === 1 ? "" : "s"
                    }`}
                    toneClass="tag-warning"
                    widthClass="w-80"
                  >
                    {(close) => (
                      <>
                        <div className="font-semibold text-bea-text-strong">
                          Uncommitted changes exist in Local {envLabel}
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
                              ) with Local {resolvedSourceLabel}
                            </span>
                          </label>
                        )}
                        <div className="flex justify-end pt-1">
                          <button
                            type="button"
                            onClick={() => {
                              switchTab("push");
                              close();
                            }}
                            className="btn btn-sm btn-secondary"
                          >
                            <span>Switch to Push ({envLabel})</span>
                          </button>
                        </div>
                      </>
                    )}
                  </TooltipBadge>
                )}

                {isPromote &&
                  (protectedFiles.length > 0 || includeConfigPy) && (
                    <TooltipBadge
                      icon={<Lock className="size-3.5 shrink-0 text-bea-teal" />}
                      label={
                        includeConfigPy
                          ? "config.py included"
                          : "config.py protected"
                      }
                      toneClass={
                        includeConfigPy ? "tag-warning" : "tag-neutral"
                      }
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
                            <code>src/config.py</code> differs between
                            environments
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

            {/* Right: Pull status & options */}
            {!deployLoading && isPull && pullPreview && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="tag tag-neutral font-mono">
                  origin/{pullPreview.branch || "?"} → {envLabel} (
                  {pullPreview.branch || "?"})
                </span>

                {pullPreview.behind_count === 0 ? (
                  <span className="tag tag-success">Up to date</span>
                ) : (
                  <span className="tag tag-warning">
                    {pullPreview.behind_count} incoming commit
                    {pullPreview.behind_count === 1 ? "" : "s"}
                  </span>
                )}

                {pullPreview.ahead_count > 0 && (
                  <span className="tag tag-neutral">
                    {pullPreview.ahead_count} unpushed ahead
                  </span>
                )}

                {pullPreview.requires_rebase_autostash && (
                  <TooltipBadge
                    icon={<AlertTriangle className="size-3.5 shrink-0" />}
                    label={
                      rebaseAutostash
                        ? "Rebase & autostash enabled"
                        : pullPreview.repo_dirty_files.length > 0
                        ? `${pullPreview.repo_dirty_files.length} local edit${
                            pullPreview.repo_dirty_files.length === 1 ? "" : "s"
                          }`
                        : "Branch diverged"
                    }
                    toneClass="tag-warning"
                    widthClass="w-80"
                  >
                    {(close) => (
                      <>
                        <div className="font-semibold text-bea-text-strong">
                          Local {envLabel} checkout is not clean fast-forward
                        </div>
                        {pullPreview.repo_dirty_files.length > 0 && (
                          <div className="max-h-24 overflow-y-auto rounded bg-bea-surface-subtle p-1.5 font-mono text-[11px] text-bea-text-primary">
                            {pullPreview.repo_dirty_files.join(", ")}
                          </div>
                        )}
                        <label className="flex cursor-pointer items-start gap-2 pt-0.5 font-medium text-bea-text-strong">
                          <input
                            type="checkbox"
                            checked={rebaseAutostash}
                            onChange={(e) =>
                              setRebaseAutostash(e.target.checked)
                            }
                            className="checkbox mt-0.5 shrink-0"
                          />
                          <span>
                            Use <code>git pull --rebase --autostash</code>{" "}
                            (auto-aborts cleanly if a conflict occurs)
                          </span>
                        </label>
                        {pullPreview.repo_dirty_files.length > 0 && (
                          <div className="flex justify-end pt-1">
                            <button
                              type="button"
                              onClick={() => {
                                switchTab("push");
                                close();
                              }}
                              className="btn btn-sm btn-secondary"
                            >
                              <span>Commit &amp; Push first</span>
                            </button>
                          </div>
                        )}
                      </>
                    )}
                  </TooltipBadge>
                )}

                {!pullPreview.can_pull && pullPreview.blocking_reason && (
                  <TooltipBadge
                    icon={
                      pullPreview.behind_count === 0 ? (
                        <Info className="size-3.5 shrink-0 text-bea-blue" />
                      ) : (
                        <AlertTriangle className="size-3.5 shrink-0" />
                      )
                    }
                    label={
                      pullPreview.behind_count === 0
                        ? "Nothing to pull"
                        : "Pull blocked"
                    }
                    toneClass={
                      pullPreview.behind_count === 0
                        ? "tag-neutral"
                        : "tag-warning"
                    }
                    widthClass="w-80"
                  >
                    {() => (
                      <>
                        <div className="font-semibold text-bea-text-strong">
                          {pullPreview.behind_count === 0
                            ? "Already up to date"
                            : "Cannot pull right now"}
                        </div>
                        <p className="text-bea-text-primary">
                          {pullPreview.blocking_reason}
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
          {deployLoading && <PreviewSkeleton />}

          {deployError &&
            !deployLoading &&
            !(isPull ? pullPreview : preview) && (
              <div className="p-5">
                <div className="alert alert-danger text-xs">
                  <AlertTriangle
                    className="mt-0.5 size-4 shrink-0"
                    aria-hidden="true"
                  />
                  <div className="whitespace-pre-wrap">{deployError}</div>
                </div>
              </div>
            )}

          {result && (
            <div className="flex-1 space-y-3 overflow-y-auto p-5">
              <div className="space-y-3 rounded-xl border border-bea-emerald/50 bg-bea-card p-4">
                <div className="alert alert-success text-sm font-semibold">
                  <CheckCircle2
                    className="mt-0.5 size-4 shrink-0"
                    aria-hidden="true"
                  />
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

          {pullResult && (
            <div className="flex-1 space-y-3 overflow-y-auto p-5">
              <div className="space-y-3 rounded-xl border border-bea-emerald/50 bg-bea-card p-4">
                <div className="alert alert-success text-sm font-semibold">
                  <CheckCircle2
                    className="mt-0.5 size-4 shrink-0"
                    aria-hidden="true"
                  />
                  <span>
                    Pulled <code>origin/{pullResult.branch}</code> into Local{" "}
                    {envLabel} (
                    <code>
                      {pullResult.before_sha || "?"} →{" "}
                      {pullResult.after_sha || "?"}
                    </code>
                    )
                  </span>
                </div>
                {pullResult.updated_files.length > 0 && (
                  <div className="space-y-1 text-xs">
                    <div className="font-semibold text-bea-text-strong">
                      Updated service files ({pullResult.updated_files.length})
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {pullResult.updated_files.map((fp) => (
                        <span key={fp} className="tag tag-neutral font-mono">
                          {fp}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
                <pre className="log-panel max-h-72 overflow-auto rounded-lg p-3 font-mono text-[11px]">
                  {pullResult.logs.join("\n")}
                </pre>
              </div>
            </div>
          )}

          {/* Split-Pane Workspace: Left File List Sidebar + Main Middle Diff Section */}
          {!hasAnyResult &&
            !deployLoading &&
            ((isPull && pullPreview) || (!isPull && preview)) && (
              <div className="flex min-h-0 flex-1 flex-col overflow-hidden md:flex-row">
                {/* Left Sidebar */}
                <aside className="flex max-h-56 w-full shrink-0 flex-col border-b border-bea-border bg-bea-card md:max-h-none md:w-72 md:border-b-0 md:border-r lg:w-80">
                  <div className="flex shrink-0 items-center justify-between gap-2 border-b border-bea-border px-3 py-2 text-xs">
                    <span className="font-semibold tracking-wide text-bea-text-secondary uppercase">
                      {isPull
                        ? `Incoming Files (${activeChangedFiles.length})`
                        : `Files (${
                            preview?.can_deploy
                              ? `${selectedFiles.length}/${activeChangedFiles.length}`
                              : activeChangedFiles.length
                          })`}
                    </span>
                    {!isPull &&
                      preview?.can_deploy &&
                      activeChangedFiles.length > 0 && (
                        <button
                          type="button"
                          onClick={toggleAllFiles}
                          className="link text-xs"
                        >
                          {selectedFiles.length === activeChangedFiles.length
                            ? "Deselect all"
                            : "Select all"}
                        </button>
                      )}
                  </div>

                  <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto p-1.5">
                    {activeChangedFiles.length === 0 ? (
                      <div className="px-2 py-4 text-center text-xs text-bea-text-secondary">
                        {isPull ? "No incoming file changes" : "No changed files"}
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
                            <FileCode2
                              className="size-3.5 shrink-0 text-bea-text-secondary"
                              aria-hidden="true"
                            />
                            <span className="truncate">
                              {isPull ? "All incoming files" : "All changed files"}
                            </span>
                          </span>
                          <span className="tag tag-neutral font-mono">
                            {activeChangedFiles.length}
                          </span>
                        </button>

                        {activeChangedFiles.map((f) => {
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
                              {!isPull && (
                                <input
                                  type="checkbox"
                                  disabled={!preview?.can_deploy}
                                  checked={isChecked}
                                  onChange={() => toggleFile(f.path)}
                                  aria-label={`Stage ${f.path}`}
                                  className="checkbox shrink-0"
                                />
                              )}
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

                  {!isPull && preview && preview.unpushed_commits.length > 0 && (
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

                  {isPull &&
                    pullPreview &&
                    pullPreview.incoming_commits.length > 0 && (
                      <div className="max-h-32 shrink-0 overflow-y-auto border-t border-bea-border bg-bea-surface-subtle p-2.5 text-xs">
                        <div className="font-semibold text-bea-text-strong">
                          Incoming Commits ({pullPreview.incoming_commits.length}
                          )
                        </div>
                        <ul className="mt-1 space-y-0.5 font-mono text-[11px] text-bea-text-secondary">
                          {pullPreview.incoming_commits.map((c, idx) => (
                            <li key={idx} className="truncate" title={c}>
                              {c}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                </aside>

                {/* Main Middle Section: Diff Viewer + Commit Message (for Push/Promote) */}
                <main className="flex min-h-0 min-w-0 flex-1 flex-col">
                  <div className="flex shrink-0 items-center justify-between gap-2 border-b border-bea-border bg-bea-surface-subtle px-4 py-2 text-xs">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="font-semibold tracking-wide text-bea-text-secondary uppercase">
                        {isPull ? "Incoming Diff" : "Git Diff"}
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
                          All files ({activeChangedFiles.length})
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
                        <AlertTriangle
                          className="mt-0.5 size-4 shrink-0"
                          aria-hidden="true"
                        />
                        <div className="whitespace-pre-wrap">{deployError}</div>
                      </div>
                    </div>
                  )}

                  {!isPull &&
                    preview?.can_deploy &&
                    selectedFiles.length > 0 && (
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
            <ShieldCheck
              className="size-4 shrink-0 text-bea-emerald"
              aria-hidden="true"
            />
            <span>
              {isPull
                ? "Human-only pull — fetches origin and updates the selected local repository"
                : "Human-only push — sibling monorepo services are excluded from staging"}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={executing}
              className="btn btn-secondary"
            >
              <span>{hasAnyResult ? "Close" : "Cancel"}</span>
            </button>
            {!hasAnyResult && (
              <button
                type="button"
                disabled={!canSubmit}
                onClick={handleSubmit}
                title={
                  isPull
                    ? !pullPreview?.can_pull && pullPreview?.blocking_reason
                      ? pullPreview.blocking_reason
                      : undefined
                    : !preview?.can_deploy && preview?.blocking_reason
                    ? preview.blocking_reason
                    : undefined
                }
                className="btn btn-solar"
              >
                {executing ? (
                  <Loader2
                    className="size-4 shrink-0 animate-spin"
                    aria-hidden="true"
                  />
                ) : isPull ? (
                  <ArrowDownToLine
                    className="size-4 shrink-0"
                    aria-hidden="true"
                  />
                ) : isPromote ? (
                  <ArrowLeftRight
                    className="size-4 shrink-0"
                    aria-hidden="true"
                  />
                ) : (
                  <Rocket className="size-4 shrink-0" aria-hidden="true" />
                )}
                <span>
                  {isPull
                    ? executing
                      ? `Pulling into ${envLabel}...`
                      : `Pull into ${envLabel} (${
                          pullPreview?.branch || "main"
                        })`
                    : executing
                    ? "Committing & Pushing..."
                    : isPromote && resolvedSourceLabel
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
