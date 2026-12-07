"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  FolderPlus,
  LayoutGrid,
  Loader2,
} from "lucide-react";
import { AuthLoginModal } from "@ag-workbench/components/AuthLoginModal";
import { useAgentWorkbench } from "@ag-workbench/hooks/useAgentWorkbench";
import type {
  ComposerInsertRequest,
  SearchMentionsHandler,
  ToolSummarizer,
  WorkbenchTheme,
} from "@ag-workbench/types";
import type { ComposerMentionToken } from "@ag-workbench/utils/composerTokens";
import {
  deriveBrowserIconStatus,
  type BrowserIconStatus,
} from "@ag-workbench/utils/browserStatusIcon";
import { clearWorkspaceSessionStorage } from "@ag-workbench/utils/workbenchStorage";
import type { WidgetSize } from "@/components/AgentWidget";
import { EvalDashboard } from "@/components/EvalDashboard";
import { HeaderBar } from "@/components/HeaderBar";
import type { ProjectConfigSavePayload } from "@/components/ProjectConfigForm";
import { useProjects } from "@/components/ProjectsProvider";
import { apiUrl } from "@/lib/basePath";
import { createEvalLogStore } from "@/lib/evalLogStore";
import { createEvalRunStore } from "@/lib/evalRunStore";
import {
  EVAL_MENTION_PREFIXES,
  buildKnownEvalMentions,
  enrichEvalMessageWithContext,
  searchEvalMentions,
  stripEvalContextBlock,
} from "@/lib/evalMentions";
import {
  deleteProjectById,
  saveProjectAndSyncSuites,
} from "@/lib/projectConfigClient";
import {
  buildProjectDocumentTitle,
  getHomePickerHref,
  getNewProjectHref,
  getProjectHref,
  readStoredProjectId,
  resolveActiveProjectId,
  resolveProjectEnv,
  writeStoredProjectId,
} from "@/lib/projectSelection";
import type {
  EnvName,
  EvalCaseSummary,
  EvalJobSseEvent,
  EvalOverview,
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

const LAUNCHER_DOT_CLASS: Record<BrowserIconStatus, string> = {
  idle: "bg-bea-emerald",
  running: "bg-solar-orange animate-pulse",
  unread: "bg-solar-red",
  failed: "bg-bea-burgundy",
};

const LAUNCHER_STATUS_LABEL: Record<BrowserIconStatus, string> = {
  idle: "Ready",
  running: "Running...",
  unread: "New",
  failed: "Error",
};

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
      consumedKeys: ["case_id", "env", "suite_id", "job_id"],
    };
  }
  if (name === "run_eval_check") {
    const caseIds = typeof args?.case_ids === "string" ? args.case_ids.trim() : "";
    const runs = typeof args?.runs === "number" ? args.runs : undefined;
    const base = caseIds ? `Cases: ${caseIds}` : "Full Eval suite";
    const prefixed = envTag ? `${envTag}: ${base}` : base;
    return {
      summary: runs && runs > 1 ? `${prefixed} (${runs}x)` : prefixed,
      consumedKeys: ["case_ids", "runs", "env", "suite_id"],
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
  if (name === "import_xlsx_suite") {
    const fn = typeof args?.xlsx_path === "string" ? args.xlsx_path.split("/").pop() : "";
    return {
      summary: fn ? `${prefix}Import ${fn}` : `${prefix}Import .xlsx suite`,
      consumedKeys: ["env", "xlsx_path"],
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
  const { projects, projectsLoading, reloadProjects } = useProjects();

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

  const [overview, setOverview] = useState<EvalOverview | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(false);
  const [overviewVersion, setOverviewVersion] = useState(0);

  const [gitInfoByEnv, setGitInfoByEnv] = useState<
    Partial<Record<EnvName, WorkspaceGitInfo>>
  >({});
  const [gitLoading, setGitLoading] = useState(false);
  const [gitDeployOpen, setGitDeployOpen] = useState(false);

  const [configModalOpen, setConfigModalOpen] = useState(false);
  const [suiteModalState, setSuiteModalState] = useState<{
    open: boolean;
    mode: "create" | "edit";
    suiteId?: string | null;
  }>({ open: false, mode: "create" });
  const [importXlsxOpen, setImportXlsxOpen] = useState(false);

  const [evalRunning, setEvalRunning] = useState(false);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const streamingJobIdRef = useRef<string | null>(null);
  const [evalLogStore] = useState(() => createEvalLogStore());
  const [evalRunStore] = useState(() => createEvalRunStore());

  useEffect(() => {
    return () => {
      evalLogStore.dispose();
      evalRunStore.dispose();
    };
  }, [evalLogStore, evalRunStore]);

  const [widgetOpen, setWidgetOpen] = useState(false);
  const [widgetMounted, setWidgetMounted] = useState(false);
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

  const applyDocumentTheme = useCallback((nextTheme: WorkbenchTheme) => {
    document.documentElement.classList.toggle("dark", nextTheme === "dark");
    document.documentElement.style.colorScheme = nextTheme;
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
        }),
        { scroll: false }
      );
    }
  }, [activeProject, activeEnv, rawEnvParam, rawSuiteParam, rawJobParam, router]);

  // Sync browser tab title with active project
  useEffect(() => {
    document.title = buildProjectDocumentTitle(activeProject?.name);
  }, [activeProject?.name]);

  const loadOverview = useCallback(
    async (projId: string, env: EnvName, suiteId?: string, jobId?: string) => {
      if (!projId) return;
      setOverviewLoading(true);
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
          if (data.active_job) {
            evalRunStore.seedFromMeta(data.active_job);
          }
          setOverviewVersion((v) => v + 1);
        }
      } finally {
        setOverviewLoading(false);
      }
    },
    [evalRunStore]
  );

  const loadAllGitDiffs = useCallback(
    async (proj: typeof activeProject) => {
      if (!proj || proj.configured_envs.length === 0) {
        setGitInfoByEnv({});
        return;
      }
      setGitLoading(true);
      try {
        const pairs = await Promise.all(
          proj.configured_envs.map(async (env) => {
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
    evalLogStore.reset();
    evalRunStore.reset();
    setOverviewSuiteId("");
  }, [activeProject?.id, activeEnv, evalLogStore, evalRunStore]); // eslint-disable-line react-hooks/exhaustive-deps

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

  const wb = useAgentWorkbench({
    workspaceId: activeProjectId,
    workspaceName: activeProject?.name,
    apiBase: WORKBENCH_API_BASE,
    initialMode: "read_only",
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
    router.replace(getProjectHref(activeProjectId, { env }), { scroll: false });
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
    const savedProj = await saveProjectAndSyncSuites(payload, activeEnv);
    await reloadProjects();
    const nextEnv = savedProj.configured_envs.includes(activeEnv)
      ? activeEnv
      : savedProj.active_env;
    router.replace(
      getProjectHref(savedProj.id, {
        env: nextEnv,
        suiteId: activeSuiteIdRef.current || undefined,
      }),
      { scroll: false }
    );
    await loadOverview(savedProj.id, nextEnv, activeSuiteIdRef.current);
    await loadAllGitDiffs(savedProj);
  };

  const handleDeleteProject = async (projectId: string) => {
    await deleteProjectById(projectId);
    clearWorkspaceSessionStorage(projectId);
    if (readStoredProjectId() === projectId) {
      writeStoredProjectId("");
    }
    await reloadProjects();
    router.replace(getHomePickerHref());
  };

  const attachToJobStream = useCallback(
    async (
      jobId: string,
      projId: string,
      env: EnvName,
      chosenSuiteId: string,
      opts?: { resetLogs?: boolean }
    ) => {
      if (!jobId || streamingJobIdRef.current === jobId) return;
      streamingJobIdRef.current = jobId;
      setActiveJobId(jobId);
      setEvalRunning(true);
      if (opts?.resetLogs) {
        evalLogStore.reset([
          `Attached to Eval job ${jobId} on ${activeProject?.name || projId} (${env.toUpperCase()})...`,
        ]);
      }
      try {
        const streamRes = await fetch(
          apiUrl(`/api/eval/jobs/${encodeURIComponent(jobId)}/stream`)
        );
        if (!streamRes.body) return;
        const reader = streamRes.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split("\n\n");
          buffer = frames.pop() || "";

          for (const frame of frames) {
            const line = frame.trim();
            if (!line.startsWith("data:")) continue;
            try {
              const ev = JSON.parse(line.slice(5).trim()) as EvalJobSseEvent;
              evalRunStore.applyEvent(ev);
              if (ev.type === "log") {
                evalLogStore.push(String(ev.line ?? ""));
              } else if (ev.type === "error") {
                const errMsg =
                  ev.detail || ev.message || ev.line || "Eval stream error";
                evalLogStore.pushImmediate(`ERROR: ${String(errMsg)}`);
              } else if (ev.type === "done") {
                evalLogStore.pushImmediate(
                  `Finished (${ev.status}, exit=${ev.exit_code}).`
                );
                wb.notify({
                  title:
                    ev.exit_code === 0 ? "Eval run passed" : "Eval run finished",
                  body: `${activeProject?.name || projId} (${env.toUpperCase()}) · ${ev.status} (exit=${ev.exit_code})`,
                  tag: `eval:${projId}:${env}`,
                });
                const viewingOtherArchive = Boolean(
                  selectedJobIdRef.current && selectedJobIdRef.current !== jobId
                );
                if (!viewingOtherArchive) {
                  if (selectedJobIdRef.current === jobId) {
                    router.replace(
                      getProjectHref(projId, {
                        env,
                        suiteId: chosenSuiteId || undefined,
                      }),
                      { scroll: false }
                    );
                  }
                  await loadOverview(projId, env, chosenSuiteId, "");
                } else {
                  await loadOverview(
                    projId,
                    env,
                    chosenSuiteId,
                    selectedJobIdRef.current
                  );
                }
                await reloadProjects();
              }
            } catch {
              // ignore malformed frame
            }
          }
        }
      } finally {
        evalLogStore.flush();
        evalRunStore.flush();
        if (streamingJobIdRef.current === jobId) {
          streamingJobIdRef.current = null;
        }
        setActiveJobId(null);
        setEvalRunning(false);
      }
    },
    [
      activeProject?.name,
      evalLogStore,
      evalRunStore,
      loadOverview,
      reloadProjects,
      router,
      wb,
    ]
  );

  // Reconnect automatically if overview reports an active running job for this suite
  useEffect(() => {
    const liveJob = overview?.active_job_id;
    if (
      liveJob &&
      activeProjectId &&
      streamingJobIdRef.current !== liveJob &&
      overview?.active_suite?.id
    ) {
      void attachToJobStream(
        liveJob,
        activeProjectId,
        activeEnv,
        overview.active_suite.id,
        { resetLogs: true }
      );
    }
  }, [
    overview?.active_job_id,
    overview?.active_suite?.id,
    activeProjectId,
    activeEnv,
    attachToJobStream,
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
        if (res.ok) {
          evalLogStore.pushImmediate(
            `Cancellation requested for ${targetId}...`
          );
        }
      } catch {
        // ignore network error; stream closes when stopped
      }
    },
    [activeJobId, evalLogStore]
  );

  const handleStartEvalRun = async (req: {
    suite_id?: string;
    case_ids?: string;
    turn?: number;
    runs?: number;
  }) => {
    if (!activeProjectId) return;
    const chosenSuiteId = req.suite_id || activeSuiteId;
    const filterList = req.case_ids
      ? req.case_ids
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : [];
    const estimatedCases =
      filterList.length > 0 ? filterList.length : overview?.questions_count || 0;

    if (selectedJobIdRef.current) {
      router.replace(
        getProjectHref(activeProjectId, {
          env: activeEnv,
          suiteId: chosenSuiteId || undefined,
        }),
        { scroll: false }
      );
    }

    setEvalRunning(true);
    evalRunStore.setStarting({
      suiteId: chosenSuiteId,
      runsRequested: req.runs ?? 1,
      caseIdsFilter: req.case_ids || "",
      totalCases: estimatedCases,
    });
    evalLogStore.reset([
      `Starting Eval runner on ${activeProject?.name || activeProjectId} (${activeEnv.toUpperCase()})...`,
    ]);
    try {
      const res = await fetch(
        apiUrl(`/api/projects/${encodeURIComponent(activeProjectId)}/eval/run`),
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            env: activeEnv,
            suite_id: chosenSuiteId || undefined,
            case_ids: req.case_ids || "",
            turn: req.turn,
            runs: req.runs ?? 1,
          }),
        }
      );
      const data = await res.json();
      if (!res.ok) {
        const errDetail = data.detail || "Failed to start Eval run";
        evalLogStore.pushImmediate(`ERROR: ${errDetail}`);
        evalRunStore.applyEvent({
          type: "done",
          status: "failed",
          exit_code: -1,
          suite_id: chosenSuiteId,
        });
        wb.notify({
          title: "Eval run failed to start",
          body: `${activeProject?.name || activeProjectId} (${activeEnv.toUpperCase()}) · ${errDetail}`,
          tag: `eval:${activeProjectId}:${activeEnv}`,
        });
        setEvalRunning(false);
        return;
      }

      evalRunStore.setStarting({
        jobId: data.job_id,
        suiteId: chosenSuiteId,
        runsRequested: req.runs ?? 1,
        caseIdsFilter: req.case_ids || "",
        totalCases: estimatedCases,
      });

      await attachToJobStream(
        data.job_id,
        activeProjectId,
        activeEnv,
        chosenSuiteId
      );
    } catch {
      evalLogStore.flush();
      evalRunStore.flush();
      setEvalRunning(false);
      setActiveJobId(null);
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

  const quickPrompts = useMemo(() => {
    const pName = activeProject?.name || "this project";
    const envUpper = activeEnv.toUpperCase();
    return [
      `Summarize the Eval pass/fail status for ${pName} (${envUpper}) and main failure patterns.`,
      `Inspect the system prompt and RAG retrieval code in the ${envUpper} repository.`,
      `Compare code changes between environments (e.g. DEV vs UAT) for ${pName}.`,
    ];
  }, [activeProject?.name, activeEnv]);

  const activeRepoPath =
    activeProject?.environments?.[activeEnv] || activeProject?.path || "";
  const activeBranch =
    activeProject?.env_git?.[activeEnv]?.branch ?? activeProject?.branch ?? null;

  const isWidgetMounted = widgetMounted || widgetOpen;

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-bea-canvas text-bea-text-primary">
      <HeaderBar
        currentRoute="project"
        projects={projects}
        activeProjectId={activeProjectId}
        activeEnv={activeEnv}
        onSelectProject={handleSelectProject}
        onSelectEnv={handleSelectEnv}
        onOpenConfig={() => setConfigModalOpen(true)}
        onOpenGitDeploy={() => {
          if (activeProject) void loadAllGitDiffs(activeProject);
          setGitDeployOpen(true);
        }}
      />

      {projectsLoading ? (
        <div className="flex flex-1 items-center justify-center p-6">
          <div className="flex items-center gap-2 text-sm text-bea-text-secondary">
            <Loader2
              className="size-4 shrink-0 animate-spin text-solar-red"
              aria-hidden="true"
            />
            <span>Loading project...</span>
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
            overview={overview}
            overviewVersion={overviewVersion}
            loading={overviewLoading}
            evalLogStore={evalLogStore}
            evalRunStore={evalRunStore}
            isEvalRunning={evalRunning}
            onSelectSuite={(sid) => {
              router.replace(
                getProjectHref(activeProject.id, {
                  env: activeEnv,
                  suiteId: sid || undefined,
                }),
                { scroll: false }
              );
            }}
            onSelectJobId={(jid) => {
              router.replace(
                getProjectHref(activeProject.id, {
                  env: activeEnv,
                  suiteId: activeSuiteId || undefined,
                  jobId: jid || undefined,
                }),
                { scroll: false }
              );
            }}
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
                emptyDescription:
                  "Project-scoped chat across all configured environment repositories. Inspect Eval results, compare envs, apply fixes, and verify regressions.",
                quickPrompts,
                toolSummarizer: askToolSummarizer,
                notifications: wb.notifications,
                onChangeTheme: applyDocumentTheme,
              }}
            />
          ) : (
            <div className="fixed right-5 bottom-5 z-40 flex flex-col items-end">
              <button
                type="button"
                onClick={() => {
                  setWidgetMounted(true);
                  setWidgetOpen(true);
                  wb.markActiveSessionRead();
                }}
                onMouseEnter={() => {
                  void import("@/components/AgentWidget");
                }}
                onFocus={() => {
                  void import("@/components/AgentWidget");
                }}
                title={`Ask${activeProject.name} (${LAUNCHER_STATUS_LABEL[launcherIconStatus]})`}
                className="widget-shadow inline-flex cursor-pointer items-center gap-2 rounded-full border border-[var(--bea-border-strong)] bg-bea-card px-4 py-2.5 text-xs font-bold text-bea-text-strong transition hover:-translate-y-0.5 hover:border-solar-red"
              >
                <span
                  className={`size-2.5 shrink-0 rounded-full ${LAUNCHER_DOT_CLASS[launcherIconStatus]}`}
                />
                <span className="leading-none">Ask{activeProject.name}</span>
              </button>
            </div>
          )}

          {configModalOpen && (
            <ProjectConfigModal
              open={configModalOpen}
              mode="edit"
              project={activeProject}
              activeEnv={activeEnv}
              activeSuiteId={activeSuiteId}
              availableModels={wb.availableModels}
              onClose={() => setConfigModalOpen(false)}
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
