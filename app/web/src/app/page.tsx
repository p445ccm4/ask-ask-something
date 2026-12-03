"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { AuthLoginModal } from "@ag-workbench/components/AuthLoginModal";
import { useAgentWorkbench } from "@ag-workbench/hooks/useAgentWorkbench";
import type { ToolSummarizer, WorkbenchTheme } from "@ag-workbench/types";
import {
  deriveBrowserIconStatus,
  type BrowserIconStatus,
} from "@ag-workbench/utils/browserStatusIcon";
import type { WidgetSize } from "@/components/AgentWidget";
import { EvalDashboard } from "@/components/EvalDashboard";
import { HeaderBar } from "@/components/HeaderBar";
import type { ProjectConfigSavePayload } from "@/components/ProjectConfigModal";
import { apiUrl } from "@/lib/basePath";
import { createEvalLogStore } from "@/lib/evalLogStore";
import type {
  EnvName,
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

export default function WorkbenchPage() {
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string>("");
  const activeProjectIdRef = useRef<string>("");
  activeProjectIdRef.current = activeProjectId;

  const activeProject = useMemo(
    () => projects.find((p) => p.id === activeProjectId) || null,
    [projects, activeProjectId]
  );

  const [activeEnv, setActiveEnv] = useState<EnvName>("dev");
  const activeEnvRef = useRef<EnvName>("dev");
  activeEnvRef.current = activeEnv;

  const [activeSuiteId, setActiveSuiteId] = useState<string>("");
  const activeSuiteIdRef = useRef<string>("");
  activeSuiteIdRef.current = activeSuiteId;

  const [selectedJobId, setSelectedJobId] = useState<string>("");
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

  const [projectModalState, setProjectModalState] = useState<{
    open: boolean;
    mode: "create" | "edit";
  }>({ open: false, mode: "create" });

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

  useEffect(() => {
    return () => {
      evalLogStore.dispose();
    };
  }, [evalLogStore]);

  const [widgetOpen, setWidgetOpen] = useState(false);
  const [widgetMounted, setWidgetMounted] = useState(false);
  const [widgetSize, setWidgetSize] = useState<WidgetSize>("compact");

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

  // Sync browser tab title with Project + Environment
  useEffect(() => {
    if (activeProject) {
      document.title = `AskAsk* — ${activeProject.name} (${activeEnv.toUpperCase()})`;
    } else {
      document.title = "AskAsk* Workbench — Multi-Env Eval & Maintainer";
    }
  }, [activeProject, activeEnv]);

  const loadProjects = useCallback(
    async (preferredId?: string, preferredEnv?: EnvName) => {
      const res = await fetch(apiUrl("/api/projects"));
      if (!res.ok) return;
      const data = await res.json();
      const list: ProjectSummary[] = data.projects || [];
      setProjects(list);
      if (list.length === 0) {
        setActiveProjectId("");
        return;
      }
      const nextProj =
        (preferredId && list.find((p) => p.id === preferredId)) ||
        list.find((p) => p.id === activeProjectIdRef.current) ||
        list[0];
      setActiveProjectId(nextProj.id);
      const chosenEnv: EnvName =
        preferredEnv && nextProj.configured_envs.includes(preferredEnv)
          ? preferredEnv
          : nextProj.configured_envs.includes(nextProj.active_env)
          ? nextProj.active_env
          : nextProj.configured_envs[0] || "dev";
      setActiveEnv(chosenEnv);
    },
    []
  );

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
          setActiveSuiteId(data.active_suite?.id || "");
          setOverviewVersion((v) => v + 1);
        }
      } finally {
        setOverviewLoading(false);
      }
    },
    []
  );

  const loadAllGitDiffs = useCallback(async (proj: ProjectSummary | null) => {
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
  }, []);

  useEffect(() => {
    void loadProjects();
  }, [loadProjects]);

  useEffect(() => {
    if (!activeProject) return;
    evalLogStore.reset();
    setActiveSuiteId("");
    setSelectedJobId("");
    void loadOverview(activeProject.id, activeEnv);
    void loadAllGitDiffs(activeProject);
  }, [activeProject?.id, activeEnv]); // eslint-disable-line react-hooks/exhaustive-deps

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
        const targetId = currProjId || evProjId;
        if (targetId) void loadProjects(targetId, activeEnvRef.current);
      }
    },
    onTurnDone: () => {
      const projId = activeProjectIdRef.current;
      if (!projId) return;
      void loadProjects(projId, activeEnvRef.current);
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
    const proj = projects.find((p) => p.id === nextProjId);
    setActiveProjectId(nextProjId);
    if (proj) {
      const nextEnv = proj.configured_envs.includes(proj.active_env)
        ? proj.active_env
        : proj.configured_envs[0] || "dev";
      setActiveEnv(nextEnv);
    }
  };

  const handleSelectEnv = async (env: EnvName) => {
    setActiveEnv(env);
    if (!activeProjectId) return;
    // Persist active_env on project so agent tools default to this env too
    fetch(apiUrl(`/api/projects/${encodeURIComponent(activeProjectId)}`), {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ active_env: env }),
    })
      .then(() => loadProjects(activeProjectId, env))
      .catch(() => {});
  };

  const handleSaveProjectConfig = async (payload: ProjectConfigSavePayload) => {
    const isEdit = payload.mode === "edit" && Boolean(payload.projectId);
    const url = isEdit
      ? apiUrl(`/api/projects/${encodeURIComponent(payload.projectId!)}`)
      : apiUrl("/api/projects");
    const res = await fetch(url, {
      method: isEdit ? "PATCH" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: payload.name,
        environments: payload.environments,
        active_env: payload.active_env,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || "Failed to save project");
    const savedProj = data.project as ProjectSummary;

    // Sync eval suite configs & endpoints across configured environments
    const { sharedSuite, envSuiteConfigs } = payload;
    for (const env of savedProj.configured_envs) {
      const envCfg = envSuiteConfigs[env];
      if (!envCfg) continue;

      const shouldApplyShared =
        sharedSuite.applyToAllEnvs || env === activeEnv || env === payload.active_env;
      const existingExtra = envCfg.extraConfig || {};

      if (envCfg.suiteId) {
        const nextConfig: Record<string, unknown> = shouldApplyShared
          ? {
              ...existingExtra,
              endpoint: envCfg.endpoint,
              auth: {
                ...((existingExtra.auth as Record<string, unknown>) || {}),
                mode: sharedSuite.authMode,
              },
              response: {
                ...((existingExtra.response as Record<string, unknown>) || {}),
                mode: sharedSuite.responseMode,
              },
              judge: {
                ...((existingExtra.judge as Record<string, unknown>) || {}),
                model: sharedSuite.judgeModel,
                location: sharedSuite.judgeLocation,
                ...(sharedSuite.judgeProjectId
                  ? { project_id: sharedSuite.judgeProjectId }
                  : {}),
              },
            }
          : {
              ...existingExtra,
              endpoint: envCfg.endpoint,
            };

        const patchBody: Record<string, unknown> = {
          config: nextConfig,
        };
        if (env === activeEnv || env === payload.active_env) {
          patchBody.name = sharedSuite.name;
        }
        if (shouldApplyShared) {
          patchBody.rubric_md = sharedSuite.rubricMd;
        }

        const sRes = await fetch(
          apiUrl(
            `/api/projects/${encodeURIComponent(
              savedProj.id
            )}/eval/suites/${encodeURIComponent(envCfg.suiteId)}`
          ),
          {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(patchBody),
          }
        );
        if (!sRes.ok) {
          const sErr = await sRes.json().catch(() => ({}));
          throw new Error(
            sErr.detail || `Failed to save ${env.toUpperCase()} suite config`
          );
        }
      } else if (
        envCfg.endpoint ||
        ((env === payload.active_env || env === activeEnv) &&
          (sharedSuite.rubricMd.trim() || sharedSuite.name.trim()))
      ) {
        const createConfig: Record<string, unknown> = {
          endpoint: envCfg.endpoint,
          auth: { mode: sharedSuite.authMode },
          response: { mode: sharedSuite.responseMode },
          judge: {
            model: sharedSuite.judgeModel,
            location: sharedSuite.judgeLocation,
            ...(sharedSuite.judgeProjectId
              ? { project_id: sharedSuite.judgeProjectId }
              : {}),
          },
        };
        const sRes = await fetch(
          apiUrl(
            `/api/projects/${encodeURIComponent(savedProj.id)}/eval/suites`
          ),
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              env,
              name: envCfg.suiteName || sharedSuite.name || "Default Eval Suite",
              config: createConfig,
              rubric_md: shouldApplyShared ? sharedSuite.rubricMd : "",
              is_default: true,
            }),
          }
        );
        if (!sRes.ok) {
          const sErr = await sRes.json().catch(() => ({}));
          throw new Error(
            sErr.detail || `Failed to create ${env.toUpperCase()} suite config`
          );
        }
      }
    }

    const nextEnv = savedProj.active_env;
    await loadProjects(savedProj.id, nextEnv);
    await loadOverview(savedProj.id, nextEnv, activeSuiteIdRef.current);
    await loadAllGitDiffs(savedProj);
  };

  const handleDeleteProject = async (projectId: string) => {
    const res = await fetch(
      apiUrl(`/api/projects/${encodeURIComponent(projectId)}`),
      { method: "DELETE" }
    );
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || "Failed to delete project");
    await loadProjects();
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
              const ev = JSON.parse(line.slice(5).trim());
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
                setSelectedJobId("");
                await loadOverview(projId, env, chosenSuiteId, "");
                await loadProjects(projId, env);
              }
            } catch {
              // ignore malformed frame
            }
          }
        }
      } finally {
        evalLogStore.flush();
        if (streamingJobIdRef.current === jobId) {
          streamingJobIdRef.current = null;
        }
        setActiveJobId(null);
        setEvalRunning(false);
      }
    },
    [activeProject?.name, evalLogStore, loadOverview, loadProjects, wb]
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
    setEvalRunning(true);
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
        wb.notify({
          title: "Eval run failed to start",
          body: `${activeProject?.name || activeProjectId} (${activeEnv.toUpperCase()}) · ${errDetail}`,
          tag: `eval:${activeProjectId}:${activeEnv}`,
        });
        setEvalRunning(false);
        return;
      }

      await attachToJobStream(
        data.job_id,
        activeProjectId,
        activeEnv,
        chosenSuiteId
      );
    } catch {
      evalLogStore.flush();
      setEvalRunning(false);
      setActiveJobId(null);
    }
  };

  const handleDiagnoseCase = (prompt: string, shouldFix: boolean) => {
    let nextMode = wb.mode;
    if (shouldFix && wb.mode === "read_only") {
      nextMode = "ask_before_fix";
      wb.setMode("ask_before_fix");
    } else if (!shouldFix && wb.mode !== "read_only") {
      nextMode = "read_only";
      wb.setMode("read_only");
    }
    if (!widgetMounted) {
      setWidgetMounted(true);
    }
    if (!widgetOpen) {
      setWidgetOpen(true);
    }
    wb.markActiveSessionRead();
    void wb.sendMessage(prompt, nextMode);
  };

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
        projects={projects}
        activeProjectId={activeProjectId}
        activeEnv={activeEnv}
        onSelectProject={handleSelectProject}
        onSelectEnv={(env) => void handleSelectEnv(env)}
        onOpenNewProject={() =>
          setProjectModalState({ open: true, mode: "create" })
        }
        onOpenConfig={() =>
          setProjectModalState({ open: true, mode: "edit" })
        }
        onOpenGitDeploy={() => {
          if (activeProject) void loadAllGitDiffs(activeProject);
          setGitDeployOpen(true);
        }}
      />

      {/* Full-width Main Eval Workspace */}
      <EvalDashboard
        projectId={activeProjectId}
        projectName={activeProject?.name || "Project"}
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
        isEvalRunning={evalRunning}
        onSelectSuite={(sid) => {
          setActiveSuiteId(sid);
          setSelectedJobId("");
          if (activeProjectId) void loadOverview(activeProjectId, activeEnv, sid, "");
        }}
        onSelectJobId={(jid) => {
          setSelectedJobId(jid);
          if (activeProjectId) {
            void loadOverview(activeProjectId, activeEnv, activeSuiteId, jid);
          }
        }}
        onRefresh={() => {
          if (activeProjectId) {
            void loadOverview(
              activeProjectId,
              activeEnv,
              activeSuiteId,
              selectedJobId
            );
            void loadProjects(activeProjectId, activeEnv);
          }
        }}
        onStartRun={handleStartEvalRun}
        onCancelRun={(jid) => void handleCancelEvalRun(jid)}
        onDiagnoseCase={handleDiagnoseCase}
        onOpenCreateSuite={() =>
          setSuiteModalState({ open: true, mode: "create" })
        }
        onOpenImportXlsx={() => setImportXlsxOpen(true)}
      />

      {/* Bottom-Right Floating Ask[Project] Widget (deferred until first open) */}
      {isWidgetMounted ? (
        <AgentWidget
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
            conversations: wb.conversations,
            totalConversations: wb.totalConversations,
            hasMoreConversations: wb.hasMoreConversations,
            activeConversationId: wb.activeConvId,
            sessionStates: wb.sessionStates,
            messages: wb.messages,
            streaming: wb.streaming,
            onSelectConversation: wb.selectConversation,
            onNewConversation: () => {
              if (activeProjectId) void wb.createConversation(activeProjectId);
            },
            onCloseConversation: wb.closeConversation,
            onDeleteConversation: wb.deleteConversation,
            onSearchConversations: wb.searchConversations,
            onRenameConversation: wb.renameConversation,
            onSendMessage: (txt, files) => wb.sendMessage(txt, undefined, files),
            onStopStreaming: () => wb.stopStreaming(),
            onDecideApproval: wb.decideApproval,
            emptyTitle: `Maintainer ready for ${activeProject?.name || "Project"}`,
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
            title={`Ask${activeProject?.name || "Project"} (${LAUNCHER_STATUS_LABEL[launcherIconStatus]})`}
            className="widget-shadow inline-flex cursor-pointer items-center gap-2 rounded-full border border-[var(--bea-border-strong)] bg-bea-card px-4 py-2.5 text-xs font-bold text-bea-text-strong transition hover:-translate-y-0.5 hover:border-solar-red"
          >
            <span
              className={`size-2.5 shrink-0 rounded-full ${LAUNCHER_DOT_CLASS[launcherIconStatus]}`}
            />
            <span className="leading-none">
              Ask{activeProject?.name || "Project"}
            </span>
          </button>
        </div>
      )}

      {projectModalState.open && (
        <ProjectConfigModal
          open={projectModalState.open}
          mode={projectModalState.mode}
          project={activeProject}
          activeEnv={activeEnv}
          activeSuiteId={activeSuiteId}
          availableModels={wb.availableModels}
          onClose={() =>
            setProjectModalState((prev) => ({ ...prev, open: false }))
          }
          onSwitchMode={(nextMode) =>
            setProjectModalState({ open: true, mode: nextMode })
          }
          onSaveConfig={handleSaveProjectConfig}
          onDeleteProject={handleDeleteProject}
        />
      )}

      {suiteModalState.open && (
        <SuiteModal
          open={suiteModalState.open}
          mode={suiteModalState.mode}
          projectId={activeProjectId}
          env={activeEnv}
          suiteId={suiteModalState.suiteId}
          availableModels={wb.availableModels}
          onClose={() =>
            setSuiteModalState((prev) => ({ ...prev, open: false }))
          }
          onSaved={(sid) => {
            setActiveSuiteId(sid);
            if (activeProjectId) {
              void loadOverview(activeProjectId, activeEnv, sid);
              void loadProjects(activeProjectId, activeEnv);
            }
          }}
          onDeleted={() => {
            setActiveSuiteId("");
            if (activeProjectId) {
              void loadOverview(activeProjectId, activeEnv);
              void loadProjects(activeProjectId, activeEnv);
            }
          }}
        />
      )}

      {importXlsxOpen && (
        <ImportXlsxModal
          open={importXlsxOpen}
          projectId={activeProjectId}
          env={activeEnv}
          activeSuiteId={activeSuiteId}
          onClose={() => setImportXlsxOpen(false)}
          onImported={(sid) => {
            setActiveSuiteId(sid);
            if (activeProjectId) {
              void loadOverview(activeProjectId, activeEnv, sid);
              void loadProjects(activeProjectId, activeEnv);
            }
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
            void loadProjects(activeProjectId, activeEnv);
            void loadAllGitDiffs(activeProject);
          }}
        />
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
