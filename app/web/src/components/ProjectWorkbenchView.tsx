"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  FolderPlus,
  LayoutGrid,
} from "lucide-react";
import { AuthLoginModal } from "@ag-workbench/components/AuthLoginModal";
import { useAgentWorkbench } from "@ag-workbench/hooks/useAgentWorkbench";
import type {
  ComposerInsertRequest,
  SearchMentionsHandler,
  ToolSummarizer,
} from "@ag-workbench/types";
import type { ComposerMentionToken } from "@ag-workbench/utils/composerTokens";
import {
  deriveBrowserIconStatus,
  type BrowserIconStatus,
} from "@ag-workbench/utils/browserStatusIcon";
import { clearWorkspaceSessionStorage } from "@ag-workbench/utils/workbenchStorage";
import type { WidgetSize } from "@/components/AgentWidget";
import { AgentWidgetLauncher } from "@/components/AgentWidgetLauncher";
import { EvalDashboard } from "@/components/EvalDashboard";
import { HeaderBar } from "@/components/HeaderBar";
import type { ProjectConfigSavePayload } from "@/components/ProjectConfigForm";
import { useProjects } from "@/components/ProjectsProvider";
import { apiUrl } from "@/lib/basePath";
import { streamEvalJobWithReconnect } from "@/lib/evalJobStream";
import { createEvalRunStore } from "@/lib/evalRunStore";
import {
  EVAL_MENTION_PREFIXES,
  buildKnownEvalMentions,
  enrichEvalMessageWithContext,
  searchEvalMentions,
  stripEvalContextBlock,
} from "@/lib/evalMentions";
import {
  extractSuiteSyncFromToolEvent,
  shouldPollLiveEvalJobOnEvent,
} from "@/lib/evalToolSync";
import {
  parseCaseIdsFilter,
  serializeCaseIdsFilter,
} from "@/lib/caseSelection";
import {
  deleteProjectById,
  saveProjectAndSyncSuites,
} from "@/lib/projectConfigClient";
import { getActiveRepoPath, getRepoEnvs } from "@/lib/projectEnvConfig";
import {
  readStoredWidgetOpen,
  writeStoredWidgetOpen,
} from "@/lib/evalDashboardStorage";
import {
  buildProjectDocumentTitle,
  getHomePickerHref,
  getNewProjectHref,
  getProjectHref,
  parseRunIndexParam,
  readStoredProjectId,
  resolveActiveProjectId,
  resolveProjectEnv,
  writeStoredProjectId,
} from "@/lib/projectSelection";
import type {
  EnvName,
  EvalCaseSummary,
  EvalOverview,
  ProjectSummary,
  WorkspaceGitInfo,
} from "@/lib/types";

const AgentWidget = dynamic(
  () => import("@/components/AgentWidget").then((mod) => mod.AgentWidget),
  { ssr: false }
);
const GitDeployModal = dynamic(
  () => import("@/components/GitDeployModal").then((mod) => mod.GitDeployModal),
  { ssr: false }
);
const ImportXlsxModal = dynamic(
  () =>
    import("@/components/ImportXlsxModal").then((mod) => mod.ImportXlsxModal),
  { ssr: false }
);
const ProjectConfigModal = dynamic(
  () =>
    import("@/components/ProjectConfigModal").then(
      (mod) => mod.ProjectConfigModal
    ),
  { ssr: false }
);
const SuiteModal = dynamic(
  () => import("@/components/SuiteModal").then((mod) => mod.SuiteModal),
  { ssr: false }
);

const WORKBENCH_API_BASE = apiUrl("/api/workbench");
const WIDGET_SIZE_STORAGE_KEY = "ag-widget-size";

const askToolSummarizer: ToolSummarizer = (name, args) => {
  const envTag =
    typeof args?.env === "string" && args.env.trim()
      ? args.env.trim().toUpperCase()
      : "";
  const prefix = envTag ? `[${envTag}] ` : "";

  if (name === "list_eval_suites") {
    return {
      summary: `${prefix}List Eval suites`,
      consumedKeys: ["env", "search", "limit", "offset"],
    };
  }
  if (name === "get_eval_summary") {
    return {
      summary: `${prefix}Eval suite summary`,
      consumedKeys: ["env", "suite_id", "job_id"],
    };
  }
  if (name === "query_eval_cases") {
    const status = typeof args?.status === "string" ? args.status : "ALL";
    return {
      summary: `${prefix}Query Eval cases (${status})`,
      consumedKeys: ["env", "suite_id", "status", "job_id"],
    };
  }
  if (name === "get_eval_case_detail") {
    const caseId = typeof args?.case_id === "string" ? args.case_id.trim() : "";
    return {
      summary: caseId ? `${prefix}Case ${caseId}` : `${prefix}Case detail`,
      consumedKeys: ["case_id", "env", "suite_id", "job_id", "run_indices"],
    };
  }
  if (name === "run_eval_check") {
    const rawCaseIds = args?.case_ids;
    const caseIds = Array.isArray(rawCaseIds)
      ? rawCaseIds.map((x) => String(x || "").trim()).filter(Boolean).join(", ")
      : typeof rawCaseIds === "string"
        ? parseCaseIdsFilter(rawCaseIds).join(", ") || rawCaseIds.trim()
        : "";
    const runs = typeof args?.runs === "number" ? args.runs : undefined;
    const base = caseIds ? `Cases: ${caseIds}` : "Full Eval suite";
    const prefixed = envTag ? `${envTag}: ${base}` : base;
    return {
      summary: runs && runs > 1 ? `${prefixed} (${runs}x)` : prefixed,
      consumedKeys: ["case_ids", "runs", "concurrency", "env", "suite_id"],
    };
  }
  if (name === "create_or_update_eval_suite") {
    const suiteName = typeof args?.name === "string" ? args.name.trim() : "";
    return {
      summary: suiteName ? `${prefix}Save suite '${suiteName}'` : `${prefix}Save Eval suite`,
      consumedKeys: ["env", "suite_id", "name"],
    };
  }
  if (name === "upsert_eval_cases") {
    const count = Array.isArray(args?.cases) ? args.cases.length : undefined;
    return {
      summary:
        typeof count === "number"
          ? `${prefix}Upsert ${count} Eval case(s)`
          : `${prefix}Upsert Eval cases`,
      consumedKeys: ["env", "suite_id"],
    };
  }
  if (name === "inspect_xlsx_file") {
    const fn = typeof args?.xlsx_path === "string" ? args.xlsx_path.split("/").pop() : "";
    return {
      summary: fn ? `Inspect ${fn}` : "Inspect .xlsx workbook",
      consumedKeys: ["xlsx_path", "sheet_name"],
    };
  }
  if (name === "import_xlsx_suite") {
    const srcName =
      typeof args?.source_filename === "string" && args.source_filename.trim()
        ? args.source_filename.trim()
        : typeof args?.xlsx_path === "string"
        ? args.xlsx_path.split("/").pop() || ""
        : "";
    return {
      summary: srcName ? `${prefix}Import ${srcName}` : `${prefix}Import .xlsx suite`,
      consumedKeys: ["env", "xlsx_path", "source_filename", "suite_name", "sheet_name"],
    };
  }
  if (name === "export_xlsx_suite") {
    return {
      summary: `${prefix}Export .xlsx results`,
      consumedKeys: ["env", "suite_id", "job_id"],
    };
  }
  if (name === "get_git_diff") {
    return {
      summary: envTag ? `Git diff (${envTag})` : "Scoped git diff",
      consumedKeys: ["env"],
    };
  }
  if (name === "compare_envs") {
    const src = typeof args?.source_env === "string" ? args.source_env.toUpperCase() : "";
    const dst = typeof args?.target_env === "string" ? args.target_env.toUpperCase() : "";
    return {
      summary: src && dst ? `${src} vs ${dst} diff` : "Compare environments",
      consumedKeys: ["source_env", "target_env"],
    };
  }
  return null;
};

