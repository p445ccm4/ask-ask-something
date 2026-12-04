"use client";

import React, {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AlertTriangle,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  Database,
  Download,
  FileCode2,
  FileJson,
  FileSpreadsheet,
  FileText,
  FlaskConical,
  FoldVertical,
  GitCommitHorizontal,
  GitCompare,
  History,
  Info,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Paperclip,
  Pencil,
  Pin,
  PinOff,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  UnfoldVertical,
  User,
  Wrench,
  X,
} from "lucide-react";
import { CaseEditorModal } from "@/components/CaseEditorModal";
import { CaseEvalHistoryModal } from "@/components/CaseEvalHistoryModal";
import {
  EvalArtifactPreview,
  resolveArtifactWebUrl,
} from "@/components/EvalArtifactPreview";
import {
  CurrentSessionStreamButton,
  EvalLogViewer,
} from "@/components/EvalLogViewer";
import { TranscriptTurnScroller } from "@/components/TranscriptTurnScroller";
import { apiUrl } from "@/lib/basePath";
import {
  buildCaseExportJson,
  buildCaseTranscriptMarkdown,
  sanitizeFilenamePart,
  triggerTextFileDownload,
} from "@/lib/caseExport";
import { detectEndpointTarget } from "@/lib/endpointTarget";
import type { EvalLogStore } from "@/lib/evalLogStore";
import { prepareEvalMarkdown } from "@/lib/evalMarkdown";
import {
  formatRelativeTime,
  formatRunDateTime,
  formatRunTimeLabel,
} from "@/lib/evalFormat";
import type {
  EnvName,
  EvalAttachment,
  EvalCaseDetail,
  EvalCaseSummary,
  EvalOverview,
  EvalRunCompareResult,
  EvalRunRecord,
} from "@/lib/types";

const MarkdownContent = React.lazy(() =>
  import("@ag-workbench/components/MarkdownContent").then((m) => ({
    default: m.MarkdownContent,
  }))
);

interface EvalDashboardProps {
  projectId: string;
  projectName: string;
  activeEnv: EnvName;
  activeRepoPath?: string;
  activeBranch?: string | null;
  activeSuiteId: string;
  selectedJobId?: string;
  activeJobId?: string | null;
  overview: EvalOverview | null;
  overviewVersion: number;
  loading: boolean;
  evalLogStore: EvalLogStore;
  isEvalRunning: boolean;
  onSelectSuite: (suiteId: string) => void;
  onSelectJobId?: (jobId: string) => void;
  onRefresh: () => void;
  onStartRun: (req: {
    suite_id?: string;
    case_ids?: string;
    turn?: number;
    runs?: number;
  }) => void;
  onCancelRun?: (jobId?: string) => void;
  onDiagnoseCase: (prompt: string, shouldFix: boolean) => void;
  onOpenCreateSuite: () => void;
  onOpenImportXlsx: () => void;
}

type StatusValue = "FAIL" | "PARTIAL" | "PASS" | "PENDING";
const ALL_STATUSES: StatusValue[] = ["FAIL", "PARTIAL", "PASS", "PENDING"];
const RUN_PRESETS = [1, 3, 5, 10] as const;
type TurnFilter = "ALL" | "MULTI" | "SINGLE";
type SortBy = "ORDER" | "STATUS" | "ID";

function clampRunCount(val: number): number {
  if (!Number.isFinite(val)) return 1;
  return Math.max(1, Math.min(1000, Math.round(val)));
}

function getScoreToneClass(scorePct: number | null | undefined, evaluated: number): string {
  if (evaluated <= 0 || scorePct === null || scorePct === undefined) {
    return "text-bea-text-secondary";
  }
  if (scorePct >= 80) return "text-bea-teal";
  if (scorePct >= 50) return "text-solar-orange";
  return "text-solar-red";
}

function getCaseScoreToneClass(score: number | null | undefined, status?: string): string {
  const s = (status || "").toUpperCase();
  if (s === "PASS") return "text-bea-teal";
  if (s === "PARTIAL") return "text-solar-orange";
  if (s === "FAIL") return "text-solar-red";
  if (typeof score === "number") {
    if (score >= 0.99) return "text-bea-teal";
    if (score > 0) return "text-solar-orange";
    return "text-solar-red";
  }
  return "text-bea-text-secondary";
}

function getStatusDotClass(status?: string): string {
  const s = (status || "PENDING").toUpperCase();
  if (s === "PASS") return "bg-bea-emerald";
  if (s === "PARTIAL") return "bg-solar-orange";
  if (s === "FAIL") return "bg-solar-red";
  return "bg-bea-border-strong";
}

function getBubbleToneClass(status?: string): string {
  const s = (status || "PENDING").toUpperCase();
  if (s === "PASS") {
    return "border-bea-emerald/45 border-l-4 border-l-bea-emerald bg-bea-emerald/[0.04]";
  }
  if (s === "PARTIAL") {
    return "border-solar-orange/50 border-l-4 border-l-solar-orange bg-solar-orange/[0.05]";
  }
  if (s === "FAIL") {
    return "border-solar-red/45 border-l-4 border-l-solar-red bg-solar-red/[0.04]";
  }
  return "border-bea-border bg-bea-card";
}

function isImageEvalAttachment(att: EvalAttachment): boolean {
  const mt = (att.mime_type || "").toLowerCase();
  const nm = (att.name || "").toLowerCase();
  return (
    mt.startsWith("image/") ||
    /\.(png|jpg|jpeg|webp|gif|bmp|svg)$/i.test(nm)
  );
}