export interface ProjectWorkbenchViewProps {
  routeProjectId: string;
}

export function ProjectWorkbenchView({
  routeProjectId,
}: ProjectWorkbenchViewProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const {
    projects,
    projectsLoading,
    hostVersion,
    reloadProjects,
    resolvedTheme,
    setThemePreference,
  } = useProjects();

  const normalizedRouteId = routeProjectId.trim();
  const activeProjectId = useMemo(
    () =>
      resolveActiveProjectId({
        projects,
        routeProjectId: normalizedRouteId,
      }),
    [projects, normalizedRouteId]
  );
  const activeProject = useMemo(
    () =>
      activeProjectId
        ? projects.find((p) => p.id === activeProjectId) || null
        : null,
    [projects, activeProjectId]
  );

  const rawEnvParam = searchParams.get("env");
  const rawSuiteParam = (searchParams.get("suite") || "").trim();
  const rawJobParam = (searchParams.get("job") || "").trim();
  const rawCaseParam = (searchParams.get("case") || "").trim();
  const rawRunParam = parseRunIndexParam(searchParams.get("run"));

  const activeEnv: EnvName = useMemo(() => {
    if (!activeProject) return "dev";
    return resolveProjectEnv({
      project: activeProject,
      requestedEnv: rawEnvParam,
    });
  }, [activeProject, rawEnvParam]);

  const [overviewSuiteId, setOverviewSuiteId] = useState<string>("");
  const activeSuiteId = rawSuiteParam || overviewSuiteId;
  const selectedJobId = rawJobParam;

  const activeProjectIdRef = useRef<string>("");
  activeProjectIdRef.current = activeProjectId;
  const activeEnvRef = useRef<EnvName>("dev");
  activeEnvRef.current = activeEnv;
  const activeSuiteIdRef = useRef<string>("");
  activeSuiteIdRef.current = activeSuiteId;
  const selectedJobIdRef = useRef<string>("");
  selectedJobIdRef.current = selectedJobId;
  const selectedCaseIdRef = useRef<string>("");
  selectedCaseIdRef.current = rawCaseParam;
  const selectedRunIndexRef = useRef<number | null>(null);
  selectedRunIndexRef.current = rawRunParam;

  const [overview, setOverview] = useState<EvalOverview | null>(null);
  const [overviewVersion, setOverviewVersion] = useState(0);

  const [gitInfoByEnv, setGitInfoByEnv] = useState<
    Partial<Record<EnvName, WorkspaceGitInfo>>
  >({});
  const [gitLoading, setGitLoading] = useState(false);
  const [gitDeployOpen, setGitDeployOpen] = useState(false);

  const [editingProject, setEditingProject] = useState<ProjectSummary | null>(
    null
  );
  const [suiteModalState, setSuiteModalState] = useState<{
    open: boolean;
    mode: "create" | "edit";
    suiteId?: string | null;
  }>({ open: false, mode: "create" });
  const [importXlsxOpen, setImportXlsxOpen] = useState(false);

  const [evalRunning, setEvalRunning] = useState(false);
  const [startingRun, setStartingRun] = useState(false);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const streamingJobIdRef = useRef<string | null>(null);
  const streamAbortRef = useRef<AbortController | null>(null);
  const pendingNavJobIdRef = useRef<string>("");
  const [evalRunStore] = useState(() => createEvalRunStore());

  useEffect(() => {
    return () => {
      streamAbortRef.current?.abort();
      streamAbortRef.current = null;
      evalRunStore.dispose();
    };
  }, [evalRunStore]);

  const [widgetOpen, setWidgetOpen] = useState(false);
  const [widgetMounted, setWidgetMounted] = useState(false);
  const [hydratedWidgetProjectId, setHydratedWidgetProjectId] = useState("");
  const [widgetSize, setWidgetSize] = useState<WidgetSize>("compact");
  const [loadedCases, setLoadedCases] = useState<EvalCaseSummary[]>([]);
  const [composerInsertRequest, setComposerInsertRequest] =
    useState<ComposerInsertRequest | null>(null);
  const insertNonceRef = useRef(0);
  const [jumpToCaseRequest, setJumpToCaseRequest] = useState<{
    caseId: string;
    jobId?: string;
    nonce: number;
  } | null>(null);
  const jumpNonceRef = useRef(0);

  useEffect(() => {
    try {
      const saved = window.sessionStorage.getItem(WIDGET_SIZE_STORAGE_KEY);
      if (saved === "compact" || saved === "expanded") {
        setWidgetSize(saved);
      }
    } catch {
      // ignore storage errors
    }
  }, []);

  useEffect(() => {
    if (!activeProjectId) {
      setWidgetOpen(false);
      setWidgetMounted(false);
      setHydratedWidgetProjectId("");
      return;
    }
    const storedOpen = readStoredWidgetOpen(activeProjectId);
    setWidgetOpen(storedOpen);
    if (storedOpen) {
      setWidgetMounted(true);
    }
    setHydratedWidgetProjectId(activeProjectId);
  }, [activeProjectId]);

  useEffect(() => {
    if (!activeProjectId || hydratedWidgetProjectId !== activeProjectId) {
      return;
    }
    writeStoredWidgetOpen(activeProjectId, widgetOpen);
  }, [activeProjectId, hydratedWidgetProjectId, widgetOpen]);

  const handleToggleWidgetSize = useCallback(() => {
    setWidgetSize((prev) => {
      const next: WidgetSize = prev === "expanded" ? "compact" : "expanded";
      try {
        window.sessionStorage.setItem(WIDGET_SIZE_STORAGE_KEY, next);
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }, []);

  // Remember last opened project for root `/` auto-resume
  useEffect(() => {
    if (activeProject) {
      writeStoredProjectId(activeProject.id);
    }
  }, [activeProject]);

  // Normalize URL query `?env=` so every browser tab preserves its exact environment link
  useEffect(() => {
    if (!activeProject) return;
    if (rawEnvParam !== activeEnv) {
      router.replace(
        getProjectHref(activeProject.id, {
          env: activeEnv,
          suiteId: rawSuiteParam || undefined,
          jobId: rawJobParam || undefined,
          caseId: rawCaseParam || undefined,
          runIndex: rawRunParam ?? undefined,
        }),
        { scroll: false }
      );
    }
  }, [
    activeProject,
    activeEnv,
    rawEnvParam,
    rawSuiteParam,
    rawJobParam,
    rawCaseParam,
    rawRunParam,
    router,
  ]);

  // Sync browser tab title with active project
  useEffect(() => {
    document.title = buildProjectDocumentTitle(activeProject?.name);
  }, [activeProject?.name]);

  const loadOverview = useCallback(
    async (
      projId: string,
      env: EnvName,
      suiteId?: string,
      jobId?: string
    ): Promise<EvalOverview | null> => {
      if (!projId) return null;
      try {
        const params = new URLSearchParams({ env });
        if (suiteId && suiteId.trim()) params.set("suite_id", suiteId.trim());
        if (jobId && jobId.trim()) params.set("job_id", jobId.trim());
        const res = await fetch(
          apiUrl(
            `/api/projects/${encodeURIComponent(
              projId
            )}/eval/overview?${params.toString()}`
          )
        );
        if (res.ok) {
          const data = (await res.json()) as EvalOverview;
          setOverview(data);
          setOverviewSuiteId(data.active_suite?.id || "");
          const targetJobId = (jobId ?? selectedJobIdRef.current ?? "").trim();
          const matchedActiveJob = targetJobId
            ? (data.active_jobs || []).find((j) => j.job_id === targetJobId)
            : undefined;
          if (matchedActiveJob) {
            evalRunStore.seedFromMeta(matchedActiveJob);
          }
          setOverviewVersion((v) => v + 1);
          return data;
        }
      } catch {
        // ignore transient overview fetch errors
      }
      return null;
    },
    [evalRunStore]
  );

  const loadAllGitDiffs = useCallback(
    async (proj: typeof activeProject) => {
      const repoEnvs = getRepoEnvs(proj);
      if (!proj || repoEnvs.length === 0) {
        setGitInfoByEnv({});
        return;
      }
      setGitLoading(true);
      try {
        const pairs = await Promise.all(
          repoEnvs.map(async (env) => {
            const res = await fetch(
              apiUrl(
                `/api/projects/${encodeURIComponent(proj.id)}/git-diff?env=${env}`
              )
            );
            if (!res.ok) return [env, null] as const;
            return [env, (await res.json()) as WorkspaceGitInfo] as const;
          })
        );
        const nextMap: Partial<Record<EnvName, WorkspaceGitInfo>> = {};
        for (const [env, info] of pairs) {
          if (info) nextMap[env] = info;
        }
        setGitInfoByEnv(nextMap);
      } finally {
        setGitLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    if (!activeProject) return;
    streamAbortRef.current?.abort();
    streamAbortRef.current = null;
    streamingJobIdRef.current = null;
    pendingNavJobIdRef.current = "";
    setActiveJobId(null);
    setEvalRunning(false);
    evalRunStore.reset();
    setOverviewSuiteId("");
  }, [activeProject?.id, activeEnv, evalRunStore]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!activeProject) return;
    void loadOverview(activeProject.id, activeEnv, rawSuiteParam, rawJobParam);
  }, [activeProject?.id, activeEnv, rawSuiteParam, rawJobParam, loadOverview]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!activeProject) {
      setGitInfoByEnv({});
      return;
    }
    void loadAllGitDiffs(activeProject);
  }, [activeProject, loadAllGitDiffs]);

  const pollForAiStartedJob = useCallback(() => {
    const currProjId = activeProjectIdRef.current;
    if (!currProjId) return;
    const targetEnv = activeEnvRef.current;
    const checkOnce = async () => {
      try {
        const params = new URLSearchParams({ env: targetEnv });
        if (activeSuiteIdRef.current) {
          params.set("suite_id", activeSuiteIdRef.current);
        }
        const res = await fetch(
          apiUrl(
            `/api/projects/${encodeURIComponent(
              currProjId
            )}/eval/overview?${params.toString()}`
          )
        );
        if (!res.ok) return;
        const data = (await res.json()) as EvalOverview;
        const liveJob = (data.active_jobs || []).find(
          (j) => j.status === "running"
        );
        if (liveJob && liveJob.job_id !== streamingJobIdRef.current) {
          pendingNavJobIdRef.current = liveJob.job_id;
          setOverview(data);
          if (liveJob.suite_id) {
            setOverviewSuiteId(liveJob.suite_id);
          }
          evalRunStore.seedFromMeta(liveJob);
          selectedRunIndexRef.current = null;
          router.replace(
            getProjectHref(currProjId, {
              env: targetEnv,
              suiteId: liveJob.suite_id || activeSuiteIdRef.current || undefined,
              jobId: liveJob.job_id,
              caseId: selectedCaseIdRef.current || undefined,
            }),
            { scroll: false }
          );
        }
      } catch {
        // ignore transient polling errors
      }
    };
    window.setTimeout(() => void checkOnce(), 450);
    window.setTimeout(() => void checkOnce(), 1500);
  }, [evalRunStore, router]);

  const wb = useAgentWorkbench({
    workspaceId: activeProjectId,
    workspaceName: activeProject?.name,
    apiBase: WORKBENCH_API_BASE,
    isChatVisible: widgetOpen,
    onEvent: (ev) => {
      if (ev.type === "git_diff_updated") {
        const evProjId =
          typeof ev.workspace_id === "string" ? ev.workspace_id : "";
        const currProjId = activeProjectIdRef.current;
        if (!evProjId || evProjId === currProjId) {
          if (ev.env_git && typeof ev.env_git === "object") {
            setGitInfoByEnv(
              ev.env_git as Partial<Record<EnvName, WorkspaceGitInfo>>
            );
          } else if (ev.git) {
            setGitInfoByEnv((prev) => ({
              ...prev,
              [activeEnvRef.current]: ev.git as WorkspaceGitInfo,
            }));
          }
        }
        if (currProjId || evProjId) void reloadProjects();
      }

      if (shouldPollLiveEvalJobOnEvent(ev)) {
        pollForAiStartedJob();
      }

      const sync = extractSuiteSyncFromToolEvent(ev);
      if (sync) {
        const currProjId = activeProjectIdRef.current;
        if (currProjId) {
          const nextEnv = sync.env || activeEnvRef.current;
          const nextSuiteId = sync.suiteId || activeSuiteIdRef.current;
          const nextJobId = sync.jobId || "";
          const sameScope =
            nextEnv === activeEnvRef.current &&
            nextSuiteId === activeSuiteIdRef.current;
          const preservedCase = sameScope
            ? selectedCaseIdRef.current || undefined
            : undefined;
          if (!sameScope) {
            selectedCaseIdRef.current = "";
          }
          selectedRunIndexRef.current = null;
          router.replace(
            getProjectHref(currProjId, {
              env: nextEnv,
              suiteId: nextSuiteId || undefined,
              jobId: nextJobId || undefined,
              caseId: preservedCase,
            }),
            { scroll: false }
          );
          void loadOverview(currProjId, nextEnv, nextSuiteId, nextJobId);
        }
      }
    },
    onTurnDone: () => {
      const projId = activeProjectIdRef.current;
      if (!projId) return;
      void reloadProjects();
      void loadOverview(
        projId,
        activeEnvRef.current,
        activeSuiteIdRef.current,
        selectedJobIdRef.current
      );
    },
    notifications: {
      appId: "ask-ask-something",
      appName: "AskAsk* Workbench",
    },
  });

  const handleSelectProject = (nextProjId: string) => {
    writeStoredProjectId(nextProjId);
  };

  const handleSelectEnv = (env: EnvName) => {
    if (!activeProjectId) return;
    selectedCaseIdRef.current = "";
    selectedRunIndexRef.current = null;
    router.replace(
      getProjectHref(activeProjectId, {
        env,
        suiteId: activeSuiteId || undefined,
      }),
      { scroll: false }
    );
    // Persist active_env on project so agent tools default to this env too
    fetch(apiUrl(`/api/projects/${encodeURIComponent(activeProjectId)}`), {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ active_env: env }),
    })
      .then(() => reloadProjects())
      .catch(() => {});
  };

  const handleSaveProjectConfig = async (payload: ProjectConfigSavePayload) => {
    const savedProj = await saveProjectAndSyncSuites(payload);
    await reloadProjects();
    if (savedProj.id !== activeProjectIdRef.current) {
      return;
    }
    const nextEnv = savedProj.configured_envs.includes(activeEnv)
      ? activeEnv
      : savedProj.active_env;
    const sameEnv = nextEnv === activeEnv;
    const preservedCase = sameEnv
      ? selectedCaseIdRef.current || undefined
      : undefined;
    if (!sameEnv) {
      selectedCaseIdRef.current = "";
    }
    selectedRunIndexRef.current = null;
    router.replace(
      getProjectHref(savedProj.id, {
        env: nextEnv,
        suiteId: activeSuiteIdRef.current || undefined,
        caseId: preservedCase,
      }),
      { scroll: false }
    );
    await loadOverview(savedProj.id, nextEnv, activeSuiteIdRef.current);
    await loadAllGitDiffs(savedProj);
  };

  const handleDeleteProject = async (projectId: string) => {
    await deleteProjectById(projectId);
    clearWorkspaceSessionStorage(projectId);
    writeStoredWidgetOpen(projectId, false);
    if (readStoredProjectId() === projectId) {
      writeStoredProjectId("");
    }
    await reloadProjects();
    if (projectId === activeProjectIdRef.current) {
      router.replace(getHomePickerHref());
    }
  };

  const wbNotifyRef = useRef(wb.notify);
  wbNotifyRef.current = wb.notify;
  const activeProjectNameRef = useRef(activeProject?.name || "");
  activeProjectNameRef.current = activeProject?.name || "";

  const attachToJobStream = useCallback(
    async (
      jobId: string,
      projId: string,
      env: EnvName,
      chosenSuiteId: string
    ) => {
      if (!jobId || streamingJobIdRef.current === jobId) return;
      if (streamAbortRef.current) {
        streamAbortRef.current.abort();
        streamAbortRef.current = null;
      }
      const controller = new AbortController();
      streamAbortRef.current = controller;
      streamingJobIdRef.current = jobId;
      setActiveJobId(jobId);
      setEvalRunning(true);
      try {
        await streamEvalJobWithReconnect({
          url: apiUrl(`/api/eval/jobs/${encodeURIComponent(jobId)}/stream`),
          signal: controller.signal,
          onEvent: (ev) => {
            evalRunStore.applyEvent(ev);
          },
          onDone: async (ev) => {
            wbNotifyRef.current({
              title:
                ev.exit_code === 0 ? "Test run passed" : "Test run finished",
              body: `${activeProjectNameRef.current || projId} (${env.toUpperCase()}) · ${ev.status} (exit=${ev.exit_code})`,
              tag: `eval:${projId}:${env}`,
            });
            const currentSelectedJob = selectedJobIdRef.current;
            // Scenario B: stay on ?job=<jobId> when finished so the user inspects that run's results.
            await loadOverview(
              projId,
              env,
              chosenSuiteId,
              currentSelectedJob || ""
            );
            await reloadProjects();
          },
          onFlush: () => {
            evalRunStore.flush();
          },
          onReconnectExhausted: async () => {
            const currentSelectedJob = selectedJobIdRef.current;
            const latestOverview = await loadOverview(
              projId,
              env,
              chosenSuiteId,
              currentSelectedJob || ""
            );
            await reloadProjects();
            if (latestOverview && evalRunStore.getSnapshot().jobId === jobId) {
              const stillRunning = (latestOverview.active_jobs || []).some(
                (j) => j.job_id === jobId && j.status === "running"
              );
              if (!stillRunning) {
                const matchedRun = (latestOverview.runs || []).find(
                  (r) => r.job_id === jobId
                );
                evalRunStore.applyEvent({
                  type: "done",
                  status: matchedRun?.status || "completed",
                  exit_code: matchedRun?.exit_code ?? 0,
                  suite_id: chosenSuiteId,
                  summary: latestOverview.summary,
                });
              }
            }
          },
        });
      } finally {
        evalRunStore.flush();
        if (streamAbortRef.current === controller) {
          streamAbortRef.current = null;
          if (streamingJobIdRef.current === jobId) {
            streamingJobIdRef.current = null;
          }
          setActiveJobId(null);
          setEvalRunning(false);
        }
      }
    },
    [evalRunStore, loadOverview, reloadProjects]
  );

  // URL-driven SSE attach & cleanup: join live stream only when ?job=<id> matches a running job in overview.active_jobs
  useEffect(() => {
    if (pendingNavJobIdRef.current) {
      if (selectedJobId === pendingNavJobIdRef.current) {
        pendingNavJobIdRef.current = "";
      } else {
        return;
      }
    }

    const currentStoreJobId = evalRunStore.getSnapshot().jobId;
    if (!selectedJobId) {
      if (streamingJobIdRef.current || currentStoreJobId) {
        streamAbortRef.current?.abort();
        streamAbortRef.current = null;
        streamingJobIdRef.current = null;
        setActiveJobId(null);
        setEvalRunning(false);
        evalRunStore.reset();
      }
      return;
    }

    if (
      (streamingJobIdRef.current && streamingJobIdRef.current !== selectedJobId) ||
      (currentStoreJobId && currentStoreJobId !== selectedJobId)
    ) {
      streamAbortRef.current?.abort();
      streamAbortRef.current = null;
      streamingJobIdRef.current = null;
      setActiveJobId(null);
      setEvalRunning(false);
      evalRunStore.reset();
    }

    const matchedLiveJob = (overview?.active_jobs || []).find(
      (j) => j.job_id === selectedJobId && j.status === "running"
    );
    if (
      matchedLiveJob &&
      activeProjectId &&
      streamingJobIdRef.current !== selectedJobId
    ) {
      evalRunStore.seedFromMeta(matchedLiveJob);
      void attachToJobStream(
        selectedJobId,
        activeProjectId,
        activeEnv,
        matchedLiveJob.suite_id || overview?.active_suite?.id || activeSuiteId
      );
    }
  }, [
    selectedJobId,
    overview?.active_jobs,
    overview?.active_suite?.id,
    activeProjectId,
    activeEnv,
    activeSuiteId,
    attachToJobStream,
    evalRunStore,
  ]);

  const handleCancelEvalRun = useCallback(
    async (jobId?: string) => {
      const targetId = jobId || activeJobId;
      if (!targetId) return;
      try {
        const res = await fetch(
          apiUrl(`/api/eval/jobs/${encodeURIComponent(targetId)}/cancel`),
          { method: "POST" }
        );
        if (
          res.ok &&
          targetId !== streamingJobIdRef.current &&
          activeProjectIdRef.current
        ) {
          void loadOverview(
            activeProjectIdRef.current,
            activeEnvRef.current,
            activeSuiteIdRef.current,
            selectedJobIdRef.current
          );
        }
      } catch {
        // ignore network error; stream closes when stopped
      }
    },
    [activeJobId, loadOverview]
  );

  const handleStartEvalRun = async (req: {
    suite_id?: string;
    name?: string;
    case_ids?: string | string[];
    turn?: number;
    runs?: number;
    source_job_id?: string;
    triggered_by?: string;
  }) => {
    if (!activeProjectId || startingRun) return;
    const chosenSuiteId = req.suite_id || activeSuiteId;
    const filterList = parseCaseIdsFilter(req.case_ids);
    const requestCaseIds = Array.isArray(req.case_ids)
      ? filterList
      : req.case_ids || "";
    const serializedCaseIdsFilter = Array.isArray(req.case_ids)
      ? serializeCaseIdsFilter(filterList)
      : req.case_ids || "";
    const estimatedCases =
      filterList.length > 0 ? filterList.length : overview?.questions_count || 0;

    setStartingRun(true);
    try {
      const res = await fetch(
        apiUrl(`/api/projects/${encodeURIComponent(activeProjectId)}/eval/run`),
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            env: activeEnv,
            suite_id: chosenSuiteId || undefined,
            name: req.name?.trim() || "",
            case_ids: requestCaseIds,
            turn: req.turn,
            runs: req.runs ?? 1,
            source_job_id: req.source_job_id || undefined,
            triggered_by: req.triggered_by?.trim() || undefined,
          }),
        }
      );
      const data = await res.json();
      if (!res.ok) {
        const errDetail = data.detail || "Failed to start test run";
        evalRunStore.applyEvent({
          type: "error",
          detail: errDetail,
        });
        evalRunStore.applyEvent({
          type: "done",
          status: "failed",
          exit_code: -1,
          suite_id: chosenSuiteId,
        });
        wb.notify({
          title: "Test run failed to start",
          body: `${activeProject?.name || activeProjectId} (${activeEnv.toUpperCase()}) · ${errDetail}`,
          tag: `eval:${activeProjectId}:${activeEnv}`,
        });
        return;
      }

      const newJobId = String(data.job_id || "").trim();
      if (!newJobId) return;

      streamAbortRef.current?.abort();
      streamAbortRef.current = null;
      streamingJobIdRef.current = null;
      pendingNavJobIdRef.current = newJobId;
      selectedJobIdRef.current = newJobId;

      evalRunStore.setStarting({
        jobId: newJobId,
        suiteId: chosenSuiteId,
        runName: data.name || req.name?.trim() || "",
        runNumber: typeof data.run_number === "number" ? data.run_number : 0,
        runsRequested: req.runs ?? 1,
        caseIdsFilter: serializedCaseIdsFilter,
        triggeredBy: data.triggered_by || req.triggered_by || "",
        totalCases: estimatedCases,
      });

      selectedRunIndexRef.current = null;
      router.replace(
        getProjectHref(activeProjectId, {
          env: activeEnv,
          suiteId: chosenSuiteId || undefined,
          jobId: newJobId,
          caseId: selectedCaseIdRef.current || undefined,
        }),
        { scroll: false }
      );
      setStartingRun(false);
      void loadOverview(activeProjectId, activeEnv, chosenSuiteId, newJobId);

      await attachToJobStream(
        newJobId,
        activeProjectId,
        activeEnv,
        chosenSuiteId
      );
    } catch (err) {
      evalRunStore.applyEvent({
        type: "error",
        detail: err instanceof Error ? err.message : "Failed to start test run",
      });
      evalRunStore.flush();
    } finally {
      setStartingRun(false);
    }
  };

  const handleAskReference = useCallback(
    (token: string) => {
      setWidgetMounted(true);
      setWidgetOpen(true);
      wb.markActiveSessionRead();
      setComposerInsertRequest({
        text: token,
        nonce: ++insertNonceRef.current,
      });
    },
    [wb]
  );

  const knownEvalMentions = useMemo(
    () => buildKnownEvalMentions(overview, loadedCases),
    [overview, loadedCases]
  );

  const handleSearchMentions = useCallback<SearchMentionsHandler>(
    (query, signal) =>
      searchEvalMentions({
        projectId: activeProjectId,
        env: activeEnv,
        activeSuiteId,
        selectedJobId,
        overview,
        knownMentions: knownEvalMentions,
        query,
        signal,
      }),
    [
      activeProjectId,
      activeEnv,
      activeSuiteId,
      selectedJobId,
      overview,
      knownEvalMentions,
    ]
  );

  const handleOpenMention = useCallback(
    (mention: ComposerMentionToken) => {
      const cat = (mention.category || mention.prefix || "").toLowerCase();
      if (cat === "case" && mention.identifier) {
        setJumpToCaseRequest({
          caseId: mention.identifier,
          jobId: selectedJobIdRef.current || "",
          nonce: ++jumpNonceRef.current,
        });
      } else if (
        cat === "suite" &&
        mention.identifier &&
        activeProjectIdRef.current
      ) {
        selectedCaseIdRef.current = "";
        selectedRunIndexRef.current = null;
        router.replace(
          getProjectHref(activeProjectIdRef.current, {
            env: activeEnvRef.current,
            suiteId: mention.identifier,
          }),
          { scroll: false }
        );
      }
    },
    [router]
  );

  const handleUrlCaseChange = useCallback(
    (
      nextCaseId: string,
      nextRunIndex: number | null,
      suiteIdOverride?: string
    ) => {
      const projId = activeProjectIdRef.current;
      if (!projId) return;
      const cleanCase = nextCaseId.trim();
      const cleanRun = cleanCase ? nextRunIndex : null;
      selectedCaseIdRef.current = cleanCase;
      selectedRunIndexRef.current = cleanRun;
      const nextSuite = (suiteIdOverride ?? activeSuiteIdRef.current).trim();
      router.replace(
        getProjectHref(projId, {
          env: activeEnvRef.current,
          suiteId: nextSuite || undefined,
          jobId: selectedJobIdRef.current || undefined,
          caseId: cleanCase || undefined,
          runIndex: cleanRun ?? undefined,
        }),
        { scroll: false }
      );
    },
    [router]
  );

  const launcherIconStatus = useMemo<BrowserIconStatus>(() => {
    if (widgetMounted || widgetOpen) return "idle";
    return deriveBrowserIconStatus({
      activeConversationId: wb.activeConvId,
      openTabIds: wb.conversations.map((c) => c.conversation_id),
      sessionStates: wb.sessionStates,
      streaming: wb.streaming,
    });
  }, [
    widgetMounted,
    widgetOpen,
    wb.activeConvId,
    wb.conversations,
    wb.sessionStates,
    wb.streaming,
  ]);

  const repoEnvs = useMemo(() => getRepoEnvs(activeProject), [activeProject]);
  const hasAnyRepo = repoEnvs.length > 0;
  const activeRepoPath = getActiveRepoPath(activeProject, activeEnv);
  const activeBranch = activeRepoPath
    ? activeProject?.env_git?.[activeEnv]?.branch ?? null
    : null;

  const quickPrompts = useMemo(() => {
    const pName = activeProject?.name || "this project";
    const envUpper = activeEnv.toUpperCase();
    const prompts = [
      `Summarize the Eval pass/fail status for ${pName} (${envUpper}) and main failure patterns.`,
    ];
    if (activeRepoPath) {
      prompts.push(
        `Inspect the system prompt and RAG retrieval code in the ${envUpper} repository.`
      );
    } else {
      prompts.push(
        `Analyze failing test cases on ${envUpper} and suggest new edge cases to add to this Test Set.`
      );
    }
    if (repoEnvs.length >= 2) {
      prompts.push(
        `Compare code changes between environments (${repoEnvs
          .slice(0, 2)
          .map((e) => e.toUpperCase())
          .join(" vs ")}) for ${pName}.`
      );
    } else {
      prompts.push(
        `Compare ${envUpper} Eval results against another configured environment on ${pName}.`
      );
    }
    return prompts;
  }, [activeProject?.name, activeEnv, activeRepoPath, repoEnvs]);

  const isWidgetMounted = widgetMounted || widgetOpen;

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-bea-canvas text-bea-text-primary">
      <HeaderBar
        currentRoute="project"
        projects={projects}
        activeProjectId={activeProjectId}
        activeEnv={activeEnv}
        hostVersion={wb.health?.host_version ?? hostVersion}
        onSelectProject={handleSelectProject}
        onSelectEnv={handleSelectEnv}
        onOpenConfig={(proj) => setEditingProject(proj)}
        onOpenGitDeploy={() => {
          if (activeProject) void loadAllGitDiffs(activeProject);
          setGitDeployOpen(true);
        }}
      />

      {projectsLoading ? (
        <div aria-busy="true" className="flex min-h-0 flex-1 overflow-hidden">
          <span className="sr-only" role="status">
            Loading project...
          </span>
          <div
            aria-hidden="true"
            className="hidden w-72 shrink-0 space-y-3 border-r border-bea-border bg-bea-surface-subtle p-4 md:block"
          >
            <div className="skeleton skeleton-control w-full" />
            <div className="skeleton skeleton-control w-full" />
            {Array.from({ length: 4 }).map((_, idx) => (
              <div
                key={idx}
                className="space-y-2 rounded-xl border border-bea-border bg-bea-card p-3"
              >
                <div className="skeleton skeleton-text w-20" />
                <div className="skeleton skeleton-text w-full" />
                <div className="skeleton skeleton-text w-2/3" />
              </div>
            ))}
          </div>
          <div aria-hidden="true" className="flex-1 space-y-4 bg-bea-canvas p-6">
            <div className="flex items-center justify-between gap-4">
              <div className="skeleton skeleton-title w-56" />
              <div className="skeleton skeleton-control w-32" />
            </div>
            <div className="skeleton h-36 w-full rounded-xl" />
            <div className="skeleton h-52 w-full rounded-xl" />
          </div>
        </div>
      ) : !activeProject ? (
        <div className="flex flex-1 items-center justify-center p-6">
          <div className="card w-full max-w-md space-y-4 p-6 text-center">
            <div className="mx-auto flex size-11 items-center justify-center rounded-xl bg-bea-coral/25 text-solar-red">
              <AlertTriangle className="size-5 shrink-0" aria-hidden="true" />
            </div>
            <div>
              <h1 className="text-section-title">Project not found</h1>
              <p className="mt-1.5 text-sm text-bea-text-secondary">
                No registered project matches{" "}
                <code className="rounded bg-bea-surface-subtle px-1.5 py-0.5 font-mono text-xs text-bea-text-strong">
                  {normalizedRouteId || "(empty)"}
                </code>
                . It may have been deleted or renamed.
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2.5">
              <Link href={getHomePickerHref()} className="btn btn-sm btn-solar">
                <LayoutGrid className="size-3.5 shrink-0" aria-hidden="true" />
                <span>Choose a Project</span>
              </Link>
              <Link
                href={getNewProjectHref()}
                className="btn btn-sm btn-secondary"
              >
                <FolderPlus
                  className="size-3.5 shrink-0 text-solar-red"
                  aria-hidden="true"
                />
                <span>New Project</span>
              </Link>
            </div>
          </div>
        </div>
      ) : (
        <>
          {/* Full-width Main Eval Workspace */}
          <EvalDashboard
            projectId={activeProject.id}
            projectName={activeProject.name}
            activeEnv={activeEnv}
            activeRepoPath={activeRepoPath}
            activeBranch={activeBranch}
            activeSuiteId={activeSuiteId}
            selectedJobId={selectedJobId}
            activeJobId={activeJobId}
            urlCaseId={rawCaseParam}
            urlRunIndex={rawRunParam}
            overview={overview}
            overviewVersion={overviewVersion}
            evalRunStore={evalRunStore}
            isEvalRunning={evalRunning}
            isStartingRun={startingRun}
            onSelectSuite={(sid) => {
              pendingNavJobIdRef.current = "";
              selectedJobIdRef.current = "";
              selectedCaseIdRef.current = "";
              selectedRunIndexRef.current = null;
              router.replace(
                getProjectHref(activeProject.id, {
                  env: activeEnv,
                  suiteId: sid || undefined,
                }),
                { scroll: false }
              );
            }}
            onSelectJobId={(jid) => {
              pendingNavJobIdRef.current = "";
              selectedJobIdRef.current = jid;
              selectedRunIndexRef.current = null;
              router.replace(
                getProjectHref(activeProject.id, {
                  env: activeEnv,
                  suiteId: activeSuiteId || undefined,
                  jobId: jid || undefined,
                  caseId: selectedCaseIdRef.current || undefined,
                }),
                { scroll: false }
              );
            }}
            onUrlCaseChange={handleUrlCaseChange}
            onRefresh={() => {
              void loadOverview(
                activeProject.id,
                activeEnv,
                activeSuiteId,
                selectedJobId
              );
              void reloadProjects();
            }}
            onStartRun={handleStartEvalRun}
            onCancelRun={(jid) => void handleCancelEvalRun(jid)}
            onAskReference={handleAskReference}
            onCasesLoaded={setLoadedCases}
            jumpToCaseRequest={jumpToCaseRequest}
            onOpenCreateSuite={() =>
              setSuiteModalState({ open: true, mode: "create" })
            }
            onOpenEditSuite={(sid) =>
              setSuiteModalState({ open: true, mode: "edit", suiteId: sid })
            }
            onOpenImportXlsx={() => setImportXlsxOpen(true)}
          />

          {/* Bottom-Right Floating Ask[Project] Widget (deferred until first open) */}
          {isWidgetMounted ? (
            <AgentWidget
              key={activeProject.id}
              project={activeProject}
              isOpen={widgetOpen}
              widgetSize={widgetSize}
              onOpen={() => {
                setWidgetMounted(true);
                setWidgetOpen(true);
              }}
              onMinimize={() => setWidgetOpen(false)}
              onToggleSize={handleToggleWidgetSize}
              conversations={wb.conversations}
              activeConversationId={wb.activeConvId}
              sessionStates={wb.sessionStates}
              onClearUnread={wb.markActiveSessionRead}
              workbenchProps={{
                apiBase: WORKBENCH_API_BASE,
                mode: wb.mode,
                onChangeMode: wb.setMode,
                sandboxStatus: wb.health?.sandbox_status,
                availableModels: wb.availableModels,
                selectedModel: wb.selectedModel,
                onSelectModel: wb.setSelectedModel,
                webSearchEnabled: wb.webSearchEnabled,
                onChangeWebSearch: wb.setWebSearchEnabled,
                webSearchHealth: wb.health?.web_search,
                authStatus: wb.authStatus,
                vertexProjectId: wb.health?.vertex_project_id,
                vertexLocation: wb.health?.vertex_location,
                slashCommands: wb.slashCommands,
                onSearchFiles: wb.searchWorkspaceFiles,
                onSearchMentions: handleSearchMentions,
                knownMentions: knownEvalMentions,
                mentionPrefixes: EVAL_MENTION_PREFIXES,
                onOpenMention: handleOpenMention,
                composerInsertRequest,
                formatUserMessageContent: stripEvalContextBlock,
                conversations: wb.conversations,
                totalConversations: wb.totalConversations,
                hasMoreConversations: wb.hasMoreConversations,
                activeConversationId: wb.activeConvId,
                sessionStates: wb.sessionStates,
                messages: wb.messages,
                streaming: wb.streaming,
                onSelectConversation: wb.selectConversation,
                onNewConversation: () => {
                  void wb.createConversation(activeProject.id);
                },
                onCloseConversation: wb.closeConversation,
                onDeleteConversation: wb.deleteConversation,
                onSearchConversations: wb.searchConversations,
                onRenameConversation: wb.renameConversation,
                onSendMessage: (txt, files) =>
                  wb.sendMessage(
                    enrichEvalMessageWithContext(txt, {
                      env: activeEnv,
                      activeSuiteId,
                      activeSuiteName: overview?.active_suite?.name,
                      selectedJobId,
                      overview,
                    }),
                    undefined,
                    files
                  ),
                onStopStreaming: () => wb.stopStreaming(),
                onDecideApproval: wb.decideApproval,
                emptyTitle: `Maintainer ready for ${activeProject.name}`,
                emptyDescription: hasAnyRepo
                  ? "Project-scoped chat across configured repositories and endpoints. Inspect Eval results, compare envs, apply fixes, and verify regressions."
                  : "Project-scoped chat for endpoint-only evaluation. Inspect Eval results, analyze failure patterns, and generate or refine test cases.",
                quickPrompts,
                toolSummarizer: askToolSummarizer,
                notifications: wb.notifications,
                theme: resolvedTheme,
                onChangeTheme: setThemePreference,
              }}
            />
          ) : (
            <div className="fixed right-0 bottom-5 z-40 flex flex-col items-end">
              <AgentWidgetLauncher
                title="AI Assistant"
                tooltipTitle={`AI Assistant · ${activeProject.name}`}
                status={launcherIconStatus}
                onClick={() => {
                  setWidgetMounted(true);
                  setWidgetOpen(true);
                  wb.markActiveSessionRead();
                }}
                onPrefetch={() => {
                  void import("@/components/AgentWidget");
                }}
              />
            </div>
          )}

          {editingProject && (
            <ProjectConfigModal
              open={Boolean(editingProject)}
              mode="edit"
              project={editingProject}
              activeEnv={
                editingProject.id === activeProject.id
                  ? activeEnv
                  : editingProject.active_env || "dev"
              }
              onClose={() => setEditingProject(null)}
              onSaveConfig={handleSaveProjectConfig}
              onDeleteProject={handleDeleteProject}
            />
          )}

          {suiteModalState.open && (
            <SuiteModal
              open={suiteModalState.open}
              mode={suiteModalState.mode}
              projectId={activeProject.id}
              env={activeEnv}
              suiteId={suiteModalState.suiteId}
              availableModels={wb.availableModels}
              onClose={() =>
                setSuiteModalState((prev) => ({ ...prev, open: false }))
              }
              onSaved={(sid) => {
                router.replace(
                  getProjectHref(activeProject.id, {
                    env: activeEnv,
                    suiteId: sid || undefined,
                  }),
                  { scroll: false }
                );
                void loadOverview(activeProject.id, activeEnv, sid);
                void reloadProjects();
              }}
              onDeleted={() => {
                router.replace(
                  getProjectHref(activeProject.id, { env: activeEnv }),
                  { scroll: false }
                );
                void loadOverview(activeProject.id, activeEnv);
                void reloadProjects();
              }}
            />
          )}

          {importXlsxOpen && (
            <ImportXlsxModal
              open={importXlsxOpen}
              projectId={activeProject.id}
              env={activeEnv}
              activeSuiteId={activeSuiteId}
              onClose={() => setImportXlsxOpen(false)}
              onImported={(sid) => {
                router.replace(
                  getProjectHref(activeProject.id, {
                    env: activeEnv,
                    suiteId: sid || undefined,
                  }),
                  { scroll: false }
                );
                void loadOverview(activeProject.id, activeEnv, sid);
                void reloadProjects();
              }}
            />
          )}

          {gitDeployOpen && (
            <GitDeployModal
              open={gitDeployOpen}
              onClose={() => setGitDeployOpen(false)}
              project={activeProject}
              activeEnv={activeEnv}
              gitInfoByEnv={gitInfoByEnv}
              loading={gitLoading}
              onRefresh={() => void loadAllGitDiffs(activeProject)}
              onDeployed={() => {
                void reloadProjects();
                void loadAllGitDiffs(activeProject);
              }}
            />
          )}
        </>
      )}

      <AuthLoginModal
        apiBase={WORKBENCH_API_BASE}
        authStatus={wb.authStatus}
        errorMessage={wb.authErrorMessage}
        onAuthenticated={() => {
          void wb.recheckAuthStatus(true);
        }}
        onRecheck={() => wb.recheckAuthStatus(true)}
      />
    </div>
  );
}