export function EvalDashboard({
  projectId,
  projectName,
  activeEnv,
  activeRepoPath,
  activeBranch,
  activeSuiteId,
  selectedJobId = "",
  activeJobId = null,
  overview,
  overviewVersion,
  loading,
  evalLogStore,
  isEvalRunning,
  onSelectSuite,
  onSelectJobId,
  onRefresh,
  onStartRun,
  onCancelRun,
  onDiagnoseCase,
  onOpenCreateSuite,
  onOpenImportXlsx,
}: EvalDashboardProps) {
  const handleSelectLiveStream = useCallback(() => {
    setSelectedHistoricalRun(null);
  }, []);
  // Dropdown & popover open states
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [runMenuOpen, setRunMenuOpen] = useState(false);
  const [sidebarFilterOpen, setSidebarFilterOpen] = useState(false);
  const [detailRunMenuOpen, setDetailRunMenuOpen] = useState(false);
  const [detailExportMenuOpen, setDetailExportMenuOpen] = useState(false);
  const [detailAgyMenuOpen, setDetailAgyMenuOpen] = useState(false);

  // Arbitrary N-run controls (never hardcoded to 5x)
  const [suiteRunCount, setSuiteRunCount] = useState<number>(1);
  const [caseRunCount, setCaseRunCount] = useState<number>(1);

  const exportMenuRef = useRef<HTMLDivElement | null>(null);
  const runMenuRef = useRef<HTMLDivElement | null>(null);
  const sidebarFilterRef = useRef<HTMLDivElement | null>(null);
  const detailRunMenuRef = useRef<HTMLDivElement | null>(null);
  const detailExportMenuRef = useRef<HTMLDivElement | null>(null);
  const detailAgyMenuRef = useRef<HTMLDivElement | null>(null);

  // Transcript scroll & turn jump highlight refs
  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const turnRefs = useRef<Record<number, HTMLDivElement | null>>({});
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [highlightedTurn, setHighlightedTurn] = useState<number | null>(null);
  const [highlightedMsgKey, setHighlightedMsgKey] = useState<string | null>(null);

  // Sidebar & filter state
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [statusFilters, setStatusFilters] = useState<StatusValue[]>([]);
  const [turnFilter, setTurnFilter] = useState<TurnFilter>("ALL");
  const [sortBy, setSortBy] = useState<SortBy>("ORDER");
  const [caseSearch, setCaseSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");

  // Per-turn expectations hidden by default; click any Assistant response bubble to open
  const [expandedTurns, setExpandedTurns] = useState<Record<number, boolean>>(
    {}
  );

  // Cases list & pagination
  const [cases, setCases] = useState<EvalCaseSummary[]>([]);
  const [casesTotal, setCasesTotal] = useState(0);
  const [casesHasMore, setCasesHasMore] = useState(false);
  const [casesLoading, setCasesLoading] = useState(false);

  // Selected case detail & active iteration index (for multi-run inspection)
  const [selectedCaseId, setSelectedCaseId] = useState<string>("");
  const [caseDetail, setCaseDetail] = useState<EvalCaseDetail | null>(null);
  const [selectedIterRun, setSelectedIterRun] = useState<number | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const pendingJumpCaseIdRef = useRef<string | null>(null);

  // Case Eval History modal
  const [caseHistoryModalOpen, setCaseHistoryModalOpen] = useState(false);

  // Case Editor modal (create/edit multimodal cases & assertions)
  const [caseEditorOpen, setCaseEditorOpen] = useState(false);
  const [caseEditorMode, setCaseEditorMode] = useState<"create" | "edit">("create");
  const [caseDetailVersion, setCaseDetailVersion] = useState(0);

  // Logs, History & Compare modal
  const [logsModalOpen, setLogsModalOpen] = useState(false);
  const [historyTab, setHistoryTab] = useState<"logs" | "compare">("logs");
  const [selectedHistoricalRun, setSelectedHistoricalRun] = useState<{
    run: EvalRunRecord;
    lines: string[];
  } | null>(null);
  const [loadingRunLogs, setLoadingRunLogs] = useState(false);
  const [mutatingRunId, setMutatingRunId] = useState<string | null>(null);
  const [confirmDeleteJobId, setConfirmDeleteJobId] = useState<string | null>(
    null
  );
  const [compareBaseJobId, setCompareBaseJobId] = useState<string>("");
  const [compareTargetJobId, setCompareTargetJobId] = useState<string>("");
  const [compareResult, setCompareResult] =
    useState<EvalRunCompareResult | null>(null);
  const [compareLoading, setCompareLoading] = useState(false);
  const [compareError, setCompareError] = useState<string | null>(null);
  const lastComparedKeyRef = useRef<string>("");

  // Legacy import status
  const [importingLegacy, setImportingLegacy] = useState(false);
  const [legacyMessage, setLegacyMessage] = useState<string | null>(null);

  const summary = overview?.summary;
  const activeSuite = overview?.active_suite || null;
  const resolvedSuiteId = activeSuite?.id || activeSuiteId || "";

  const toggleStatusFilter = useCallback((st: StatusValue) => {
    setStatusFilters((prev) => {
      const next = prev.includes(st)
        ? prev.filter((item) => item !== st)
        : [...prev, st];
      if (next.length >= ALL_STATUSES.length) {
        return [];
      }
      return next;
    });
  }, []);

  const closeAllMenus = useCallback(() => {
    setExportMenuOpen(false);
    setRunMenuOpen(false);
    setSidebarFilterOpen(false);
    setDetailRunMenuOpen(false);
    setDetailExportMenuOpen(false);
    setDetailAgyMenuOpen(false);
  }, []);

  // Outside-click & Escape dismissal for all dropdowns/popovers
  useEffect(() => {
    const anyOpen =
      exportMenuOpen ||
      runMenuOpen ||
      sidebarFilterOpen ||
      detailRunMenuOpen ||
      detailExportMenuOpen ||
      detailAgyMenuOpen;
    if (!anyOpen) return;

    const refs = [
      exportMenuRef,
      runMenuRef,
      sidebarFilterRef,
      detailRunMenuRef,
      detailExportMenuRef,
      detailAgyMenuRef,
    ];

    const onDocMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (refs.some((r) => r.current && r.current.contains(target))) return;
      closeAllMenus();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeAllMenus();
    };
    document.addEventListener("mousedown", onDocMouseDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onDocMouseDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [
    exportMenuOpen,
    runMenuOpen,
    sidebarFilterOpen,
    detailRunMenuOpen,
    detailExportMenuOpen,
    detailAgyMenuOpen,
    closeAllMenus,
  ]);

  useEffect(() => {
    if (!logsModalOpen || historyTab !== "logs") {
      setConfirmDeleteJobId(null);
    }
  }, [logsModalOpen, historyTab]);

  useEffect(() => {
    if (!logsModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setLogsModalOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [logsModalOpen]);

  // Clear cases when overview clears
  useEffect(() => {
    if (!overview) {
      setCases([]);
      setCasesTotal(0);
      setCasesHasMore(false);
    }
  }, [overview]);

  // Reset selection when project/env/suite changes
  useEffect(() => {
    setSelectedCaseId("");
    setCaseDetail(null);
    setLegacyMessage(null);
  }, [projectId, activeEnv, resolvedSuiteId]);

  // Reset per-turn expectations & scroll position when selected case changes
  useEffect(() => {
    setExpandedTurns({});
    setHighlightedTurn(null);
    setHighlightedMsgKey(null);
    turnRefs.current = {};
    if (chatScrollRef.current) {
      chatScrollRef.current.scrollTop = 0;
    }
  }, [selectedCaseId]);

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current) {
        clearTimeout(highlightTimerRef.current);
      }
    };
  }, []);

  const scrollToTurn = useCallback((turnNum: number, msgKey?: string) => {
    const container = chatScrollRef.current;
    const msgTarget = msgKey
      ? container?.querySelector<HTMLElement>(`[data-transcript-msg="${msgKey}"]`)
      : null;
    const target = msgTarget ?? turnRefs.current[turnNum];
    if (!container || !target) return;
    const containerRect = container.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    const offset = targetRect.top - containerRect.top + container.scrollTop - 16;
    const reducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    container.scrollTo({
      top: Math.max(0, offset),
      behavior: reducedMotion ? "auto" : "smooth",
    });

    if (highlightTimerRef.current) {
      clearTimeout(highlightTimerRef.current);
    }
    setHighlightedTurn(null);
    setHighlightedMsgKey(null);
    requestAnimationFrame(() => {
      if (msgKey) {
        setHighlightedMsgKey(msgKey);
        highlightTimerRef.current = setTimeout(() => {
          setHighlightedMsgKey((cur) => (cur === msgKey ? null : cur));
        }, 950);
      } else {
        setHighlightedTurn(turnNum);
        highlightTimerRef.current = setTimeout(() => {
          setHighlightedTurn((cur) => (cur === turnNum ? null : cur));
        }, 950);
      }
    });
  }, []);

  // Debounce case search
  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(caseSearch.trim()), 220);
    return () => clearTimeout(t);
  }, [caseSearch]);

  // Query cases from SQLite
  const fetchCasesPage = useCallback(
    async (offset: number, append: boolean) => {
      if (!projectId || !resolvedSuiteId) {
        setCases([]);
        setCasesTotal(0);
        setCasesHasMore(false);
        return;
      }
      setCasesLoading(true);
      try {
        const statusParam =
          statusFilters.length > 0 ? statusFilters.join(",") : "ALL";
        const params = new URLSearchParams({
          env: activeEnv,
          status: statusParam,
          turn_filter: turnFilter,
          sort_by: sortBy,
          limit: "200",
          offset: String(offset),
        });
        if (debouncedSearch) params.set("search", debouncedSearch);
        if (selectedJobId) params.set("job_id", selectedJobId);
        const res = await fetch(
          apiUrl(
            `/api/projects/${encodeURIComponent(
              projectId
            )}/eval/suites/${encodeURIComponent(
              resolvedSuiteId
            )}/cases?${params.toString()}`
          )
        );
        if (!res.ok) return;
        const data = await res.json();
        const incoming: EvalCaseSummary[] = data.cases || [];
        setCases((prev) => (append ? [...prev, ...incoming] : incoming));
        setCasesTotal(data.total ?? incoming.length);
        setCasesHasMore(Boolean(data.has_more));
        if (!append) {
          const pendingCase = pendingJumpCaseIdRef.current;
          if (pendingCase) {
            pendingJumpCaseIdRef.current = null;
            setSelectedCaseId(pendingCase);
          } else {
            setSelectedCaseId((curr) => {
              if (curr && incoming.some((c) => c.id === curr)) return curr;
              return incoming[0]?.id || "";
            });
          }
        }
      } finally {
        setCasesLoading(false);
      }
    },
    [
      projectId,
      resolvedSuiteId,
      activeEnv,
      selectedJobId,
      statusFilters,
      turnFilter,
      sortBy,
      debouncedSearch,
    ]
  );

  useEffect(() => {
    void fetchCasesPage(0, false);
  }, [fetchCasesPage, overviewVersion, caseDetailVersion]);

  // Fetch full case detail
  useEffect(() => {
    if (!projectId || !resolvedSuiteId || !selectedCaseId) {
      setCaseDetail(null);
      setSelectedIterRun(null);
      setDetailError(null);
      return;
    }
    let active = true;
    setDetailLoading(true);
    setDetailError(null);
    const params = new URLSearchParams({ env: activeEnv });
    if (selectedJobId) params.set("job_id", selectedJobId);
    fetch(
      apiUrl(
        `/api/projects/${encodeURIComponent(
          projectId
        )}/eval/suites/${encodeURIComponent(
          resolvedSuiteId
        )}/cases/${encodeURIComponent(selectedCaseId)}?${params.toString()}`
      )
    )
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || "Failed to load case detail");
        return data.case as EvalCaseDetail;
      })
      .then((detail) => {
        if (!active) return;
        setCaseDetail(detail);
        const iters = detail.iterations || [];
        if (iters.length > 0) {
          const firstFail = iters.find(
            (it) =>
              it.eval_review?.status === "FAIL" ||
              it.eval_review?.status === "PARTIAL"
          );
          setSelectedIterRun(firstFail ? firstFail.run_index : iters[0].run_index);
        } else {
          setSelectedIterRun(null);
        }
      })
      .catch((err) => {
        if (active) setDetailError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (active) setDetailLoading(false);
      });
    return () => {
      active = false;
    };
  }, [
    projectId,
    resolvedSuiteId,
    selectedCaseId,
    activeEnv,
    selectedJobId,
    overviewVersion,
    caseDetailVersion,
  ]);

  const buildPromptForCase = (detail: EvalCaseDetail, shouldFix: boolean) => {
    const status = detail.eval_review?.status || "PENDING";
    const comment = detail.eval_review?.comment || "";
    const firstQ = detail.turns[0]?.question || "";
    const jobClause = selectedJobId ? `, job_id="${selectedJobId}"` : "";
    if (shouldFix) {
      return (
        `Fix failing Eval case ${detail.id} in project '${projectName}' (${activeEnv.toUpperCase()} environment, suite '${
          activeSuite?.name || resolvedSuiteId
        }'). ` +
        `Current status: ${status}. Judge note: "${comment}". Question: "${firstQ}". ` +
        `Use \`get_eval_case_detail(case_id="${detail.id}", env="${activeEnv}", suite_id="${resolvedSuiteId}"${jobClause})\` ` +
        `to inspect retrieved sources, expected answer/behavior, and actual answer; inspect the relevant code in the ${activeEnv.toUpperCase()} repo; apply a targeted fix; ` +
        `then run \`run_eval_check(case_ids="${detail.id}", env="${activeEnv}", suite_id="${resolvedSuiteId}")\` to verify. Do NOT write to scripts/uat/.`
      );
    }
    return (
      `Diagnose Eval case ${detail.id} in project '${projectName}' (${activeEnv.toUpperCase()} environment, suite '${
        activeSuite?.name || resolvedSuiteId
      }') in read-only mode. ` +
      `Current status: ${status}. Judge note: "${comment}". ` +
      `Call \`get_eval_case_detail(case_id="${detail.id}", env="${activeEnv}", suite_id="${resolvedSuiteId}"${jobClause})\` ` +
      `and inspect the ${activeEnv.toUpperCase()} codebase to identify root causes and propose concrete edits without modifying files.`
    );
  };

  const handleLoadHistoricalRun = async (run: EvalRunRecord) => {
    setLoadingRunLogs(true);
    try {
      const res = await fetch(
        apiUrl(`/api/eval/jobs/${encodeURIComponent(run.job_id)}`)
      );
      const data = await res.json();
      if (res.ok) {
        setSelectedHistoricalRun({ run, lines: data.lines || [] });
      }
    } finally {
      setLoadingRunLogs(false);
    }
  };

  const handleTogglePinRun = async (run: EvalRunRecord) => {
    if (!projectId || !resolvedSuiteId) return;
    setMutatingRunId(run.job_id);
    try {
      const res = await fetch(
        apiUrl(
          `/api/projects/${encodeURIComponent(
            projectId
          )}/eval/suites/${encodeURIComponent(
            resolvedSuiteId
          )}/runs/${encodeURIComponent(run.job_id)}`
        ),
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ pinned: !run.pinned }),
        }
      );
      if (res.ok) {
        onRefresh();
      }
    } finally {
      setMutatingRunId(null);
    }
  };

  const handleDeleteRun = async (run: EvalRunRecord) => {
    if (!projectId || !resolvedSuiteId || run.status === "running") return;
    setMutatingRunId(run.job_id);
    try {
      const res = await fetch(
        apiUrl(
          `/api/projects/${encodeURIComponent(
            projectId
          )}/eval/suites/${encodeURIComponent(
            resolvedSuiteId
          )}/runs/${encodeURIComponent(run.job_id)}`
        ),
        { method: "DELETE" }
      );
      if (res.ok) {
        if (selectedHistoricalRun?.run.job_id === run.job_id) {
          setSelectedHistoricalRun(null);
        }
        if (selectedJobId === run.job_id) {
          onSelectJobId?.("");
        }
        onRefresh();
      }
    } finally {
      setMutatingRunId(null);
    }
  };

  const handleCompareRuns = useCallback(
    async (baseId: string, targetId: string) => {
      if (!projectId || !resolvedSuiteId || !baseId || !targetId) return;
      setCompareLoading(true);
      setCompareError(null);
      try {
        const params = new URLSearchParams({
          base_job_id: baseId,
          target_job_id: targetId,
        });
        const res = await fetch(
          apiUrl(
            `/api/projects/${encodeURIComponent(
              projectId
            )}/eval/suites/${encodeURIComponent(
              resolvedSuiteId
            )}/runs/compare?${params.toString()}`
          )
        );
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.detail || "Failed to compare runs");
        }
        setCompareResult(data as EvalRunCompareResult);
      } catch (err) {
        setCompareError(err instanceof Error ? err.message : String(err));
        setCompareResult(null);
      } finally {
        setCompareLoading(false);
      }
    },
    [projectId, resolvedSuiteId]
  );

  // Initialize default compare selectors when runs load
  useEffect(() => {
    const completedRuns = (overview?.runs || []).filter(
      (r) => r.status !== "running"
    );
    if (completedRuns.length >= 2) {
      if (
        !compareTargetJobId ||
        !completedRuns.some((r) => r.job_id === compareTargetJobId)
      ) {
        setCompareTargetJobId(completedRuns[0].job_id);
      }
      if (
        !compareBaseJobId ||
        !completedRuns.some((r) => r.job_id === compareBaseJobId)
      ) {
        setCompareBaseJobId(completedRuns[1].job_id);
      }
    }
  }, [overview?.runs, compareBaseJobId, compareTargetJobId]);

  useEffect(() => {
    if (!logsModalOpen) {
      lastComparedKeyRef.current = "";
      return;
    }
    if (historyTab !== "compare" || !resolvedSuiteId) {
      return;
    }
    if (
      !compareBaseJobId ||
      !compareTargetJobId ||
      compareBaseJobId === compareTargetJobId
    ) {
      lastComparedKeyRef.current = "";
      setCompareResult(null);
      setCompareError(null);
      return;
    }
    const compareKey = `${resolvedSuiteId}:${compareBaseJobId}:${compareTargetJobId}:${overviewVersion}`;
    if (lastComparedKeyRef.current === compareKey) return;
    lastComparedKeyRef.current = compareKey;
    void handleCompareRuns(compareBaseJobId, compareTargetJobId);
  }, [
    logsModalOpen,
    historyTab,
    resolvedSuiteId,
    compareBaseJobId,
    compareTargetJobId,
    overviewVersion,
    handleCompareRuns,
  ]);

  const jumpToCaseSnapshot = useCallback(
    (targetCaseId: string, targetJobId: string) => {
      if (!targetCaseId) return;
      pendingJumpCaseIdRef.current = targetCaseId;
      setStatusFilters([]);
      setTurnFilter("ALL");
      setCaseSearch("");
      setDebouncedSearch("");
      if (targetJobId !== selectedJobId) {
        onSelectJobId?.(targetJobId);
      }
      setSelectedCaseId(targetCaseId);
      setLogsModalOpen(false);
      setCaseHistoryModalOpen(false);
    },
    [onSelectJobId, selectedJobId]
  );

  const handleImportLegacy = async () => {
    if (!projectId) return;
    setImportingLegacy(true);
    setLegacyMessage(null);
    try {
      const res = await fetch(
        apiUrl(
          `/api/projects/${encodeURIComponent(
            projectId
          )}/eval/import-legacy?env=${activeEnv}&force=true`
        ),
        { method: "POST" }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Legacy import failed");
      if (data.imported) {
        setLegacyMessage(
          `Imported ${data.cases_count} cases and ${data.results_count} results into SQLite DB.`
        );
        onSelectSuite(data.suite_id);
        onRefresh();
      } else {
        setLegacyMessage(`No legacy scripts/uat files found (${data.reason}).`);
      }
    } catch (err) {
      setLegacyMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setImportingLegacy(false);
    }
  };

  const failCount = summary?.fail_count ?? 0;
  const partialCount = summary?.partial_count ?? 0;
  const passCount = summary?.pass_count ?? 0;
  const totalCases = summary?.total_cases ?? 0;
  const evaluatedCases = summary?.evaluated_cases ?? 0;
  const pendingCount = Math.max(0, totalCases - evaluatedCases);
  const failingIds = summary?.failing_ids || [];
  const scorePct = summary?.score_pct ?? 0;
  const runsRequested = summary?.runs_requested ?? 1;
  const isMultiRunSummary =
    runsRequested > 1 || (summary?.per_run?.length ?? 0) > 1;
  const selectedRunRecord = useMemo(
    () =>
      selectedJobId
        ? (overview?.runs || []).find((r) => r.job_id === selectedJobId) || null
        : null,
    [overview?.runs, selectedJobId]
  );

  const activeFilterCount =
    (statusFilters.length > 0 ? 1 : 0) +
    (turnFilter !== "ALL" ? 1 : 0) +
    (sortBy !== "ORDER" ? 1 : 0);

  const activeIterations = useMemo(
    () => caseDetail?.iterations ?? [],
    [caseDetail]
  );

  const activeIteration = useMemo(() => {
    if (activeIterations.length === 0) return null;
    if (selectedIterRun !== null) {
      const found = activeIterations.find(
        (it) => it.run_index === selectedIterRun
      );
      if (found) return found;
    }
    return activeIterations[0];
  }, [activeIterations, selectedIterRun]);

  const visibleTurns = useMemo(
    () => activeIteration?.turns ?? caseDetail?.turns ?? [],
    [activeIteration, caseDetail]
  );

  const anyExpectationExpanded = useMemo(
    () => visibleTurns.some((t) => Boolean(expandedTurns[t.turn])),
    [visibleTurns, expandedTurns]
  );

  const toggleTurnExpectation = useCallback((turnNum: number) => {
    setExpandedTurns((prev) => ({ ...prev, [turnNum]: !prev[turnNum] }));
  }, []);

  const toggleAllExpectations = useCallback(() => {
    if (anyExpectationExpanded) {
      setExpandedTurns({});
    } else {
      const all: Record<number, boolean> = {};
      for (const t of visibleTurns) all[t.turn] = true;
      setExpandedTurns(all);
    }
  }, [anyExpectationExpanded, visibleTurns]);

  const caseScoreRaw = caseDetail?.eval_review?.score;
  const caseScorePct =
    typeof caseScoreRaw === "number" ? Math.round(caseScoreRaw * 100) : null;

  const triggerExportDownload = (type: "csv" | "xlsx") => {
    if (!projectId || !resolvedSuiteId) return;
    const params = new URLSearchParams({ env: activeEnv });
    const effectiveJob = selectedJobId || summary?.job_id || "";
    if (effectiveJob) params.set("job_id", effectiveJob);
    if (type === "xlsx" && selectedIterRun && selectedIterRun > 1) {
      params.set("run_index", String(selectedIterRun));
    }
    const url = apiUrl(
      `/api/projects/${encodeURIComponent(
        projectId
      )}/eval/suites/${encodeURIComponent(resolvedSuiteId)}/${
        type === "xlsx" ? "export-xlsx" : "export-csv"
      }?${params.toString()}`
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = "";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  const triggerCaseExport = (format: "csv" | "md" | "json") => {
    if (!caseDetail || !projectId || !resolvedSuiteId) return;
    const effectiveJob =
      selectedJobId || caseDetail.job_id || summary?.job_id || "";
    const suiteSlug = sanitizeFilenamePart(resolvedSuiteId, "suite");
    const caseSlug = sanitizeFilenamePart(caseDetail.id, "case");
    const iterSuffix =
      activeIteration && activeIterations.length > 1
        ? `_R${activeIteration.run_index}`
        : "";

    if (format === "csv") {
      const params = new URLSearchParams({
        env: activeEnv,
        case_id: caseDetail.id,
      });
      if (effectiveJob) params.set("job_id", effectiveJob);
      const url = apiUrl(
        `/api/projects/${encodeURIComponent(
          projectId
        )}/eval/suites/${encodeURIComponent(
          resolvedSuiteId
        )}/export-csv?${params.toString()}`
      );
      const a = document.createElement("a");
      a.href = url;
      a.download = "";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      return;
    }

    const exportOptions = {
      env: activeEnv,
      suiteName: activeSuite?.name || resolvedSuiteId,
      jobId: effectiveJob || null,
      runIndex:
        activeIterations.length > 1
          ? activeIteration?.run_index ?? null
          : null,
      turns: visibleTurns,
      evalReview: activeIteration?.eval_review ?? caseDetail.eval_review,
    };

    if (format === "md") {
      const md = buildCaseTranscriptMarkdown(caseDetail, exportOptions);
      triggerTextFileDownload(
        md,
        `${suiteSlug}_${caseSlug}${iterSuffix}_transcript.md`,
        "text/markdown;charset=utf-8"
      );
      return;
    }

    const json = buildCaseExportJson(caseDetail, exportOptions);
    triggerTextFileDownload(
      json,
      `${suiteSlug}_${caseSlug}${iterSuffix}.json`,
      "application/json;charset=utf-8"
    );
  };

  return (
    <section className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* ARCHIVED RUN SNAPSHOT BANNER */}
      {selectedJobId && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-bea-blue/30 bg-bea-blue/10 px-5 py-1.5 text-xs">
          <div className="flex flex-wrap items-center gap-2 text-bea-text-strong">
            <History className="size-3.5 shrink-0 text-bea-blue" aria-hidden="true" />
            <span>
              Viewing archived run snapshot{" "}
              <span className="font-mono font-bold">{selectedJobId}</span>
            </span>
            {selectedRunRecord?.runs_requested &&
              selectedRunRecord.runs_requested > 1 && (
                <span className="font-mono text-bea-text-secondary">
                  · {selectedRunRecord.runs_requested}x
                </span>
              )}
            {selectedRunRecord?.git_sha && (
              <span className="inline-flex items-center gap-1 font-mono text-bea-text-secondary">
                <span>·</span>
                <GitCommitHorizontal className="size-3.5 shrink-0" aria-hidden="true" />
                <span>{selectedRunRecord.git_sha}</span>
              </span>
            )}
            {selectedRunRecord?.started_at && (
              <span className="text-bea-text-secondary">
                · {formatRunTimeLabel(selectedRunRecord.started_at)}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => onSelectJobId?.("")}
            className="btn btn-sm btn-secondary"
          >
            <span>Return to Latest</span>
          </button>
        </div>
      )}

      {/* WORKSPACE HERO & COMMAND BAR */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-bea-border bg-bea-surface-subtle px-5 py-3 lg:flex-nowrap">
        {/* Left: Mean Score + Combined Stats & Metadata Column */}
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-4 sm:flex-nowrap">
          {/* Overall Eval Score Hero */}
          <div className="shrink-0">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wide text-bea-text-secondary uppercase">
              <span>
                {isMultiRunSummary
                  ? `Mean Score (${runsRequested}x)`
                  : "Overall Eval Score"}
              </span>
            </div>
            <div className="mt-0.5 flex items-baseline gap-2">
              <span
                className={`text-2xl leading-none font-extrabold tabular-nums ${getScoreToneClass(
                  scorePct,
                  evaluatedCases
                )}`}
              >
                {evaluatedCases > 0 ? `${scorePct}%` : "—"}
              </span>
              {isMultiRunSummary &&
              typeof summary?.stddev_score_pct === "number" ? (
                <span
                  title="Standard deviation across runs"
                  className="font-mono text-xs font-medium text-bea-text-secondary tabular-nums"
                >
                  ±{summary.stddev_score_pct}%
                </span>
              ) : (
                <span className="font-mono text-xs font-medium text-bea-text-secondary tabular-nums">
                  {evaluatedCases > 0
                    ? `${summary?.total_score ?? 0}/${evaluatedCases} pts`
                    : `${totalCases} cases`}
                </span>
              )}
            </div>
            {evaluatedCases > 0 && (
              <div className="mt-1.5 h-1.5 w-32 overflow-hidden rounded bg-bea-border">
                <div
                  className={`h-full rounded transition-all ${
                    scorePct >= 80
                      ? "bg-bea-emerald"
                      : scorePct >= 50
                      ? "bg-solar-orange"
                      : "bg-solar-red"
                  }`}
                  style={{ width: `${Math.min(100, Math.max(0, scorePct))}%` }}
                />
              </div>
            )}
          </div>

          <div className="hidden h-10 w-px shrink-0 bg-bea-border sm:block" />

          {/* Combined Stats (PASS/PARTIAL/FAIL) & Suite/Endpoint Metadata Column */}
          <div className="min-w-0 flex-1 space-y-1">
            {/* Direct Color-Coded PASS / PARTIAL / FAIL Counters */}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
              <span
                title={`Pass: ${passCount}`}
                className="inline-flex items-center gap-1.5 font-mono text-xs font-bold text-bea-teal tabular-nums"
              >
                <span className="size-2 shrink-0 rounded-full bg-bea-emerald" />
                <span>{passCount} PASS</span>
              </span>
              <span
                title={`Partial: ${partialCount}`}
                className="inline-flex items-center gap-1.5 font-mono text-xs font-bold text-solar-orange tabular-nums"
              >
                <span className="size-2 shrink-0 rounded-full bg-solar-orange" />
                <span>{partialCount} PARTIAL</span>
              </span>
              <span
                title={`Fail: ${failCount}`}
                className="inline-flex items-center gap-1.5 font-mono text-xs font-bold text-solar-red tabular-nums"
              >
                <span className="size-2 shrink-0 rounded-full bg-solar-red" />
                <span>{failCount} FAIL</span>
              </span>
              <span
                title={
                  pendingCount > 0
                    ? `${evaluatedCases} evaluated out of ${totalCases} total cases (${pendingCount} pending)`
                    : `${evaluatedCases} of ${totalCases} cases evaluated`
                }
                className="font-mono text-xs text-bea-text-secondary tabular-nums"
              >
                · {evaluatedCases}/{totalCases} eval
              </span>
            </div>

            {/* Quiet Suite & Environment Metadata */}
            <div className="flex min-w-0 items-center gap-1.5 text-xs">
              <span
                title={activeSuite?.name || "No Eval Suite"}
                className="truncate font-semibold text-bea-text-strong"
              >
                {activeSuite?.name || "No Eval Suite"}
              </span>
              <span className="shrink-0 text-bea-text-secondary">
                ·{" "}
                {isEvalRunning
                  ? "Running eval..."
                  : `Last eval ${formatRelativeTime(overview?.results_updated_at)}`}
              </span>
            </div>

            <div className="flex min-w-0 items-center gap-x-2.5 text-[11px] text-bea-text-secondary">
              {activeSuite?.endpoint ? (() => {
                const epInfo = detectEndpointTarget(activeSuite.endpoint);
                const suiteCfg = (overview?.config || {}) as Record<string, unknown>;
                const epDisplayName = String(suiteCfg.display_name || "").trim();
                const displayText = epDisplayName
                  ? `${epInfo.label} · ${epDisplayName}`
                  : epInfo.targetKind === "vertex_agent_engine" ||
                      epInfo.targetKind === "gemini_enterprise"
                    ? epInfo.label
                    : activeSuite.endpoint;
                return (
                  <span
                    title={[
                      epInfo.label,
                      epDisplayName || undefined,
                      activeSuite.endpoint,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                    className="min-w-0 truncate font-mono"
                  >
                    {displayText}
                  </span>
                );
              })() : (
                <span className="italic">No endpoint configured</span>
              )}
              {activeRepoPath && (
                <span
                  title={activeRepoPath}
                  className="hidden max-w-[220px] shrink-0 truncate font-mono 2xl:inline"
                >
                  {activeBranch ? `${activeBranch}` : "no-git"} · {activeRepoPath}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Right: Toolbar (Refresh + History + Export Dropdown + Run Test Dropdown) */}
        <div className="flex shrink-0 flex-wrap items-center gap-2 lg:flex-nowrap">
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            title="Refresh eval overview & git status"
            aria-label="Refresh"
            className="btn btn-sm btn-icon btn-secondary"
          >
            <RefreshCw
              className={`size-3.5 shrink-0 text-bea-text-secondary ${
                loading ? "animate-spin" : ""
              }`}
              aria-hidden="true"
            />
          </button>

          <button
            type="button"
            disabled={!projectId}
            onClick={() => {
              setSelectedHistoricalRun(null);
              setHistoryTab("logs");
              setLogsModalOpen(true);
            }}
            title="View Eval Logs, Run History & Compare Runs"
            aria-label="Run History"
            className="btn btn-sm btn-secondary"
          >
            <History className="size-3.5 shrink-0 text-bea-text-secondary" aria-hidden="true" />
            <span>History</span>
          </button>

          {/* Consolidated Export / Import Dropdown */}
          <div className="relative" ref={exportMenuRef}>
            <button
              type="button"
              disabled={!projectId}
              aria-haspopup="menu"
              aria-expanded={exportMenuOpen}
              onClick={() => {
                const next = !exportMenuOpen;
                closeAllMenus();
                setExportMenuOpen(next);
              }}
              title="Export or import Excel / CSV"
              aria-label="Export or import"
              className={`btn btn-sm ${
                exportMenuOpen ? "btn-primary" : "btn-secondary"
              }`}
            >
              <Download
                className={`size-3.5 shrink-0 ${
                  exportMenuOpen ? "" : "text-bea-text-secondary"
                }`}
                aria-hidden="true"
              />
              <span>Export / Import</span>
              <ChevronDown
                className={`size-3.5 shrink-0 transition-transform ${
                  exportMenuOpen ? "rotate-180" : "text-bea-text-secondary"
                }`}
                aria-hidden="true"
              />
            </button>

            {exportMenuOpen && (
              <div className="dropdown-menu absolute right-0 z-30 mt-1.5 w-64 p-1.5">
                <button
                  type="button"
                  disabled={!resolvedSuiteId || !overview?.has_template_xlsx}
                  onClick={() => {
                    setExportMenuOpen(false);
                    triggerExportDownload("xlsx");
                  }}
                  className="dropdown-item text-xs disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <span className="inline-flex items-center gap-2">
                    <FileSpreadsheet className="size-3.5 shrink-0 text-bea-teal" />
                    <span>
                      Export as Excel (.xlsx)
                      {selectedIterRun && isMultiRunSummary
                        ? ` · R${selectedIterRun}`
                        : ""}
                    </span>
                  </span>
                </button>
                <button
                  type="button"
                  disabled={!resolvedSuiteId}
                  onClick={() => {
                    setExportMenuOpen(false);
                    triggerExportDownload("csv");
                  }}
                  className="dropdown-item text-xs disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <span className="inline-flex items-center gap-2">
                    <Download className="size-3.5 shrink-0 text-bea-text-secondary" />
                    <span>
                      Export as CSV (.csv)
                      {selectedJobId || isMultiRunSummary ? " (All Runs)" : ""}
                    </span>
                  </span>
                </button>
                <div className="my-1 border-t border-bea-border" />
                <button
                  type="button"
                  onClick={() => {
                    setExportMenuOpen(false);
                    onOpenImportXlsx();
                  }}
                  className="dropdown-item text-xs"
                >
                  <span className="inline-flex items-center gap-2">
                    <FileSpreadsheet className="size-3.5 shrink-0 text-bea-emerald" />
                    <span>Import Excel (.xlsx)...</span>
                  </span>
                </button>
              </div>
            )}
          </div>

          {/* Consolidated Run Test Dropdown (Arbitrary N Runs) */}
          <div className="relative" ref={runMenuRef}>
            <button
              type="button"
              disabled={!projectId}
              aria-haspopup="menu"
              aria-expanded={runMenuOpen}
              onClick={() => {
                const next = !runMenuOpen;
                closeAllMenus();
                setRunMenuOpen(next);
              }}
              title={
                isEvalRunning
                  ? "Eval running — view logs or cancel"
                  : "Run Eval Tests (1x, 5x, 10x, or custom N)"
              }
              aria-label="Run Eval Tests"
              className="btn btn-sm btn-primary"
            >
              <Play className="size-3.5 shrink-0" aria-hidden="true" />
              <span>Run Evals</span>
              {isEvalRunning && (
                <span aria-hidden="true" className="size-1.5 shrink-0 animate-pulse rounded-full bg-white" />
              )}
              <ChevronDown
                className={`size-3.5 shrink-0 transition-transform ${
                  runMenuOpen ? "rotate-180" : ""
                }`}
                aria-hidden="true"
              />
            </button>

            {runMenuOpen && (
              <div
                onClick={(e) => e.stopPropagation()}
                className="dropdown-menu absolute right-0 z-30 mt-1.5 w-72 p-2"
              >
                {/* Arbitrary N-Run Selector */}
                <div className="mb-2 space-y-1.5 rounded-lg border border-bea-border bg-bea-surface-subtle p-2">
                  <div className="flex items-center justify-between text-[11px] font-semibold text-bea-text-secondary">
                    <span className="inline-flex items-center gap-1.5">
                      <FlaskConical className="size-3.5 shrink-0 text-bea-teal" aria-hidden="true" />
                      <span>Repeat Runs (N)</span>
                    </span>
                    <span className="font-mono text-bea-text-strong">
                      {suiteRunCount}x
                    </span>
                  </div>
                  <div className="flex items-center gap-1">
                    {RUN_PRESETS.map((n) => (
                      <button
                        key={n}
                        type="button"
                        onClick={() => setSuiteRunCount(n)}
                        className={`btn btn-sm flex-1 px-1.5 font-mono ${
                          suiteRunCount === n ? "btn-primary" : "btn-secondary"
                        }`}
                      >
                        {n}x
                      </button>
                    ))}
                    <input
                      type="number"
                      min={1}
                      max={1000}
                      value={suiteRunCount}
                      aria-label="Custom run count"
                      onChange={(e) => {
                        const v = parseInt(e.target.value, 10);
                        setSuiteRunCount(Number.isNaN(v) ? 1 : clampRunCount(v));
                      }}
                      className="input input-sm w-16 px-1.5 py-0.5 text-center font-mono text-[11px]"
                    />
                  </div>
                </div>

                <button
                  type="button"
                  disabled={
                    isEvalRunning ||
                    !overview?.has_config ||
                    !overview?.has_questions
                  }
                  onClick={() => {
                    setRunMenuOpen(false);
                    setHistoryTab("logs");
                    setSelectedHistoricalRun(null);
                    setLogsModalOpen(true);
                    onStartRun({
                      suite_id: resolvedSuiteId,
                      runs: suiteRunCount,
                    });
                  }}
                  className="dropdown-item text-xs disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <span className="inline-flex items-center gap-2">
                    <Play className="size-3.5 shrink-0 text-solar-red" />
                    <span>
                      Run All Tests
                      {suiteRunCount > 1 ? ` (${suiteRunCount}x)` : ""}
                    </span>
                  </span>
                  <span className="font-mono text-[11px] text-bea-text-secondary tabular-nums">
                    {totalCases * suiteRunCount}
                  </span>
                </button>

                <button
                  type="button"
                  disabled={
                    isEvalRunning ||
                    !overview?.has_config ||
                    failingIds.length === 0
                  }
                  onClick={() => {
                    setRunMenuOpen(false);
                    setHistoryTab("logs");
                    setSelectedHistoricalRun(null);
                    setLogsModalOpen(true);
                    onStartRun({
                      suite_id: resolvedSuiteId,
                      case_ids: failingIds.join(","),
                      runs: suiteRunCount,
                    });
                  }}
                  className="dropdown-item text-xs disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <span className="inline-flex items-center gap-2">
                    <RotateCcw className="size-3.5 shrink-0 text-solar-orange" />
                    <span>
                      Run Failing Tests
                      {suiteRunCount > 1 ? ` (${suiteRunCount}x)` : ""}
                    </span>
                  </span>
                  <span className="font-mono text-[11px] text-bea-text-secondary tabular-nums">
                    {failingIds.length}
                  </span>
                </button>

                {isEvalRunning && activeJobId && (
                  <>
                    <div className="my-1 border-t border-bea-border" />
                    <button
                      type="button"
                      onClick={() => {
                        setRunMenuOpen(false);
                        onCancelRun?.(activeJobId);
                      }}
                      className="dropdown-item text-xs text-solar-red"
                    >
                      <span className="inline-flex items-center gap-2">
                        <Square className="size-3.5 shrink-0" />
                        <span>Cancel Active Eval Run</span>
                      </span>
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* MAIN BODY: Collapsible Left Sidebar + Right Case Detail Pane */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left Collapsible Sidebar */}
        <aside
          className={`flex shrink-0 flex-col border-r border-bea-border bg-bea-surface-subtle transition-all duration-200 ${
            sidebarCollapsed ? "w-12" : "w-[330px]"
          }`}
        >
          <div
            className={`flex items-center border-b border-bea-border px-3 py-2.5 ${
              sidebarCollapsed ? "justify-center px-1" : "justify-between"
            }`}
          >
            {!sidebarCollapsed && (
              <div className="flex items-center gap-2">
                <span className="text-xs font-bold text-bea-text-strong">
                  Eval Cases
                </span>
                <span className="font-mono text-xs font-semibold text-bea-text-secondary tabular-nums">
                  ({casesTotal})
                </span>
              </div>
            )}
            <div className="flex items-center gap-1">
              {!sidebarCollapsed && resolvedSuiteId && (
                <button
                  type="button"
                  onClick={() => {
                    closeAllMenus();
                    setCaseEditorMode("create");
                    setCaseEditorOpen(true);
                  }}
                  title="Add Eval Case (with optional multimodal attachments)"
                  aria-label="Add Eval Case"
                  className="btn btn-sm btn-icon btn-secondary"
                >
                  <Plus className="size-3.5 shrink-0 text-solar-red" aria-hidden="true" />
                </button>
              )}
              <button
                type="button"
                onClick={() => setSidebarCollapsed((v) => !v)}
                title={sidebarCollapsed ? "Expand cases sidebar" : "Collapse sidebar"}
                aria-label={sidebarCollapsed ? "Expand cases sidebar" : "Collapse sidebar"}
                className="btn btn-sm btn-icon btn-ghost"
              >
                {sidebarCollapsed ? (
                  <PanelLeftOpen className="size-4 shrink-0" />
                ) : (
                  <PanelLeftClose className="size-4 shrink-0" />
                )}
              </button>
            </div>
          </div>

          {sidebarCollapsed ? (
            <div className="flex flex-col items-center gap-2 py-4">
              <span
                title={`Overall score: ${evaluatedCases > 0 ? `${scorePct}%` : "N/A"}`}
                className={`font-mono text-xs font-extrabold tabular-nums ${getScoreToneClass(
                  scorePct,
                  evaluatedCases
                )}`}
              >
                {evaluatedCases > 0 ? `${Math.round(scorePct)}%` : "—"}
              </span>
              <span className="font-mono text-[11px] text-bea-text-secondary tabular-nums">
                {totalCases}
              </span>
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col">
              {/* Sidebar Search + Single Icon Filter Button */}
              <div className="flex items-center gap-2 border-b border-bea-border p-3">
                <div className="relative min-w-0 flex-1">
                  <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-bea-text-secondary" />
                  <input
                    type="text"
                    value={caseSearch}
                    onChange={(e) => setCaseSearch(e.target.value)}
                    placeholder="Search ID, question, comment..."
                    className="input input-sm pr-7 pl-8"
                  />
                  {caseSearch && (
                    <button
                      type="button"
                      onClick={() => setCaseSearch("")}
                      aria-label="Clear search"
                      className="btn btn-sm btn-icon btn-ghost absolute top-1/2 right-1 h-6 min-h-0 w-6 -translate-y-1/2"
                    >
                      <X className="size-3.5 shrink-0" aria-hidden="true" />
                    </button>
                  )}
                </div>

                {/* Single Sidebar Filter Button (icon-only) */}
                <div className="relative shrink-0" ref={sidebarFilterRef}>
                  <button
                    type="button"
                    onClick={() => {
                      const next = !sidebarFilterOpen;
                      closeAllMenus();
                      setSidebarFilterOpen(next);
                    }}
                    title={
                      activeFilterCount > 0
                        ? `Filters active (${
                            statusFilters.length > 0
                              ? statusFilters.join(", ")
                              : "ALL"
                          } · ${turnFilter} · ${sortBy})`
                        : "Filter & sort cases"
                    }
                    aria-label="Filter and sort cases"
                    className={`btn btn-sm btn-icon ${
                      activeFilterCount > 0 ? "btn-primary" : "btn-secondary"
                    }`}
                  >
                    <SlidersHorizontal
                      className={`size-3.5 shrink-0 ${
                        activeFilterCount > 0 ? "" : "text-bea-text-secondary"
                      }`}
                    />
                  </button>

                  {sidebarFilterOpen && (
                    <div className="dropdown-menu absolute right-0 z-30 mt-1.5 w-64 space-y-3 p-3">
                      <div>
                        <div className="mb-1.5 flex items-center justify-between text-[11px] font-bold tracking-wide text-bea-text-secondary uppercase">
                          <span>Status</span>
                          {statusFilters.length > 0 && (
                            <span className="font-mono text-[10px] font-semibold text-solar-red">
                              {statusFilters.length} selected
                            </span>
                          )}
                        </div>
                        <div
                          className="space-y-0.5"
                          role="listbox"
                          aria-label="Filter by case status"
                          aria-multiselectable="true"
                        >
                          <button
                            type="button"
                            role="option"
                            aria-selected={statusFilters.length === 0}
                            onClick={() => setStatusFilters([])}
                            className="dropdown-item text-xs"
                          >
                            <span>All ({totalCases})</span>
                            {statusFilters.length === 0 && (
                              <Check className="size-3.5 shrink-0" />
                            )}
                          </button>
                          {(
                            [
                              ["FAIL", "Fail", failCount],
                              ["PARTIAL", "Partial", partialCount],
                              ["PASS", "Pass", passCount],
                              ["PENDING", "Pending", pendingCount],
                            ] as const
                          ).map(([st, label, count]) => {
                            const selected = statusFilters.includes(st);
                            return (
                              <button
                                key={st}
                                type="button"
                                role="option"
                                aria-selected={selected}
                                onClick={() => toggleStatusFilter(st)}
                                className="dropdown-item text-xs"
                              >
                                <span className="inline-flex items-center gap-2">
                                  <span
                                    className={`size-2 shrink-0 rounded-full ${getStatusDotClass(
                                      st
                                    )}`}
                                  />
                                  <span>
                                    {label} ({count})
                                  </span>
                                </span>
                                <span
                                  aria-hidden="true"
                                  className={`flex size-3.5 shrink-0 items-center justify-center rounded-[3px] border transition ${
                                    selected
                                      ? "border-solar-red bg-solar-red text-white"
                                      : "border-bea-border-strong bg-transparent"
                                  }`}
                                >
                                  {selected && (
                                    <Check className="size-2.5 stroke-[3]" />
                                  )}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <div className="border-t border-bea-border pt-2">
                        <div className="mb-1.5 text-[11px] font-bold tracking-wide text-bea-text-secondary uppercase">
                          Turns
                        </div>
                        <div className="space-y-0.5">
                          {(
                            [
                              ["ALL", "All turns"],
                              ["MULTI", "Multi-turn"],
                              ["SINGLE", "Single-turn"],
                            ] as const
                          ).map(([val, label]) => (
                            <button
                              key={val}
                              type="button"
                              role="option"
                              aria-selected={turnFilter === val}
                              onClick={() => setTurnFilter(val)}
                              className="dropdown-item text-xs"
                            >
                              <span>{label}</span>
                              {turnFilter === val && (
                                <Check className="size-3.5 shrink-0" />
                              )}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="border-t border-bea-border pt-2">
                        <div className="mb-1.5 text-[11px] font-bold tracking-wide text-bea-text-secondary uppercase">
                          Sort By
                        </div>
                        <div className="space-y-0.5">
                          {(
                            [
                              ["ORDER", "Suite order"],
                              ["STATUS", "Failing first"],
                              ["ID", "Case ID"],
                            ] as const
                          ).map(([val, label]) => (
                            <button
                              key={val}
                              type="button"
                              role="option"
                              aria-selected={sortBy === val}
                              onClick={() => setSortBy(val)}
                              className="dropdown-item text-xs"
                            >
                              <span>{label}</span>
                              {sortBy === val && (
                                <Check className="size-3.5 shrink-0" />
                              )}
                            </button>
                          ))}
                        </div>
                      </div>

                      {activeFilterCount > 0 && (
                        <div className="border-t border-bea-border pt-2">
                          <button
                            type="button"
                            onClick={() => {
                              setStatusFilters([]);
                              setTurnFilter("ALL");
                              setSortBy("ORDER");
                              setSidebarFilterOpen(false);
                            }}
                            className="btn btn-sm btn-ghost w-full text-xs"
                          >
                            Reset All
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>

              {/* Scrollable Case List */}
              <div className="flex-1 space-y-2 overflow-y-auto p-3">
                {casesLoading && cases.length === 0 ? (
                  <div className="py-10 text-center text-xs text-bea-text-secondary">
                    Loading eval cases...
                  </div>
                ) : cases.length === 0 ? (
                  <div className="card border-dashed p-4 text-center text-xs text-bea-text-secondary">
                    No matching eval cases.
                  </div>
                ) : (
                  <>
                    {cases.map((c) => {
                      const isSelected = c.id === selectedCaseId;
                      return (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => setSelectedCaseId(c.id)}
                          className={`flex w-full cursor-pointer flex-col gap-1.5 rounded-xl border p-3 text-left transition ${
                            isSelected
                              ? "border-solar-red border-l-4 bg-bea-card shadow-xs"
                              : "border-bea-border bg-bea-card hover:border-solar-orange/60"
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex min-w-0 items-center gap-2">
                              <span
                                title={`Status: ${c.status || "PENDING"}`}
                                className={`size-2 shrink-0 rounded-full ${getStatusDotClass(
                                  c.status
                                )}`}
                              />
                              <span className="truncate font-mono text-xs font-bold text-bea-text-strong">
                                {c.id}
                              </span>
                            </div>
                            <span
                              className={`font-mono text-sm font-extrabold tabular-nums ${getCaseScoreToneClass(
                                c.score,
                                c.status
                              )}`}
                            >
                              {typeof c.score === "number" ? c.score : "—"}
                            </span>
                          </div>

                          <div className="line-clamp-2 text-xs leading-snug font-medium text-bea-text-strong">
                            {c.first_question || "(No question)"}
                          </div>

                          <div className="flex items-center justify-between gap-2 text-[11px] text-bea-text-secondary">
                            <span className="shrink-0">
                              {c.turn_count} {c.turn_count === 1 ? "turn" : "turns"}
                            </span>
                            {c.comment && (
                              <span className="truncate">{c.comment}</span>
                            )}
                          </div>
                        </button>
                      );
                    })}

                    {casesHasMore && (
                      <button
                        type="button"
                        disabled={casesLoading}
                        onClick={() => void fetchCasesPage(cases.length, true)}
                        className="btn btn-sm btn-secondary w-full"
                      >
                        {casesLoading
                          ? "Loading more..."
                          : `Load more (${cases.length} / ${casesTotal})`}
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>
          )}
        </aside>

        {/* Right Case Detail Pane */}
        <main className="min-w-0 flex-1 overflow-y-auto bg-bea-canvas/45 p-5 pb-24">
          {!resolvedSuiteId ||
          (!overview?.has_questions && !casesLoading && casesTotal === 0) ? (
            <div className="card mx-auto mt-10 max-w-xl space-y-4 border-dashed p-8 text-center">
              <div className="text-section-title">
                {resolvedSuiteId
                  ? `Eval suite "${activeSuite?.name}" has no test cases yet`
                  : `No Eval Suites configured for ${projectName} (${activeEnv.toUpperCase()})`}
              </div>
              <p className="text-muted text-xs">
                All Eval Suites, Cases, Judge Rubrics, and Results are stored in SQLite DB (never polluting target repositories).
              </p>
              <div className="flex flex-wrap justify-center gap-2">
                {resolvedSuiteId && (
                  <button
                    type="button"
                    onClick={() => {
                      setCaseEditorMode("create");
                      setCaseEditorOpen(true);
                    }}
                    className="btn btn-sm btn-solar"
                  >
                    <Plus className="size-3.5 shrink-0" aria-hidden="true" />
                    <span>Add Eval Case</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={onOpenImportXlsx}
                  className={resolvedSuiteId ? "btn btn-sm btn-secondary" : "btn btn-sm btn-solar"}
                >
                  <FileSpreadsheet className="size-3.5 shrink-0" />
                  <span>Import .xlsx Workbook</span>
                </button>
                <button
                  type="button"
                  onClick={onOpenCreateSuite}
                  className="btn btn-sm btn-secondary"
                >
                  <Plus className="size-3.5 shrink-0" />
                  <span>Create Empty Suite</span>
                </button>
                <button
                  type="button"
                  disabled={importingLegacy}
                  onClick={handleImportLegacy}
                  className="btn btn-sm btn-secondary"
                >
                  <Database className="size-3.5 shrink-0 text-bea-teal" />
                  <span>
                    {importingLegacy
                      ? "Scanning..."
                      : "Scan Legacy scripts/uat/"}
                  </span>
                </button>
              </div>
              {legacyMessage && (
                <div className="alert alert-info text-left text-xs">
                  <Info className="mt-0.5 size-4 shrink-0 text-bea-blue" />
                  <span>{legacyMessage}</span>
                </div>
              )}
            </div>
          ) : detailLoading && !caseDetail ? (
            <div className="py-16 text-center text-xs text-bea-text-secondary">
              Loading case detail...
            </div>
          ) : detailError ? (
            <div className="alert alert-danger text-xs">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" />
              <span>{detailError}</span>
            </div>
          ) : !caseDetail ? (
            <div className="py-16 text-center text-xs text-bea-text-secondary">
              Select an eval case from the left sidebar to inspect the conversation.
            </div>
          ) : (
            <div className="mx-auto max-w-6xl space-y-4">
              {/* 1. Case Summary Card: Row 1 (Score/Metadata | Actions) + Row 2 (Full-width Round Summary) */}
              <div className="card space-y-3 p-5">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  {/* Row 1 Left: Score Hero + Metadata */}
                  <div className="flex min-w-0 flex-1 flex-wrap items-center gap-3">
                    <div className="flex items-center gap-2">
                      <span
                        title={`Status: ${caseDetail.eval_review?.status || "PENDING"}`}
                        className={`size-2.5 shrink-0 rounded-full ${getStatusDotClass(
                          caseDetail.eval_review?.status
                        )}`}
                      />
                      <div className="flex items-baseline gap-2">
                        <span
                          className={`text-2xl leading-none font-extrabold tabular-nums ${getCaseScoreToneClass(
                            caseScoreRaw,
                            caseDetail.eval_review?.status
                          )}`}
                        >
                          {caseScorePct !== null ? `${caseScorePct}%` : "—"}
                        </span>
                        {typeof caseScoreRaw === "number" && (
                          <span className="font-mono text-xs font-semibold text-bea-text-secondary tabular-nums">
                            ({caseScoreRaw} / 1.0)
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="h-4 w-px bg-bea-border" />

                    <span className="font-mono text-sm font-bold text-bea-text-strong">
                      {caseDetail.id}
                    </span>
                    <span className="text-xs text-bea-text-secondary">
                      <span className="font-mono uppercase">{activeEnv}</span>
                      {" · "}
                      {caseDetail.turn_count}{" "}
                      {caseDetail.turn_count === 1 ? "turn" : "turns"}
                      {caseDetail.updated_at
                        ? ` · Updated ${formatRelativeTime(caseDetail.updated_at)}`
                        : ""}
                    </span>
                  </div>

                  {/* Row 1 Right: Icon-only Expectations Toggle + Case History + Case Export + Run Case + Ask */}
                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={toggleAllExpectations}
                      title={
                        anyExpectationExpanded
                          ? "Collapse all turn expectations"
                          : "Expand all turn expectations (or click any response bubble)"
                      }
                      aria-label={
                        anyExpectationExpanded
                          ? "Collapse all expectations"
                          : "Expand all expectations"
                      }
                      aria-pressed={anyExpectationExpanded}
                      className={`btn btn-sm btn-icon ${
                        anyExpectationExpanded ? "btn-primary" : "btn-secondary"
                      }`}
                    >
                      {anyExpectationExpanded ? (
                        <FoldVertical className="size-3.5 shrink-0" />
                      ) : (
                        <UnfoldVertical className="size-3.5 shrink-0 text-bea-text-secondary" />
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        closeAllMenus();
                        setCaseEditorMode("edit");
                        setCaseEditorOpen(true);
                      }}
                      title={`Edit ${caseDetail.id} (prompts, attachments, assertions)`}
                      aria-label="Edit Case"
                      className="btn btn-sm btn-secondary"
                    >
                      <Pencil className="size-3.5 shrink-0 text-bea-text-secondary" aria-hidden="true" />
                      <span>Edit</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        closeAllMenus();
                        setCaseHistoryModalOpen(true);
                      }}
                      title={`Eval History for ${caseDetail.id}`}
                      aria-label="Case Eval History"
                      className="btn btn-sm btn-secondary"
                    >
                      <History className="size-3.5 shrink-0 text-bea-text-secondary" aria-hidden="true" />
                      <span>History</span>
                    </button>

                    <div className="relative" ref={detailExportMenuRef}>
                      <button
                        type="button"
                        aria-haspopup="menu"
                        aria-expanded={detailExportMenuOpen}
                        onClick={() => {
                          const next = !detailExportMenuOpen;
                          closeAllMenus();
                          setDetailExportMenuOpen(next);
                        }}
                        title={`Export ${caseDetail.id}`}
                        aria-label="Export Case"
                        className={`btn btn-sm ${
                          detailExportMenuOpen ? "btn-primary" : "btn-secondary"
                        }`}
                      >
                        <Download
                          className={`size-3.5 shrink-0 ${
                            detailExportMenuOpen
                              ? ""
                              : "text-bea-text-secondary"
                          }`}
                          aria-hidden="true"
                        />
                        <span>Export</span>
                        <ChevronDown
                          className={`size-3.5 shrink-0 transition-transform ${
                            detailExportMenuOpen ? "rotate-180" : "text-bea-text-secondary"
                          }`}
                          aria-hidden="true"
                        />
                      </button>

                      {detailExportMenuOpen && (
                        <div className="dropdown-menu absolute right-0 z-30 mt-1.5 w-60 p-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setDetailExportMenuOpen(false);
                              triggerCaseExport("csv");
                            }}
                            className="dropdown-item text-xs"
                          >
                            <span className="inline-flex items-center gap-2">
                              <FileSpreadsheet className="size-3.5 shrink-0 text-bea-teal" />
                              <span>Export Case CSV (.csv)</span>
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setDetailExportMenuOpen(false);
                              triggerCaseExport("md");
                            }}
                            className="dropdown-item text-xs"
                          >
                            <span className="inline-flex items-center gap-2">
                              <FileCode2 className="size-3.5 shrink-0 text-bea-blue" />
                              <span>
                                Export Transcript (.md)
                                {activeIteration && activeIterations.length > 1
                                  ? ` · R${activeIteration.run_index}`
                                  : ""}
                              </span>
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setDetailExportMenuOpen(false);
                              triggerCaseExport("json");
                            }}
                            className="dropdown-item text-xs"
                          >
                            <span className="inline-flex items-center gap-2">
                              <FileJson className="size-3.5 shrink-0 text-solar-orange" />
                              <span>
                                Export Case JSON (.json)
                                {activeIteration && activeIterations.length > 1
                                  ? ` · R${activeIteration.run_index}`
                                  : ""}
                              </span>
                            </span>
                          </button>
                        </div>
                      )}
                    </div>

                    {overview?.has_config && (
                      <div className="relative" ref={detailRunMenuRef}>
                        <button
                          type="button"
                          disabled={isEvalRunning}
                          aria-haspopup="menu"
                          aria-expanded={detailRunMenuOpen}
                          onClick={() => {
                            const next = !detailRunMenuOpen;
                            closeAllMenus();
                            setDetailRunMenuOpen(next);
                          }}
                          title={`Run ${caseDetail.id} (1x, 5x, 10x, or custom N)`}
                          aria-label="Run Case"
                          className="btn btn-sm btn-primary"
                        >
                          <Play className="size-3.5 shrink-0" aria-hidden="true" />
                          <span>Run Case</span>
                          <ChevronDown
                            className={`size-3.5 shrink-0 transition-transform ${
                              detailRunMenuOpen ? "rotate-180" : ""
                            }`}
                            aria-hidden="true"
                          />
                        </button>

                        {detailRunMenuOpen && (
                          <div
                            onClick={(e) => e.stopPropagation()}
                            className="dropdown-menu absolute right-0 z-30 mt-1.5 w-72 p-2"
                          >
                            <div className="mb-2 space-y-1.5 rounded-lg border border-bea-border bg-bea-surface-subtle p-2">
                              <div className="flex items-center justify-between text-[11px] font-semibold text-bea-text-secondary">
                                <span className="inline-flex items-center gap-1.5">
                                  <FlaskConical className="size-3.5 shrink-0 text-bea-teal" aria-hidden="true" />
                                  <span>Repeat Runs (N)</span>
                                </span>
                                <span className="font-mono text-bea-text-strong">
                                  {caseRunCount}x
                                </span>
                              </div>
                              <div className="flex items-center gap-1">
                                {RUN_PRESETS.map((n) => (
                                  <button
                                    key={n}
                                    type="button"
                                    onClick={() => setCaseRunCount(n)}
                                    className={`btn btn-sm flex-1 px-1.5 font-mono ${
                                      caseRunCount === n
                                        ? "btn-primary"
                                        : "btn-secondary"
                                    }`}
                                  >
                                    {n}x
                                  </button>
                                ))}
                                <input
                                  type="number"
                                  min={1}
                                  max={1000}
                                  value={caseRunCount}
                                  aria-label="Custom case run count"
                                  onChange={(e) => {
                                    const v = parseInt(e.target.value, 10);
                                    setCaseRunCount(
                                      Number.isNaN(v) ? 1 : clampRunCount(v)
                                    );
                                  }}
                                  className="input input-sm w-16 px-1.5 py-0.5 text-center font-mono text-[11px]"
                                />
                              </div>
                            </div>

                            <button
                              type="button"
                              disabled={isEvalRunning}
                              onClick={() => {
                                setDetailRunMenuOpen(false);
                                setSelectedHistoricalRun(null);
                                setHistoryTab("logs");
                                setLogsModalOpen(true);
                                onStartRun({
                                  suite_id: resolvedSuiteId,
                                  case_ids: caseDetail.id,
                                  runs: caseRunCount,
                                });
                              }}
                              className="dropdown-item text-xs"
                            >
                              <span className="inline-flex items-center gap-2">
                                <Play className="size-3.5 shrink-0 text-solar-red" />
                                <span>
                                  Run {caseDetail.id}
                                  {caseRunCount > 1 ? ` (${caseRunCount}x)` : ""}
                                </span>
                              </span>
                            </button>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Consolidated Ask[Project] Dropdown */}
                    <div className="relative" ref={detailAgyMenuRef}>
                      <button
                        type="button"
                        aria-haspopup="menu"
                        aria-expanded={detailAgyMenuOpen}
                        onClick={() => {
                          const next = !detailAgyMenuOpen;
                          closeAllMenus();
                          setDetailAgyMenuOpen(next);
                        }}
                        title={`Ask${projectName} — Diagnose or Fix ${caseDetail.id}`}
                        aria-label={`Ask${projectName}`}
                        className="btn btn-sm btn-solar"
                      >
                        <Sparkles className="size-3.5 shrink-0" aria-hidden="true" />
                        <span>Ask{projectName}</span>
                        <ChevronDown
                          className={`size-3.5 shrink-0 transition-transform ${
                            detailAgyMenuOpen ? "rotate-180" : ""
                          }`}
                          aria-hidden="true"
                        />
                      </button>

                      {detailAgyMenuOpen && (
                        <div className="dropdown-menu absolute right-0 z-30 mt-1.5 w-60 p-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setDetailAgyMenuOpen(false);
                              onDiagnoseCase(
                                buildPromptForCase(caseDetail, false),
                                false
                              );
                            }}
                            className="dropdown-item text-xs"
                          >
                            <span className="inline-flex items-center gap-2">
                              <Sparkles className="size-3.5 shrink-0 text-bea-blue" />
                              <span>Diagnose (Read-only)</span>
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setDetailAgyMenuOpen(false);
                              onDiagnoseCase(
                                buildPromptForCase(caseDetail, true),
                                true
                              );
                            }}
                            className="dropdown-item text-xs"
                          >
                            <span className="inline-flex items-center gap-2">
                              <Wrench className="size-3.5 shrink-0 text-solar-red" />
                              <span>Fix with Ask{projectName}</span>
                            </span>
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                {/* Row 2: Full-width Round Tabs & Judge Summary */}
                {(activeIterations.length > 1 ||
                  caseDetail.eval_review?.comment ||
                  activeIteration?.eval_review?.comment) && (
                  <div className="space-y-2 border-t border-bea-border/70 pt-3">
                    {activeIterations.length > 1 && (
                      <div>
                        <div
                          role="tablist"
                          aria-label="Case iterations"
                          className="tabs-list gap-1"
                        >
                          {activeIterations.map((it) => {
                            const itStatus = (
                              it.eval_review?.status || "PENDING"
                            ).toUpperCase();
                            const isCurrent =
                              (activeIteration?.run_index ?? 1) === it.run_index;
                            return (
                              <button
                                key={it.run_index}
                                type="button"
                                role="tab"
                                aria-selected={isCurrent}
                                onClick={() => setSelectedIterRun(it.run_index)}
                                title={`Run #${it.run_index}: ${itStatus}${
                                  typeof it.eval_review?.score === "number"
                                    ? ` (${it.eval_review.score})`
                                    : ""
                                }`}
                                className="tab-item px-2.5 py-1.5 font-mono text-xs"
                              >
                                <span
                                  className={`size-1.5 shrink-0 rounded-full ${getStatusDotClass(
                                    itStatus
                                  )}`}
                                />
                                <span>R{it.run_index}</span>
                                {typeof it.eval_review?.score === "number" && (
                                  <span className="text-[11px] opacity-75">
                                    {it.eval_review.score}
                                  </span>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {activeIterations.length > 1 && activeIteration ? (
                      <div className="space-y-1 text-xs leading-relaxed text-bea-text-primary">
                        {activeIteration.eval_review?.comment && (
                          <p>
                            <span className="font-semibold text-bea-text-strong">
                              Run #{activeIteration.run_index} Judge (
                              {activeIteration.eval_review.status || "PENDING"}
                              {typeof activeIteration.eval_review.score === "number"
                                ? ` · ${activeIteration.eval_review.score}`
                                : ""}
                              ):{" "}
                            </span>
                            {activeIteration.eval_review.comment}
                          </p>
                        )}
                        {caseDetail.eval_review?.comment &&
                          caseDetail.eval_review.comment !==
                            activeIteration.eval_review?.comment && (
                            <p className="text-bea-text-secondary">
                              <span className="font-semibold text-bea-text-strong">
                                Overall Summary:{" "}
                              </span>
                              {caseDetail.eval_review.comment}
                            </p>
                          )}
                      </div>
                    ) : (
                      caseDetail.eval_review?.comment && (
                        <p className="text-xs leading-relaxed text-bea-text-primary">
                          <span className="font-semibold text-bea-text-strong">
                            Judge Summary:{" "}
                          </span>
                          {caseDetail.eval_review.comment}
                        </p>
                      )
                    )}
                  </div>
                )}
              </div>

              {/* 2. Read-Only Chatbox Interface + Labeled Turn Navigation Scrollbar */}
              <div className="card overflow-hidden p-0">
                <div className="flex items-center justify-between gap-2 border-b border-bea-border bg-bea-surface-subtle px-5 py-3">
                  <div className="flex items-center gap-2">
                    <MessageSquare className="size-4 shrink-0 text-solar-red" />
                    <h3 className="text-section-title text-sm">
                      Conversation Transcript
                    </h3>
                  </div>
                  <span className="text-xs text-bea-text-secondary">
                    {caseDetail.turns.length}{" "}
                    {caseDetail.turns.length === 1 ? "turn" : "turns"}
                  </span>
                </div>

                <div className="group/transcript relative min-h-0 overflow-hidden">
                  {/* Scrollable Chat Transcript (native scrollbar hidden on fine-pointer desktop in favor of proximity turn scroller) */}
                  <div
                    ref={chatScrollRef}
                    className="bea-scrollbar-desktop max-h-[calc(100vh-20rem)] min-w-0 space-y-4 overflow-y-auto bg-bea-canvas/40 p-5"
                  >
                    {visibleTurns.map((turn) => {
                      const turnReview = turn.eval_review || turn.uat_review;
                      const turnStatus = (
                        turnReview?.status || "PENDING"
                      ).toUpperCase();
                      const isTurnExpanded = Boolean(expandedTurns[turn.turn]);
                      return (
                        <div
                          key={turn.turn}
                          data-transcript-turn={turn.turn}
                          ref={(el) => {
                            turnRefs.current[turn.turn] = el;
                          }}
                          className="scroll-mt-4 space-y-3"
                        >
                          {/* User Question Bubble (Right-aligned) */}
                          <div className="flex justify-end">
                            <div
                              data-transcript-msg={`${turn.turn}-u`}
                              className={`group/turn-bubble w-full max-w-[85%] rounded-2xl rounded-tr-xs border border-bea-border bg-bea-card px-4 py-3 shadow-xs transition-shadow ${
                                highlightedTurn === turn.turn ||
                                highlightedMsgKey === `${turn.turn}-u`
                                  ? "bea-turn-jump-flash"
                                  : ""
                              }`}
                            >
                              <div className="mb-1.5 flex items-center justify-between gap-3">
                                <div className="flex items-center gap-1.5 text-xs font-semibold text-bea-text-secondary">
                                  <User className="size-3.5 shrink-0 text-solar-red" aria-hidden="true" />
                                  <span>User · Turn {turn.turn}</span>
                                </div>
                                {overview?.has_config && (
                                  <button
                                    type="button"
                                    disabled={isEvalRunning}
                                    onClick={() => {
                                      setLogsModalOpen(true);
                                      onStartRun({
                                        suite_id: resolvedSuiteId,
                                        case_ids: caseDetail.id,
                                        turn: turn.turn,
                                      });
                                    }}
                                    title={`Replay from Turn ${turn.turn}`}
                                    aria-label={`Replay from Turn ${turn.turn}`}
                                    className="btn btn-sm btn-ghost min-h-[28px] px-2 text-xs text-bea-teal opacity-0 transition-opacity group-hover/turn-bubble:opacity-100 group-focus-within/turn-bubble:opacity-100 [@media(hover:none)]:opacity-100"
                                  >
                                    <RotateCcw className="size-3.5 shrink-0" aria-hidden="true" />
                                    <span>Replay</span>
                                  </button>
                                )}
                              </div>
                              <div className="text-sm leading-relaxed whitespace-pre-wrap text-bea-text-strong">
                                {turn.question}
                              </div>
                              {turn.attachments && turn.attachments.length > 0 && (
                                <div className="mt-2.5 flex flex-wrap gap-2 border-t border-bea-border pt-2">
                                  {turn.attachments.map((att, ai) => {
                                    const attUrl = resolveArtifactWebUrl(
                                      att.url ||
                                        (att.fixture_id
                                          ? `/api/eval/fixtures/${att.fixture_id}`
                                          : "")
                                    );
                                    const isImg = isImageEvalAttachment(att);
                                    return (
                                      <div
                                        key={`${att.name}-${ai}`}
                                        className="flex items-center gap-2 rounded border border-bea-border bg-bea-surface-subtle px-2 py-1 text-xs"
                                      >
                                        {isImg && attUrl ? (
                                          <a
                                            href={attUrl}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            className="shrink-0"
                                          >
                                            <img
                                              src={attUrl}
                                              alt={att.name}
                                              className="size-8 rounded object-cover"
                                            />
                                          </a>
                                        ) : (
                                          <Paperclip
                                            className="size-3.5 shrink-0 text-solar-red"
                                            aria-hidden="true"
                                          />
                                        )}
                                        {attUrl ? (
                                          <a
                                            href={attUrl}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            title={att.gcs_uri || att.name}
                                            className="link max-w-[220px] truncate font-mono text-xs"
                                          >
                                            {att.name}
                                          </a>
                                        ) : (
                                          <span
                                            title={att.gcs_uri || att.path || att.name}
                                            className="max-w-[220px] truncate font-mono text-xs text-bea-text-strong"
                                          >
                                            {att.name}
                                          </span>
                                        )}
                                      </div>
                                    );
                                  })}
                                </div>
                              )}
                            </div>
                          </div>

                          {/* Assistant Answer Bubble + Left-Side Office-Style Expectations & Check Comment */}
                          <div
                            className={
                              isTurnExpanded
                                ? "flex flex-col gap-3 md:flex-row md:items-start"
                                : "flex flex-col items-start gap-2"
                            }
                          >
                            {isTurnExpanded && (
                              <aside
                                aria-label={`Turn ${turn.turn} Expectations & Check`}
                                className="relative w-full shrink-0 space-y-2.5 rounded-xl border border-bea-border bg-bea-card p-3.5 shadow-xs md:w-[300px] lg:w-[340px]"
                              >
                                <span
                                  aria-hidden="true"
                                  className="absolute top-5 -right-3 hidden h-px w-3 bg-bea-border-strong md:block"
                                />
                                <div className="flex items-center justify-between gap-2 border-b border-bea-border/70 pb-2">
                                  <span className="inline-flex min-w-0 items-center gap-1.5 text-xs font-semibold text-bea-text-strong">
                                    <span
                                      title={`Status: ${turnStatus}`}
                                      className={`size-2 shrink-0 rounded-full ${getStatusDotClass(
                                        turnStatus
                                      )}`}
                                    />
                                    <span className="truncate">
                                      Turn {turn.turn} Expectations
                                    </span>
                                  </span>
                                  <div className="flex shrink-0 items-center gap-1.5">
                                    {typeof turnReview?.score === "number" && (
                                      <span
                                        className={`font-mono text-xs font-bold tabular-nums ${getCaseScoreToneClass(
                                          turnReview.score,
                                          turnStatus
                                        )}`}
                                      >
                                        {turnReview.score}
                                      </span>
                                    )}
                                    <button
                                      type="button"
                                      onClick={() => toggleTurnExpectation(turn.turn)}
                                      title={`Hide Turn ${turn.turn} expectations`}
                                      aria-label={`Hide Turn ${turn.turn} expectations`}
                                      className="btn btn-sm btn-icon btn-ghost size-6 min-h-0 text-bea-text-secondary"
                                    >
                                      <X className="size-3.5 shrink-0" aria-hidden="true" />
                                    </button>
                                  </div>
                                </div>

                                <div className="space-y-2.5">
                                  <div className="rounded-lg border border-bea-border bg-bea-surface-subtle p-2.5">
                                    <div className="mb-1 text-[11px] font-bold tracking-wide text-bea-text-secondary uppercase">
                                      Expected Answer
                                    </div>
                                    <div className="text-xs leading-relaxed whitespace-pre-wrap break-words text-bea-text-strong">
                                      {turn.expected_answer || (
                                        <span className="italic text-bea-text-secondary">
                                          None specified
                                        </span>
                                      )}
                                    </div>
                                  </div>

                                  <div className="rounded-lg border border-bea-border bg-bea-surface-subtle p-2.5">
                                    <div className="mb-1 text-[11px] font-bold tracking-wide text-bea-text-secondary uppercase">
                                      Expected Behavior
                                    </div>
                                    <div className="text-xs leading-relaxed whitespace-pre-wrap break-words text-bea-text-strong">
                                      {turn.expected_behavior || (
                                        <span className="italic text-bea-text-secondary">
                                          None specified
                                        </span>
                                      )}
                                    </div>
                                  </div>

                                  {(turnReview?.behavior_check ||
                                    turnReview?.answer_check) && (
                                    <div className="space-y-1.5 rounded-lg border border-bea-border bg-bea-canvas/50 p-2.5 text-xs leading-relaxed break-words text-bea-text-primary">
                                      {turnReview.behavior_check && (
                                        <div>
                                          <span className="font-semibold text-bea-text-strong">
                                            Behavior Check:{" "}
                                          </span>
                                          {turnReview.behavior_check}
                                        </div>
                                      )}
                                      {turnReview.answer_check && (
                                        <div>
                                          <span className="font-semibold text-bea-text-strong">
                                            Answer Check:{" "}
                                          </span>
                                          {turnReview.answer_check}
                                        </div>
                                      )}
                                    </div>
                                  )}
                                </div>
                              </aside>
                            )}

                            <div
                              data-transcript-msg={`${turn.turn}-a`}
                              role="button"
                              tabIndex={0}
                              aria-expanded={isTurnExpanded}
                              onClick={(e) => {
                                const target = e.target as HTMLElement;
                                if (
                                  target.closest(
                                    "a, button, iframe, details, summary, [data-no-turn-toggle]"
                                  )
                                ) {
                                  return;
                                }
                                if (window.getSelection()?.toString().trim()) {
                                  return;
                                }
                                toggleTurnExpectation(turn.turn);
                              }}
                              onKeyDown={(e) => {
                                const target = e.target as HTMLElement;
                                if (
                                  target.closest(
                                    "a, button, iframe, details, summary, [data-no-turn-toggle]"
                                  )
                                ) {
                                  return;
                                }
                                if (e.key === "Enter" || e.key === " ") {
                                  e.preventDefault();
                                  toggleTurnExpectation(turn.turn);
                                }
                              }}
                              title={`Turn ${turn.turn} (${turnStatus}) — Click to ${
                                isTurnExpanded ? "hide" : "view"
                              } expectations`}
                              className={`min-w-0 cursor-pointer space-y-2.5 rounded-2xl rounded-tl-xs border px-4 py-3 shadow-xs transition hover:shadow-sm ${
                                isTurnExpanded
                                  ? "w-full flex-1"
                                  : "w-full max-w-[92%]"
                              } ${getBubbleToneClass(turnStatus)} ${
                                highlightedMsgKey === `${turn.turn}-a`
                                  ? "bea-turn-jump-flash"
                                  : ""
                              }`}
                            >
                              <div className="flex items-center justify-between gap-2 text-xs font-semibold text-bea-text-secondary">
                                <div className="flex items-center gap-2">
                                  <Bot
                                    className={`size-3.5 shrink-0 ${
                                      turnStatus === "PASS"
                                        ? "text-bea-emerald"
                                        : turnStatus === "PARTIAL"
                                        ? "text-solar-orange"
                                        : turnStatus === "FAIL"
                                        ? "text-solar-red"
                                        : "text-bea-text-secondary"
                                    }`}
                                  />
                                  <span>Assistant · Turn {turn.turn}</span>
                                </div>
                                <span
                                  className="inline-flex items-center text-bea-text-secondary/80"
                                  aria-hidden="true"
                                >
                                  {isTurnExpanded ? (
                                    <ChevronDown className="size-3.5 shrink-0" />
                                  ) : (
                                    <ChevronRight className="size-3.5 shrink-0" />
                                  )}
                                </span>
                              </div>

                              {turn.raw_response?.error && (
                                <div className="alert border-solar-red/40 bg-bea-coral/20 text-xs text-bea-burgundy">
                                  <AlertTriangle className="size-4 shrink-0 text-solar-red" />
                                  <span>Error: {turn.raw_response.error}</span>
                                </div>
                              )}

                              <div className="prose-bea min-w-0 text-sm">
                                {turn.raw_response?.text ? (
                                  <Suspense
                                    fallback={
                                      <div className="whitespace-pre-wrap leading-relaxed text-bea-text-primary">
                                        {turn.raw_response.text}
                                      </div>
                                    }
                                  >
                                    <MarkdownContent
                                      content={prepareEvalMarkdown(
                                        turn.raw_response.text
                                      )}
                                    />
                                  </Suspense>
                                ) : (
                                  <span className="text-xs italic text-bea-text-secondary">
                                    Not evaluated yet
                                  </span>
                                )}
                              </div>

                              {turn.raw_response?.sources &&
                                turn.raw_response.sources.length > 0 && (
                                  <div className="min-w-0 border-t border-bea-border pt-2">
                                    <div className="mb-1.5 text-[11px] font-semibold tracking-wide text-bea-text-secondary uppercase">
                                      Retrieved Sources (
                                      {turn.raw_response.sources.length})
                                    </div>
                                    <div className="flex min-w-0 flex-wrap gap-1.5">
                                      {turn.raw_response.sources.map((src, i) => (
                                        <span
                                          key={i}
                                          title={src}
                                          className="tag tag-neutral max-w-full min-w-0 justify-start font-mono font-normal select-text"
                                        >
                                          <span className="min-w-0 truncate">
                                            {src}
                                          </span>
                                        </span>
                                      ))}
                                    </div>
                                  </div>
                                )}

                              <EvalArtifactPreview rawResponse={turn.raw_response} />
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Proximity-reveal cursor-windowed turn scroller */}
                  <TranscriptTurnScroller
                    scrollContainerRef={chatScrollRef}
                    turns={visibleTurns}
                    caseKey={`${caseDetail.id}:${activeIteration?.run_index ?? "latest"}`}
                    expandedTurns={expandedTurns}
                    onScrollToTurn={scrollToTurn}
                  />
                </div>
              </div>
            </div>
          )}
        </main>
      </div>

      {/* Eval Logs, Run History & Compare Modal */}
      {logsModalOpen && (
        <div
          onClick={() => setLogsModalOpen(false)}
          className="modal-backdrop"
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`Eval History — ${activeSuite?.name || projectName}`}
            onClick={(e) => e.stopPropagation()}
            className="modal-panel flex max-h-[85vh] max-w-5xl flex-col overflow-hidden p-0"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-bea-border px-5 py-3.5">
              <div className="flex items-center gap-2.5">
                <FileText className="size-4 shrink-0 text-bea-blue" />
                <h3 className="text-section-title">
                  Eval History — {activeSuite?.name || projectName} (
                  {activeEnv.toUpperCase()})
                </h3>
                {isEvalRunning && (
                  <span className="tag tag-warning">
                    <span className="size-1.5 animate-pulse rounded-full bg-solar-orange" />
                    <span>Live</span>
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2">
                <div
                  className="tabs-list w-auto border-b-0"
                  role="tablist"
                  aria-label="Eval history views"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={historyTab === "logs"}
                    onClick={() => setHistoryTab("logs")}
                    className="tab-item px-3 py-1.5 text-xs"
                  >
                    <FileText className="size-3.5 shrink-0" />
                    <span>Logs &amp; Runs</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={historyTab === "compare"}
                    onClick={() => setHistoryTab("compare")}
                    className="tab-item px-3 py-1.5 text-xs"
                  >
                    <GitCompare className="size-3.5 shrink-0" />
                    <span>Compare Runs</span>
                  </button>
                </div>

                {isEvalRunning && activeJobId && (
                  <button
                    type="button"
                    onClick={() => onCancelRun?.(activeJobId)}
                    className="btn btn-sm btn-secondary text-solar-red"
                  >
                    <Square className="size-3.5 shrink-0" aria-hidden="true" />
                    <span>Cancel</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => setLogsModalOpen(false)}
                  aria-label="Close logs modal"
                  className="btn btn-sm btn-icon btn-ghost"
                >
                  <X className="size-4 shrink-0" aria-hidden="true" />
                </button>
              </div>
            </div>

            {historyTab === "logs" ? (
              <div className="grid min-h-0 flex-1 grid-cols-1 divide-y divide-bea-border md:grid-cols-3 md:divide-x md:divide-y-0">
                {/* Recent Runs List */}
                <div className="space-y-2 overflow-y-auto bg-bea-surface-subtle p-3">
                  <div className="flex items-center justify-between px-1 text-[11px] font-bold tracking-wide text-bea-text-secondary uppercase">
                    <span>Recent Runs ({overview?.runs?.length ?? 0})</span>
                    {selectedJobId && (
                      <button
                        type="button"
                        onClick={() => onSelectJobId?.("")}
                        className="link text-[11px]"
                      >
                        <span>Reset to Latest</span>
                      </button>
                    )}
                  </div>
                  <CurrentSessionStreamButton
                    evalLogStore={evalLogStore}
                    isSelected={selectedHistoricalRun === null}
                    isEvalRunning={isEvalRunning}
                    onSelect={handleSelectLiveStream}
                  />
                  {(overview?.runs || []).map((r) => {
                    const isViewingSnapshot = selectedJobId === r.job_id;
                    const isViewingLogs =
                      selectedHistoricalRun?.run.job_id === r.job_id;
                    const isMutating = mutatingRunId === r.job_id;
                    const isConfirmingDelete = confirmDeleteJobId === r.job_id;
                    const runSummary = r.summary;
                    const runScore = runSummary?.score_pct;
                    const runEvaluated = runSummary?.evaluated_cases ?? 0;
                    return (
                      <div
                        key={r.job_id}
                        onClick={() => void handleLoadHistoricalRun(r)}
                        className={`group/run-card cursor-pointer rounded-lg border px-2.5 py-2 text-xs transition ${
                          isViewingLogs
                            ? "border-solar-red bg-bea-card shadow-2xs ring-1 ring-solar-red/20"
                            : "border-bea-border bg-bea-card hover:border-bea-border-strong"
                        }`}
                      >
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleLoadHistoricalRun(r);
                          }}
                          className="w-full cursor-pointer text-left"
                        >
                          {/* Row 1: Status dot + Job ID (left) | Score % (right) */}
                          <div className="flex items-center justify-between gap-2 font-mono text-[11px]">
                            <span className="flex min-w-0 items-center gap-1.5 font-bold text-bea-text-strong">
                              <span
                                title={r.status}
                                className={`size-1.5 shrink-0 rounded-full ${
                                  r.status === "completed"
                                    ? "bg-bea-emerald"
                                    : r.status === "running"
                                    ? "bg-solar-orange animate-pulse"
                                    : "bg-solar-red"
                                }`}
                              />
                              <span className="truncate">{r.job_id}</span>
                            </span>
                            {typeof runScore === "number" ? (
                              <span
                                className={`shrink-0 font-bold tabular-nums ${getScoreToneClass(
                                  runScore,
                                  runEvaluated
                                )}`}
                              >
                                {runScore}%
                              </span>
                            ) : (
                              <span className="shrink-0 text-[11px] font-medium text-bea-text-secondary uppercase">
                                {r.status}
                              </span>
                            )}
                          </div>

                          {/* Row 2: Flat metadata (timestamp · Nx · git sha · case filter) */}
                          <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-bea-text-secondary">
                            <span>{formatRunTimeLabel(r.started_at)}</span>
                            {r.runs_requested && r.runs_requested > 1 && (
                              <span className="font-mono">· {r.runs_requested}x</span>
                            )}
                            {r.git_sha && (
                              <span className="inline-flex items-center gap-1 font-mono">
                                <span>·</span>
                                <GitCommitHorizontal className="size-3.5 shrink-0" aria-hidden="true" />
                                <span>{r.git_sha}</span>
                              </span>
                            )}
                            {r.case_ids_filter && (
                              <span
                                title={r.case_ids_filter}
                                className="max-w-[165px] truncate font-mono"
                              >
                                · {r.case_ids_filter}
                              </span>
                            )}
                          </div>
                        </button>

                        {/* Row 3: Footer — Colored outcomes (left) + Icon actions [Trash | Pin | Clock] (right) */}
                        <div className="mt-2 flex min-h-7 items-center justify-between gap-2 border-t border-bea-border/60 pt-1.5">
                          {runEvaluated > 0 ? (
                            <span className="inline-flex items-center gap-2 font-mono text-[11px] font-bold tabular-nums">
                              <span className="inline-flex items-center gap-1 text-bea-teal">
                                <span className="size-1.5 rounded-full bg-bea-emerald" />
                                {runSummary?.pass_count ?? 0}
                              </span>
                              <span className="inline-flex items-center gap-1 text-solar-orange">
                                <span className="size-1.5 rounded-full bg-solar-orange" />
                                {runSummary?.partial_count ?? 0}
                              </span>
                              <span className="inline-flex items-center gap-1 text-solar-red">
                                <span className="size-1.5 rounded-full bg-solar-red" />
                                {runSummary?.fail_count ?? 0}
                              </span>
                            </span>
                          ) : (
                            <span className="font-mono text-[11px] text-bea-text-secondary">
                              {r.status === "running"
                                ? "Running..."
                                : "No results"}
                            </span>
                          )}

                          <div
                            onClick={(e) => e.stopPropagation()}
                            className="flex items-center gap-1"
                          >
                            {r.status !== "running" &&
                              (isConfirmingDelete ? (
                                <span className="inline-flex h-7 items-center overflow-hidden rounded-md border border-bea-border bg-bea-card">
                                  <button
                                    type="button"
                                    disabled={isMutating}
                                    onClick={() => {
                                      setConfirmDeleteJobId(null);
                                      void handleDeleteRun(r);
                                    }}
                                    title="Confirm delete run"
                                    aria-label="Confirm delete run"
                                    className="inline-flex h-7 w-7 items-center justify-center bg-solar-red text-white transition hover:bg-solar-red-orange disabled:opacity-50"
                                  >
                                    <Check className="size-3.5 shrink-0" aria-hidden="true" />
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isMutating}
                                    onClick={() => setConfirmDeleteJobId(null)}
                                    title="Cancel delete"
                                    aria-label="Cancel delete"
                                    className="inline-flex h-7 w-7 items-center justify-center border-l border-bea-border bg-bea-card text-bea-text-secondary transition hover:bg-bea-surface-subtle hover:text-bea-text-strong disabled:opacity-50"
                                  >
                                    <X className="size-3.5 shrink-0" aria-hidden="true" />
                                  </button>
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  disabled={isMutating}
                                  onClick={() => setConfirmDeleteJobId(r.job_id)}
                                  title="Delete historical run"
                                  aria-label="Delete run"
                                  className="btn btn-sm btn-icon btn-ghost h-7 min-h-0 w-7 text-bea-text-secondary opacity-0 transition-opacity hover:text-solar-red group-hover/run-card:opacity-100 group-focus-within/run-card:opacity-100 [@media(hover:none)]:opacity-100"
                                >
                                  <Trash2 className="size-3.5 shrink-0" aria-hidden="true" />
                                </button>
                              ))}

                            <button
                              type="button"
                              disabled={isMutating}
                              onClick={() => void handleTogglePinRun(r)}
                              title={
                                r.pinned
                                  ? "Pinned — click to unpin (allow auto-pruning)"
                                  : "Pin run (exempt from auto-pruning)"
                              }
                              aria-label={r.pinned ? "Unpin run" : "Pin run"}
                              className={`btn btn-sm btn-icon h-7 min-h-0 w-7 transition-opacity ${
                                r.pinned
                                  ? "btn-primary opacity-100"
                                  : "btn-ghost text-bea-text-secondary opacity-0 group-hover/run-card:opacity-100 group-focus-within/run-card:opacity-100 [@media(hover:none)]:opacity-100"
                              }`}
                            >
                              {r.pinned ? (
                                <PinOff className="size-3.5 shrink-0" aria-hidden="true" />
                              ) : (
                                <Pin className="size-3.5 shrink-0" aria-hidden="true" />
                              )}
                            </button>

                            <button
                              type="button"
                              disabled={r.status === "running"}
                              onClick={() => {
                                onSelectJobId?.(
                                  isViewingSnapshot ? "" : r.job_id
                                );
                                setLogsModalOpen(false);
                              }}
                              title={
                                isViewingSnapshot
                                  ? "Snapshot loaded in dashboard (click to return to latest)"
                                  : `Load snapshot ${r.job_id} in dashboard`
                              }
                              aria-label={
                                isViewingSnapshot
                                  ? `Unload snapshot ${r.job_id}`
                                  : `Load snapshot ${r.job_id}`
                              }
                              className={`btn btn-sm btn-icon h-7 min-h-0 w-7 transition-opacity ${
                                isViewingSnapshot
                                  ? "btn-primary opacity-100"
                                  : "btn-ghost text-bea-text-secondary opacity-0 group-hover/run-card:opacity-100 group-focus-within/run-card:opacity-100 [@media(hover:none)]:opacity-100"
                              }`}
                            >
                              <History className="size-3.5 shrink-0" aria-hidden="true" />
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Log Output */}
                <div className="log-panel col-span-2 flex min-h-0 flex-col p-4 font-mono text-[11px] leading-5">
                  <EvalLogViewer
                    evalLogStore={evalLogStore}
                    selectedHistoricalRun={selectedHistoricalRun}
                    loadingRunLogs={loadingRunLogs}
                  />
                </div>
              </div>
            ) : (
              /* Compare Runs Tab */
              <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-bea-canvas/40">
                <div className="flex flex-wrap items-center gap-3 border-b border-bea-border bg-bea-surface-subtle px-5 py-3">
                  <div className="flex items-center gap-2 text-xs">
                    <span className="font-semibold text-bea-text-secondary">
                      Base:
                    </span>
                    <select
                      aria-label="Base run"
                      value={compareBaseJobId}
                      onChange={(e) => setCompareBaseJobId(e.target.value)}
                      className="select select-sm w-72 font-mono sm:w-80"
                    >
                      <option value="">Select base run...</option>
                      {(overview?.runs || [])
                        .filter((r) => r.status !== "running")
                        .map((r) => (
                          <option key={r.job_id} value={r.job_id}>
                            {formatRunDateTime(r.started_at)} · {r.job_id} (
                            {r.runs_requested ?? 1}x
                            {r.git_sha ? ` · ${r.git_sha}` : ""} ·{" "}
                            {r.summary?.score_pct ?? "—"}%)
                          </option>
                        ))}
                    </select>
                  </div>

                  <div className="flex items-center gap-2 text-xs">
                    <span className="font-semibold text-bea-text-secondary">
                      Target:
                    </span>
                    <select
                      aria-label="Target run"
                      value={compareTargetJobId}
                      onChange={(e) => setCompareTargetJobId(e.target.value)}
                      className="select select-sm w-72 font-mono sm:w-80"
                    >
                      <option value="">Select target run...</option>
                      {(overview?.runs || [])
                        .filter((r) => r.status !== "running")
                        .map((r) => (
                          <option key={r.job_id} value={r.job_id}>
                            {formatRunDateTime(r.started_at)} · {r.job_id} (
                            {r.runs_requested ?? 1}x
                            {r.git_sha ? ` · ${r.git_sha}` : ""} ·{" "}
                            {r.summary?.score_pct ?? "—"}%)
                          </option>
                        ))}
                    </select>
                  </div>

                  {compareLoading && (
                    <span className="text-xs text-bea-text-secondary">
                      Updating...
                    </span>
                  )}
                </div>

                <div className="flex-1 space-y-4 overflow-y-auto p-5">
                  {compareError && (
                    <div className="alert alert-danger text-xs">
                      <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                      <span>{compareError}</span>
                    </div>
                  )}

                  {!compareResult ? (
                    <div className="card border-dashed p-6 text-center text-xs text-bea-text-secondary">
                      {(overview?.runs || []).filter(
                        (r) => r.status !== "running"
                      ).length < 2
                        ? "Run the eval suite at least twice to compare historical snapshots."
                        : compareLoading
                        ? "Comparing selected snapshots..."
                        : "Select two different runs above to inspect regressions and improvements."}
                    </div>
                  ) : (
                    <>
                      {(() => {
                        const basePass =
                          compareResult.base_run.summary?.pass_count ?? 0;
                        const basePartial =
                          compareResult.base_run.summary?.partial_count ?? 0;
                        const baseFail =
                          compareResult.base_run.summary?.fail_count ?? 0;
                        const targetPass =
                          compareResult.target_run.summary?.pass_count ?? 0;
                        const targetPartial =
                          compareResult.target_run.summary?.partial_count ?? 0;
                        const targetFail =
                          compareResult.target_run.summary?.fail_count ?? 0;
                        const passDelta = targetPass - basePass;
                        return (
                          <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
                            <div className="card p-3">
                              <div className="text-[11px] font-semibold text-bea-text-secondary uppercase">
                                Score Delta
                              </div>
                              <div
                                className={`mt-1 font-mono text-xl font-extrabold tabular-nums ${
                                  compareResult.score_delta_pct > 0
                                    ? "text-bea-teal"
                                    : compareResult.score_delta_pct < 0
                                    ? "text-solar-red"
                                    : "text-bea-text-strong"
                                }`}
                              >
                                {compareResult.score_delta_pct > 0 ? "+" : ""}
                                {compareResult.score_delta_pct}%
                              </div>
                              <div className="mt-0.5 font-mono text-[11px] text-bea-text-secondary">
                                {compareResult.base_run.summary?.score_pct ??
                                  "—"}
                                % →{" "}
                                {compareResult.target_run.summary?.score_pct ??
                                  "—"}
                                %
                              </div>
                            </div>

                            <div className="card p-3">
                              <div className="text-[11px] font-semibold text-bea-text-secondary uppercase">
                                Outcome Shift
                              </div>
                              <div
                                className={`mt-1 font-mono text-xl font-extrabold tabular-nums ${
                                  passDelta > 0
                                    ? "text-bea-teal"
                                    : passDelta < 0
                                    ? "text-solar-red"
                                    : "text-bea-text-strong"
                                }`}
                              >
                                {passDelta > 0 ? "+" : ""}
                                {passDelta} PASS
                              </div>
                              <div className="mt-0.5 font-mono text-[11px] text-bea-text-secondary tabular-nums">
                                {basePass}P/{basePartial}Pa/{baseFail}F →{" "}
                                {targetPass}P/{targetPartial}Pa/{targetFail}F
                              </div>
                            </div>

                            <div className="card p-3">
                              <div className="text-[11px] font-semibold text-bea-text-secondary uppercase">
                                Regressions
                              </div>
                              <div className="mt-1 font-mono text-xl font-extrabold text-solar-red tabular-nums">
                                {compareResult.regressions.length}
                              </div>
                            </div>

                            <div className="card p-3">
                              <div className="text-[11px] font-semibold text-bea-text-secondary uppercase">
                                Improvements
                              </div>
                              <div className="mt-1 font-mono text-xl font-extrabold text-bea-teal tabular-nums">
                                {compareResult.improvements.length}
                              </div>
                            </div>

                            <div className="card p-3">
                              <div className="text-[11px] font-semibold text-bea-text-secondary uppercase">
                                Unchanged
                              </div>
                              <div className="mt-1 font-mono text-xl font-extrabold text-bea-text-strong tabular-nums">
                                {compareResult.unchanged_count}
                              </div>
                            </div>
                          </div>
                        );
                      })()}

                      {compareResult.regressions.length > 0 && (
                        <div className="space-y-2">
                          <h4 className="text-xs font-bold tracking-wide text-solar-red uppercase">
                            Regressions ({compareResult.regressions.length})
                          </h4>
                          <div className="divide-y divide-bea-border rounded-xl border border-solar-red/30 bg-bea-card">
                            {compareResult.regressions.map((d) => (
                              <div
                                key={d.case_id}
                                className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 text-xs hover:bg-bea-surface-subtle"
                              >
                                <button
                                  type="button"
                                  onClick={() =>
                                    jumpToCaseSnapshot(
                                      d.case_id,
                                      compareResult.target_run.job_id
                                    )
                                  }
                                  title={`Open ${d.case_id} in target run ${compareResult.target_run.job_id}`}
                                  className="link font-mono text-xs font-bold"
                                >
                                  {d.case_id}
                                </button>
                                <span className="inline-flex items-center gap-1.5 font-mono">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      jumpToCaseSnapshot(
                                        d.case_id,
                                        compareResult.base_run.job_id
                                      )
                                    }
                                    title={`View ${d.case_id} in base run ${compareResult.base_run.job_id}`}
                                    className="link text-xs"
                                  >
                                    {d.base_status || "PENDING"} (
                                    {d.base_score ?? "—"})
                                  </button>
                                  <span className="text-bea-text-secondary">
                                    →
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      jumpToCaseSnapshot(
                                        d.case_id,
                                        compareResult.target_run.job_id
                                      )
                                    }
                                    title={`View ${d.case_id} in target run ${compareResult.target_run.job_id}`}
                                    className="link text-xs font-bold"
                                  >
                                    {d.target_status || "PENDING"} (
                                    {d.target_score ?? "—"})
                                  </button>
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {compareResult.improvements.length > 0 && (
                        <div className="space-y-2">
                          <h4 className="text-xs font-bold tracking-wide text-bea-teal uppercase">
                            Improvements ({compareResult.improvements.length})
                          </h4>
                          <div className="divide-y divide-bea-border rounded-xl border border-bea-emerald/30 bg-bea-card">
                            {compareResult.improvements.map((d) => (
                              <div
                                key={d.case_id}
                                className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 text-xs hover:bg-bea-surface-subtle"
                              >
                                <button
                                  type="button"
                                  onClick={() =>
                                    jumpToCaseSnapshot(
                                      d.case_id,
                                      compareResult.target_run.job_id
                                    )
                                  }
                                  title={`Open ${d.case_id} in target run ${compareResult.target_run.job_id}`}
                                  className="link font-mono text-xs font-bold"
                                >
                                  {d.case_id}
                                </button>
                                <span className="inline-flex items-center gap-1.5 font-mono">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      jumpToCaseSnapshot(
                                        d.case_id,
                                        compareResult.base_run.job_id
                                      )
                                    }
                                    title={`View ${d.case_id} in base run ${compareResult.base_run.job_id}`}
                                    className="link text-xs"
                                  >
                                    {d.base_status || "PENDING"} (
                                    {d.base_score ?? "—"})
                                  </button>
                                  <span className="text-bea-text-secondary">
                                    →
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      jumpToCaseSnapshot(
                                        d.case_id,
                                        compareResult.target_run.job_id
                                      )
                                    }
                                    title={`View ${d.case_id} in target run ${compareResult.target_run.job_id}`}
                                    className="link text-xs font-bold"
                                  >
                                    {d.target_status || "PENDING"} (
                                    {d.target_score ?? "—"})
                                  </button>
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      <CaseEvalHistoryModal
        open={caseHistoryModalOpen}
        onClose={() => setCaseHistoryModalOpen(false)}
        projectId={projectId}
        suiteId={resolvedSuiteId}
        suiteName={activeSuite?.name}
        activeEnv={activeEnv}
        caseId={caseDetail?.id || ""}
        selectedJobId={selectedJobId}
        onSelectSnapshot={(jobId) => {
          if (caseDetail?.id) {
            jumpToCaseSnapshot(caseDetail.id, jobId);
          }
        }}
      />

      <CaseEditorModal
        open={caseEditorOpen}
        mode={caseEditorMode}
        projectId={projectId}
        suiteId={resolvedSuiteId}
        env={activeEnv}
        initialCase={caseEditorMode === "edit" ? caseDetail : null}
        onClose={() => setCaseEditorOpen(false)}
        onSaved={(savedId) => {
          setSelectedCaseId(savedId);
          setCaseDetailVersion((v) => v + 1);
          onRefresh();
        }}
      />
    </section>
  );
}
