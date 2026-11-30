"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  Database,
  Download,
  FileSpreadsheet,
  FileText,
  FlaskConical,
  FoldVertical,
  GitCompare,
  History,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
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
import { MarkdownContent } from "@ag-workbench/index";
import { apiUrl } from "@/lib/basePath";
import type {
  EnvName,
  EvalCaseDetail,
  EvalCaseSummary,
  EvalOverview,
  EvalRunCompareResult,
  EvalRunRecord,
} from "@/lib/types";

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
  runningLogs: string[];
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

function formatRelativeTime(epochSec: number | null | undefined): string {
  if (!epochSec) return "Never";
  const diff = Math.max(0, Math.floor(Date.now() / 1000 - epochSec));
  if (diff < 60) return "Just now";
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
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
  runningLogs,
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
  // Dropdown & popover open states
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [runMenuOpen, setRunMenuOpen] = useState(false);
  const [sidebarFilterOpen, setSidebarFilterOpen] = useState(false);
  const [detailRunMenuOpen, setDetailRunMenuOpen] = useState(false);
  const [detailAgyMenuOpen, setDetailAgyMenuOpen] = useState(false);

  // Arbitrary N-run controls (never hardcoded to 5x)
  const [suiteRunCount, setSuiteRunCount] = useState<number>(1);
  const [caseRunCount, setCaseRunCount] = useState<number>(1);

  const exportMenuRef = useRef<HTMLDivElement | null>(null);
  const runMenuRef = useRef<HTMLDivElement | null>(null);
  const sidebarFilterRef = useRef<HTMLDivElement | null>(null);
  const detailRunMenuRef = useRef<HTMLDivElement | null>(null);
  const detailAgyMenuRef = useRef<HTMLDivElement | null>(null);

  // Transcript custom scroller refs & active turn
  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const scrollerTrackRef = useRef<HTMLDivElement | null>(null);
  const scrollerThumbRef = useRef<HTMLDivElement | null>(null);
  const thumbPctRef = useRef<number>(100);
  const dragGrabOffsetRef = useRef<number>(0);
  const scrollRafRef = useRef<number | null>(null);
  const turnRefs = useRef<Record<number, HTMLDivElement | null>>({});
  const [activeTranscriptTurn, setActiveTranscriptTurn] = useState<number>(1);
  const [isDraggingScroller, setIsDraggingScroller] = useState(false);
  const [scrollMetrics, setScrollMetrics] = useState<{
    ratio: number;
    thumbPct: number;
    scrollable: boolean;
    containerHeight: number;
    turnRatios: Record<number, number>;
  }>({
    ratio: 0,
    thumbPct: 100,
    scrollable: false,
    containerHeight: 0,
    turnRatios: {},
  });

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

  // Logs, History & Compare modal
  const [logsModalOpen, setLogsModalOpen] = useState(false);
  const [historyTab, setHistoryTab] = useState<"logs" | "compare">("logs");
  const [selectedHistoricalRun, setSelectedHistoricalRun] = useState<{
    run: EvalRunRecord;
    lines: string[];
  } | null>(null);
  const [loadingRunLogs, setLoadingRunLogs] = useState(false);
  const [mutatingRunId, setMutatingRunId] = useState<string | null>(null);
  const [compareBaseJobId, setCompareBaseJobId] = useState<string>("");
  const [compareTargetJobId, setCompareTargetJobId] = useState<string>("");
  const [compareResult, setCompareResult] =
    useState<EvalRunCompareResult | null>(null);
  const [compareLoading, setCompareLoading] = useState(false);
  const [compareError, setCompareError] = useState<string | null>(null);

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
    setDetailAgyMenuOpen(false);
  }, []);

  // Outside-click & Escape dismissal for all dropdowns/popovers
  useEffect(() => {
    const anyOpen =
      exportMenuOpen ||
      runMenuOpen ||
      sidebarFilterOpen ||
      detailRunMenuOpen ||
      detailAgyMenuOpen;
    if (!anyOpen) return;

    const refs = [
      exportMenuRef,
      runMenuRef,
      sidebarFilterRef,
      detailRunMenuRef,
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
    detailAgyMenuOpen,
    closeAllMenus,
  ]);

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
    setActiveTranscriptTurn(1);
    turnRefs.current = {};
    if (chatScrollRef.current) {
      chatScrollRef.current.scrollTop = 0;
    }
  }, [selectedCaseId]);

  const updateScrollMetrics = useCallback(() => {
    const container = chatScrollRef.current;
    if (!container) return;
    const { scrollTop, scrollHeight, clientHeight } = container;
    const maxScroll = Math.max(0, scrollHeight - clientHeight);
    const scrollable = maxScroll > 4;
    const ratio = scrollable
      ? Math.min(1, Math.max(0, scrollTop / maxScroll))
      : 0;
    const thumbPct =
      scrollHeight > 0
        ? Math.min(100, Math.max(14, (clientHeight / scrollHeight) * 100))
        : 100;
    thumbPctRef.current = thumbPct;

    const containerRect = container.getBoundingClientRect();
    const contentHeight = Math.max(scrollHeight, clientHeight, 1);
    const turnRatios: Record<number, number> = {};
    for (const [turnKey, el] of Object.entries(turnRefs.current)) {
      if (!el) continue;
      const topInContent =
        el.getBoundingClientRect().top - containerRect.top + scrollTop;
      turnRatios[Number(turnKey)] = Math.min(
        1,
        Math.max(0, topInContent / contentHeight)
      );
    }

    setScrollMetrics({
      ratio,
      thumbPct,
      scrollable,
      containerHeight: clientHeight,
      turnRatios,
    });
  }, []);

  useEffect(() => {
    updateScrollMetrics();
    const raf = window.requestAnimationFrame(updateScrollMetrics);
    window.addEventListener("resize", updateScrollMetrics);
    const container = chatScrollRef.current;
    const ro =
      container && typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => updateScrollMetrics())
        : null;
    if (container && ro) ro.observe(container);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener("resize", updateScrollMetrics);
      ro?.disconnect();
    };
  }, [caseDetail, expandedTurns, updateScrollMetrics]);

  useEffect(() => {
    return () => {
      if (scrollRafRef.current !== null) {
        window.cancelAnimationFrame(scrollRafRef.current);
      }
    };
  }, []);

  const scrollToTurn = useCallback((turnNum: number) => {
    setActiveTranscriptTurn(turnNum);
    const container = chatScrollRef.current;
    const target = turnRefs.current[turnNum];
    if (!container || !target) return;
    const containerRect = container.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    const offset = targetRect.top - containerRect.top + container.scrollTop - 16;
    container.scrollTo({ top: Math.max(0, offset), behavior: "smooth" });
  }, []);

  const handleTranscriptScroll = useCallback(() => {
    const container = chatScrollRef.current;
    if (!container) return;
    const { scrollTop, scrollHeight, clientHeight } = container;
    const maxScroll = Math.max(0, scrollHeight - clientHeight);
    const ratio =
      maxScroll > 4 ? Math.min(1, Math.max(0, scrollTop / maxScroll)) : 0;

    if (scrollerThumbRef.current) {
      scrollerThumbRef.current.style.top = `${
        ratio * (100 - thumbPctRef.current)
      }%`;
    }

    if (scrollRafRef.current !== null) return;
    scrollRafRef.current = window.requestAnimationFrame(() => {
      scrollRafRef.current = null;
      const elContainer = chatScrollRef.current;
      if (!elContainer) return;
      const max = Math.max(
        0,
        elContainer.scrollHeight - elContainer.clientHeight
      );
      const nextRatio =
        max > 4 ? Math.min(1, Math.max(0, elContainer.scrollTop / max)) : 0;

      setScrollMetrics((prev) =>
        Math.abs(prev.ratio - nextRatio) < 0.0005
          ? prev
          : { ...prev, ratio: nextRatio }
      );

      if (!caseDetail?.turns?.length) return;
      const containerTop = elContainer.getBoundingClientRect().top;
      let closestTurn = caseDetail.turns[0].turn;
      let minDist = Infinity;
      for (const t of caseDetail.turns) {
        const el = turnRefs.current[t.turn];
        if (!el) continue;
        const dist = Math.abs(el.getBoundingClientRect().top - containerTop - 20);
        if (dist < minDist) {
          minDist = dist;
          closestTurn = t.turn;
        }
      }
      setActiveTranscriptTurn(closestTurn);
    });
  }, [caseDetail]);

  const scrollFromClientY = useCallback((clientY: number) => {
    const container = chatScrollRef.current;
    const track = scrollerTrackRef.current;
    if (!container || !track) return;
    const rect = track.getBoundingClientRect();
    if (rect.height <= 0) return;
    const thumbHeight = rect.height * (thumbPctRef.current / 100);
    const usableTravel = Math.max(1, rect.height - thumbHeight);
    const desiredTop = clientY - rect.top - dragGrabOffsetRef.current;
    const pct = Math.min(1, Math.max(0, desiredTop / usableTravel));
    const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
    container.scrollTop = pct * maxScroll;
    if (scrollerThumbRef.current) {
      scrollerThumbRef.current.style.top = `${
        pct * (100 - thumbPctRef.current)
      }%`;
    }
  }, []);

  useEffect(() => {
    if (!isDraggingScroller) return;
    const onMove = (e: MouseEvent) => scrollFromClientY(e.clientY);
    const onUp = () => setIsDraggingScroller(false);
    window.addEventListener("mousemove", onMove, { passive: true });
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [isDraggingScroller, scrollFromClientY]);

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
          setSelectedCaseId((curr) => {
            if (curr && incoming.some((c) => c.id === curr)) return curr;
            return incoming[0]?.id || "";
          });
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
  }, [fetchCasesPage, overviewVersion]);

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
  }, [projectId, resolvedSuiteId, selectedCaseId, activeEnv, selectedJobId, overviewVersion]);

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
  const flakyCount = summary?.flaky_count ?? 0;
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

  const positionedScrollerTurns = useMemo(() => {
    const rowHeight = 20;
    const height = scrollMetrics.containerHeight;
    if (height <= 0) {
      return visibleTurns.map((turn, idx) => ({
        turn,
        ratio: visibleTurns.length > 1 ? idx / visibleTurns.length : 0.04,
        topPx: idx * (rowHeight + 4) + 8,
      }));
    }
    const maxTop = Math.max(4, height - rowHeight - 4);
    let minNextTop = 4;
    return visibleTurns.map((turn, idx) => {
      const ratio =
        scrollMetrics.turnRatios[turn.turn] ??
        (visibleTurns.length > 0 ? idx / visibleTurns.length : 0);
      const rawTop = ratio * height;
      const topPx = Math.min(maxTop, Math.max(minNextTop, rawTop));
      minNextTop = topPx + rowHeight + 2;
      return { turn, ratio, topPx };
    });
  }, [visibleTurns, scrollMetrics.containerHeight, scrollMetrics.turnRatios]);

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

  return (
    <section className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* ARCHIVED RUN SNAPSHOT BANNER */}
      {selectedJobId && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-bea-blue/30 bg-bea-blue/10 px-5 py-1.5 text-xs">
          <div className="flex flex-wrap items-center gap-2 text-bea-text-strong">
            <History className="size-3.5 shrink-0 text-bea-blue" />
            <span>
              Viewing archived run snapshot{" "}
              <span className="font-mono font-bold">{selectedJobId}</span>
            </span>
            {selectedRunRecord?.runs_requested &&
              selectedRunRecord.runs_requested > 1 && (
                <span className="rounded bg-bea-card px-1.5 py-0.5 font-mono text-[11px] font-semibold">
                  {selectedRunRecord.runs_requested}x
                </span>
              )}
            {selectedRunRecord?.git_sha && (
              <span className="rounded bg-bea-card px-1.5 py-0.5 font-mono text-[11px] text-bea-text-secondary">
                git {selectedRunRecord.git_sha}
              </span>
            )}
            {selectedRunRecord?.started_at && (
              <span className="text-bea-text-secondary">
                · {formatRelativeTime(selectedRunRecord.started_at)}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => onSelectJobId?.("")}
            className="btn btn-sm btn-secondary h-6 min-h-0 px-2.5 text-[11px]"
          >
            Return to Latest
          </button>
        </div>
      )}

      {/* WORKSPACE HERO & COMMAND BAR */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-bea-border bg-bea-surface-subtle px-5 py-3">
        {/* Left: Prominent Overall Eval Score + Color Counts + Multi-Run Metrics */}
        <div className="flex min-w-0 flex-wrap items-center gap-4">
          {/* Overall Eval Score Hero */}
          <div className="flex items-center gap-4">
            <div>
              <div className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wide text-bea-text-secondary uppercase">
                <span>{isMultiRunSummary ? `Mean Score (${runsRequested}x)` : "Overall Eval Score"}</span>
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
                <div className="mt-1.5 h-1.5 w-32 overflow-hidden rounded-full bg-bea-border">
                  <div
                    className={`h-full rounded-full transition-all ${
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

            {/* Direct Color-Coded Case Counts */}
            <div className="flex items-center gap-3">
              <span
                title={`Pass: ${passCount}`}
                className="inline-flex items-center gap-1.5 font-mono text-xs font-bold text-bea-teal tabular-nums"
              >
                <span className="size-2.5 shrink-0 rounded-full bg-bea-emerald" />
                {passCount}
              </span>
              <span
                title={`Partial: ${partialCount}`}
                className="inline-flex items-center gap-1.5 font-mono text-xs font-bold text-solar-orange tabular-nums"
              >
                <span className="size-2.5 shrink-0 rounded-full bg-solar-orange" />
                {partialCount}
              </span>
              <span
                title={`Fail: ${failCount}`}
                className="inline-flex items-center gap-1.5 font-mono text-xs font-bold text-solar-red tabular-nums"
              >
                <span className="size-2.5 shrink-0 rounded-full bg-solar-red" />
                {failCount}
              </span>
              {pendingCount > 0 && (
                <span
                  title={`Pending: ${pendingCount}`}
                  className="inline-flex items-center gap-1.5 font-mono text-xs font-bold text-bea-text-secondary tabular-nums"
                >
                  <span className="size-2.5 shrink-0 rounded-full bg-bea-border-strong" />
                  {pendingCount}
                </span>
              )}
            </div>

            {/* Multi-run Consistency Metrics (Pass@N / Pass^N / Flaky) */}
            {isMultiRunSummary && evaluatedCases > 0 && (
              <div className="hidden items-center gap-3 border-l border-bea-border pl-3 text-[11px] md:flex">
                <div
                  title={`Cases that passed at least once in ${runsRequested} runs`}
                  className="space-y-0.5"
                >
                  <div className="text-bea-text-secondary uppercase">
                    Pass@{runsRequested}
                  </div>
                  <div className="font-mono font-bold text-bea-teal tabular-nums">
                    {summary?.pass_at_k_pct ?? 0}% ({summary?.pass_at_k_count ?? 0})
                  </div>
                </div>
                <div
                  title={`Cases that passed ALL ${runsRequested} runs consistently`}
                  className="space-y-0.5"
                >
                  <div className="text-bea-text-secondary uppercase">
                    Pass^{runsRequested}
                  </div>
                  <div className="font-mono font-bold text-bea-text-strong tabular-nums">
                    {summary?.pass_all_k_pct ?? 0}% ({summary?.pass_all_k_count ?? 0})
                  </div>
                </div>
                {flakyCount > 0 && (
                  <div
                    title="Cases with mixed PASS and FAIL results across runs"
                    className="space-y-0.5"
                  >
                    <div className="text-solar-orange uppercase">Flaky</div>
                    <div className="font-mono font-bold text-solar-orange tabular-nums">
                      {flakyCount}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="hidden h-8 w-px bg-bea-border lg:block" />

          {/* Quiet Suite & Environment Metadata */}
          <div className="min-w-0 space-y-0.5">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="font-semibold text-bea-text-strong">
                {activeSuite?.name || "No Eval Suite"}
              </span>
              <span className="text-bea-text-secondary">
                ·{" "}
                {isEvalRunning
                  ? "Running eval..."
                  : `Last eval ${formatRelativeTime(overview?.results_updated_at)}`}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-bea-text-secondary">
              {activeSuite?.endpoint ? (
                <span
                  title={activeSuite.endpoint}
                  className="max-w-[280px] truncate font-mono"
                >
                  {activeSuite.endpoint}
                </span>
              ) : (
                <span className="italic">No endpoint configured</span>
              )}
              {activeRepoPath && (
                <span
                  title={activeRepoPath}
                  className="hidden max-w-[240px] truncate font-mono xl:inline"
                >
                  {activeBranch ? `${activeBranch}` : "no-git"} · {activeRepoPath}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Right: Toolbar (Refresh + History + Export Dropdown + Run Test Dropdown) */}
        <div className="flex flex-wrap items-center gap-2">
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
            className="btn btn-sm btn-icon btn-secondary relative"
          >
            <History className="size-3.5 shrink-0 text-bea-text-secondary" />
            {(overview?.runs?.length ?? 0) > 0 && (
              <span className="sr-only">History</span>
            )}
          </button>

          {/* Consolidated Export / Import Dropdown (icon-only) */}
          <div className="relative" ref={exportMenuRef}>
            <button
              type="button"
              disabled={!projectId}
              onClick={() => {
                const next = !exportMenuOpen;
                closeAllMenus();
                setExportMenuOpen(next);
              }}
              title="Export or import Excel / CSV"
              aria-label="Export or import"
              className={`btn btn-sm btn-icon ${
                exportMenuOpen ? "btn-primary" : "btn-secondary"
              }`}
            >
              <Download
                className={`size-3.5 shrink-0 ${
                  exportMenuOpen ? "" : "text-bea-text-secondary"
                }`}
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
              className="btn btn-sm btn-icon btn-solar relative"
            >
              <Play className="size-3.5 shrink-0" />
              {isEvalRunning && (
                <span className="absolute top-1 right-1 size-1.5 animate-pulse rounded-full bg-white" />
              )}
            </button>

            {runMenuOpen && (
              <div
                onClick={(e) => e.stopPropagation()}
                className="dropdown-menu absolute right-0 z-30 mt-1.5 w-72 p-2"
              >
                {/* Arbitrary N-Run Selector */}
                <div className="mb-2 space-y-1.5 rounded-lg border border-bea-border bg-bea-surface-subtle p-2">
                  <div className="flex items-center justify-between text-[11px] font-semibold text-bea-text-secondary">
                    <span className="inline-flex items-center gap-1">
                      <FlaskConical className="size-3 shrink-0 text-bea-teal" />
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
                        className={`flex-1 cursor-pointer rounded border px-1.5 py-1 font-mono text-[11px] font-semibold transition ${
                          suiteRunCount === n
                            ? "border-solar-red bg-solar-red text-white"
                            : "border-bea-border bg-bea-card text-bea-text-primary hover:border-solar-orange"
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

                <div className="my-1 border-t border-bea-border" />

                <button
                  type="button"
                  onClick={() => {
                    setRunMenuOpen(false);
                    setSelectedHistoricalRun(null);
                    setHistoryTab("logs");
                    setLogsModalOpen(true);
                  }}
                  className="dropdown-item text-xs"
                >
                  <span className="inline-flex items-center gap-2">
                    <FileText className="size-3.5 shrink-0 text-bea-blue" />
                    <span>View Eval Logs &amp; History</span>
                  </span>
                  {isEvalRunning && (
                    <span className="size-2 shrink-0 animate-pulse rounded-full bg-solar-orange" />
                  )}
                </button>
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
                      <X className="size-3 shrink-0" />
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
                            <span className="inline-flex shrink-0 items-center gap-1.5">
                              <span>
                                {c.turn_count} {c.turn_count === 1 ? "turn" : "turns"}
                              </span>
                              {(c.runs_count ?? 1) > 1 && (
                                <span className="inline-flex items-center gap-1 font-mono text-[10px]">
                                  <span className="rounded bg-bea-surface-subtle px-1 py-0.5 font-semibold text-bea-text-strong">
                                    {c.run_pass_count ?? 0}/{c.runs_count}
                                  </span>
                                  {c.is_flaky && (
                                    <span className="rounded bg-solar-orange/15 px-1 py-0.5 font-semibold text-solar-orange">
                                      Flaky
                                    </span>
                                  )}
                                </span>
                              )}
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
                <button
                  type="button"
                  onClick={onOpenImportXlsx}
                  className="btn btn-sm btn-solar"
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
                <div className="alert text-left text-xs">{legacyMessage}</div>
              )}
            </div>
          ) : detailLoading && !caseDetail ? (
            <div className="py-16 text-center text-xs text-bea-text-secondary">
              Loading case detail...
            </div>
          ) : detailError ? (
            <div className="alert border-solar-red/40 bg-bea-coral/20 text-xs text-bea-burgundy">
              {detailError}
            </div>
          ) : !caseDetail ? (
            <div className="py-16 text-center text-xs text-bea-text-secondary">
              Select an eval case from the left sidebar to inspect the conversation.
            </div>
          ) : (
            <div className="mx-auto max-w-5xl space-y-4">
              {/* 1. Case Summary Card (Prominent Case Score + Color Indicator + Quiet Metadata + Icon Actions) */}
              <div className="card p-5">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  {/* Left: Score Hero + Metadata */}
                  <div className="min-w-0 flex-1 space-y-2">
                    <div className="flex flex-wrap items-center gap-3">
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

                      {activeIterations.length > 1 && (
                        <span className="inline-flex items-center gap-1.5 rounded-full border border-bea-border bg-bea-surface-subtle px-2 py-0.5 text-[11px] font-semibold">
                          <Activity className="size-3 shrink-0 text-bea-teal" />
                          <span className="font-mono text-bea-text-strong">
                            {caseDetail.run_pass_count ?? 0}/
                            {caseDetail.runs_count ?? activeIterations.length} passed
                          </span>
                          {caseDetail.is_flaky && (
                            <span className="rounded bg-solar-orange/15 px-1 text-solar-orange">
                              Flaky
                            </span>
                          )}
                        </span>
                      )}
                    </div>

                    {activeIterations.length > 1 && (
                      <div className="flex flex-wrap items-center gap-1.5 pt-1">
                        <span className="mr-1 text-[11px] font-semibold tracking-wide text-bea-text-secondary uppercase">
                          Iterations:
                        </span>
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
                              onClick={() => setSelectedIterRun(it.run_index)}
                              title={`Run #${it.run_index}: ${itStatus}${
                                typeof it.eval_review?.score === "number"
                                  ? ` (${it.eval_review.score})`
                                  : ""
                              }`}
                              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-2 py-1 font-mono text-[11px] font-semibold transition ${
                                isCurrent
                                  ? "border-solar-red bg-solar-red/10 text-bea-text-strong shadow-2xs"
                                  : "border-bea-border bg-bea-surface-subtle text-bea-text-secondary hover:border-solar-orange hover:text-bea-text-strong"
                              }`}
                            >
                              <span
                                className={`size-1.5 shrink-0 rounded-full ${getStatusDotClass(
                                  itStatus
                                )}`}
                              />
                              <span>R{it.run_index}</span>
                              {typeof it.eval_review?.score === "number" && (
                                <span className="opacity-75">
                                  {it.eval_review.score}
                                </span>
                              )}
                            </button>
                          );
                        })}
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

                  {/* Right: Icon-only Expectations Toggle + Run Case Dropdown + Ask Dropdown */}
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

                    {overview?.has_config && (
                      <div className="relative" ref={detailRunMenuRef}>
                        <button
                          type="button"
                          disabled={isEvalRunning}
                          onClick={() => {
                            const next = !detailRunMenuOpen;
                            closeAllMenus();
                            setDetailRunMenuOpen(next);
                          }}
                          title={`Run ${caseDetail.id} (1x, 5x, 10x, or custom N)`}
                          aria-label="Run Case"
                          className={`btn btn-sm btn-icon ${
                            detailRunMenuOpen ? "btn-primary" : "btn-secondary"
                          }`}
                        >
                          <Play
                            className={`size-3.5 shrink-0 ${
                              detailRunMenuOpen ? "" : "text-bea-text-secondary"
                            }`}
                          />
                        </button>

                        {detailRunMenuOpen && (
                          <div
                            onClick={(e) => e.stopPropagation()}
                            className="dropdown-menu absolute right-0 z-30 mt-1.5 w-72 p-2"
                          >
                            <div className="mb-2 space-y-1.5 rounded-lg border border-bea-border bg-bea-surface-subtle p-2">
                              <div className="flex items-center justify-between text-[11px] font-semibold text-bea-text-secondary">
                                <span className="inline-flex items-center gap-1">
                                  <FlaskConical className="size-3 shrink-0 text-bea-teal" />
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
                                    className={`flex-1 cursor-pointer rounded border px-1.5 py-1 font-mono text-[11px] font-semibold transition ${
                                      caseRunCount === n
                                        ? "border-solar-red bg-solar-red text-white"
                                        : "border-bea-border bg-bea-card text-bea-text-primary hover:border-solar-orange"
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

                    {/* Consolidated Ask[Project] Dropdown (icon-only) */}
                    <div className="relative" ref={detailAgyMenuRef}>
                      <button
                        type="button"
                        onClick={() => {
                          const next = !detailAgyMenuOpen;
                          closeAllMenus();
                          setDetailAgyMenuOpen(next);
                        }}
                        title={`Ask${projectName} — Diagnose or Fix ${caseDetail.id}`}
                        aria-label={`Ask${projectName}`}
                        className="btn btn-sm btn-icon btn-solar"
                      >
                        <Sparkles className="size-3.5 shrink-0" />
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
                  {/* Scrollable Chat Transcript (native scrollbar hidden in favor of hover-only custom scroller) */}
                  <div
                    ref={chatScrollRef}
                    onScroll={handleTranscriptScroll}
                    className="scrollbar-none max-h-[calc(100vh-20rem)] min-w-0 space-y-4 overflow-y-auto bg-bea-canvas/40 p-5"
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
                          ref={(el) => {
                            turnRefs.current[turn.turn] = el;
                          }}
                          className="scroll-mt-4 space-y-3"
                        >
                          {/* User Question Bubble (Right-aligned) */}
                          <div className="flex justify-end">
                            <div className="w-full max-w-[85%] rounded-2xl rounded-tr-xs border border-bea-border bg-bea-card px-4 py-3 shadow-xs">
                              <div className="mb-1.5 flex items-center justify-between gap-3">
                                <div className="flex items-center gap-1.5 text-xs font-semibold text-bea-text-secondary">
                                  <User className="size-3.5 shrink-0 text-solar-red" />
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
                                    className="btn btn-sm btn-icon btn-ghost h-6 min-h-0 w-6"
                                  >
                                    <RotateCcw className="size-3 shrink-0 text-bea-teal" />
                                  </button>
                                )}
                              </div>
                              <div className="text-sm leading-relaxed whitespace-pre-wrap text-bea-text-strong">
                                {turn.question}
                              </div>
                            </div>
                          </div>

                          {/* Assistant Answer Bubble (Left-aligned, status hinted via color, clickable to open expectations) */}
                          <div className="flex flex-col items-start gap-2">
                            <div
                              role="button"
                              tabIndex={0}
                              aria-expanded={isTurnExpanded}
                              onClick={(e) => {
                                const target = e.target as HTMLElement;
                                if (target.closest("a, button")) return;
                                if (window.getSelection()?.toString().trim()) {
                                  return;
                                }
                                toggleTurnExpectation(turn.turn);
                              }}
                              onKeyDown={(e) => {
                                if (e.key === "Enter" || e.key === " ") {
                                  e.preventDefault();
                                  toggleTurnExpectation(turn.turn);
                                }
                              }}
                              title={`Turn ${turn.turn} (${turnStatus}) — Click to ${
                                isTurnExpanded ? "hide" : "view"
                              } expectations`}
                              className={`w-full max-w-[92%] cursor-pointer space-y-2.5 rounded-2xl rounded-tl-xs border px-4 py-3 shadow-xs transition hover:shadow-sm ${getBubbleToneClass(
                                turnStatus
                              )}`}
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

                              <div className="prose-bea text-sm">
                                {turn.raw_response?.text ? (
                                  <MarkdownContent
                                    content={turn.raw_response.text}
                                  />
                                ) : (
                                  <span className="text-xs italic text-bea-text-secondary">
                                    Not evaluated yet
                                  </span>
                                )}
                              </div>

                              {turn.raw_response?.sources &&
                                turn.raw_response.sources.length > 0 && (
                                  <div className="border-t border-bea-border pt-2">
                                    <div className="mb-1.5 text-[11px] font-semibold tracking-wide text-bea-text-secondary uppercase">
                                      Retrieved Sources (
                                      {turn.raw_response.sources.length})
                                    </div>
                                    <div className="flex flex-wrap gap-1.5">
                                      {turn.raw_response.sources.map((src, i) => (
                                        <span
                                          key={i}
                                          className="rounded border border-bea-border bg-bea-surface-subtle px-2 py-0.5 font-mono text-[11px] text-bea-text-primary select-text"
                                        >
                                          {src}
                                        </span>
                                      ))}
                                    </div>
                                  </div>
                                )}
                            </div>

                            {isTurnExpanded && (
                              <div className="w-full max-w-[92%] space-y-2.5 rounded-xl border border-bea-border bg-bea-card p-3.5 shadow-2xs">
                                <div className="flex items-center justify-between gap-2">
                                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-bea-text-strong">
                                    <span
                                      title={`Status: ${turnStatus}`}
                                      className={`size-2 shrink-0 rounded-full ${getStatusDotClass(
                                        turnStatus
                                      )}`}
                                    />
                                    <span>Turn {turn.turn} Expectations</span>
                                  </span>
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
                                </div>

                                <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                                  <div className="rounded-lg border border-bea-border bg-bea-surface-subtle p-2.5">
                                    <div className="mb-1 text-[11px] font-bold tracking-wide text-bea-text-secondary uppercase">
                                      Expected Answer
                                    </div>
                                    <div className="text-xs leading-relaxed whitespace-pre-wrap text-bea-text-strong">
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
                                    <div className="text-xs leading-relaxed whitespace-pre-wrap text-bea-text-strong">
                                      {turn.expected_behavior || (
                                        <span className="italic text-bea-text-secondary">
                                          None specified
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                </div>

                                {(turnReview?.behavior_check ||
                                  turnReview?.answer_check) && (
                                  <div className="space-y-1 rounded-lg border border-bea-border bg-bea-canvas/50 p-2.5 text-xs text-bea-text-primary">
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
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Hover-only Transparent Custom Scroller + Position-Aligned Turn Markers */}
                  <nav
                    aria-label="Turn navigation scrollbar"
                    className={`pointer-events-none absolute top-0 right-1.5 bottom-0 z-20 flex items-stretch gap-1.5 transition-opacity duration-150 ${
                      isDraggingScroller
                        ? "opacity-100"
                        : "opacity-0 group-hover/transcript:opacity-100"
                    }`}
                  >
                    <div className="relative h-full w-32">
                      {positionedScrollerTurns.map(({ turn, topPx }) => {
                        const rev = turn.eval_review || turn.uat_review;
                        const st = (rev?.status || "PENDING").toUpperCase();
                        const isActive = activeTranscriptTurn === turn.turn;
                        return (
                          <button
                            key={turn.turn}
                            type="button"
                            onClick={() => scrollToTurn(turn.turn)}
                            style={{ top: `${topPx}px` }}
                            title={turn.question}
                            className={`absolute right-0 flex h-5 max-w-full cursor-pointer items-center justify-end gap-1.5 rounded px-1.5 text-right transition ${
                              isDraggingScroller
                                ? "pointer-events-auto"
                                : "pointer-events-none group-hover/transcript:pointer-events-auto"
                            } ${
                              isActive
                                ? "font-semibold text-bea-text-strong"
                                : "text-bea-text-secondary hover:bg-bea-canvas/85 hover:text-bea-text-strong"
                            }`}
                          >
                            <span className="truncate text-[11px] leading-none">
                              {turn.question}
                            </span>
                            <span
                              className={`size-1.5 shrink-0 rounded-full ${getStatusDotClass(
                                st
                              )}`}
                            />
                          </button>
                        );
                      })}
                    </div>

                    {/* Draggable Custom Vertical Track */}
                    {scrollMetrics.scrollable && (
                      <div
                        ref={scrollerTrackRef}
                        onMouseDown={(e) => {
                          e.preventDefault();
                          const thumb = scrollerThumbRef.current;
                          const track = scrollerTrackRef.current;
                          if (thumb && thumb.contains(e.target as Node)) {
                            dragGrabOffsetRef.current =
                              e.clientY - thumb.getBoundingClientRect().top;
                          } else if (track) {
                            const trackHeight =
                              track.getBoundingClientRect().height;
                            dragGrabOffsetRef.current =
                              (trackHeight * (thumbPctRef.current / 100)) / 2;
                            scrollFromClientY(e.clientY);
                          }
                          setIsDraggingScroller(true);
                        }}
                        className={`relative my-1.5 w-1.5 shrink-0 cursor-pointer rounded-full bg-bea-border/45 before:absolute before:-inset-x-1.5 before:inset-y-0 before:content-[''] ${
                          isDraggingScroller
                            ? "pointer-events-auto"
                            : "pointer-events-none group-hover/transcript:pointer-events-auto"
                        }`}
                        title="Drag or click to scroll transcript"
                      >
                        {positionedScrollerTurns.map(({ turn, ratio }) => {
                          const rev = turn.eval_review || turn.uat_review;
                          const st = (rev?.status || "PENDING").toUpperCase();
                          return (
                            <span
                              key={turn.turn}
                              style={{ top: `${ratio * 100}%` }}
                              className={`pointer-events-none absolute right-0 left-0 h-0.5 rounded-full opacity-75 ${getStatusDotClass(
                                st
                              )}`}
                            />
                          );
                        })}
                        <div
                          ref={scrollerThumbRef}
                          className={`absolute right-0 left-0 rounded-full transition-colors ${
                            isDraggingScroller
                              ? "bg-solar-red"
                              : "bg-bea-text-secondary/60 hover:bg-solar-red"
                          }`}
                          style={{
                            height: `${scrollMetrics.thumbPct}%`,
                            top: `${
                              scrollMetrics.ratio * (100 - scrollMetrics.thumbPct)
                            }%`,
                          }}
                        />
                      </div>
                    )}
                  </nav>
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
            onClick={(e) => e.stopPropagation()}
            className="modal-panel flex max-h-[85vh] max-w-5xl flex-col overflow-hidden p-0"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-bea-border px-5 py-3.5">
              <div className="flex items-center gap-2.5">
                <FileText className="size-4 shrink-0 text-bea-blue" />
                <h3 className="text-section-title text-sm">
                  Eval History — {activeSuite?.name || projectName} (
                  {activeEnv.toUpperCase()})
                </h3>
                {isEvalRunning && (
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-solar-orange">
                    <span className="size-2 animate-pulse rounded-full bg-solar-orange" />
                    <span>Live</span>
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2">
                <div className="inline-flex rounded-lg border border-bea-border bg-bea-surface-subtle p-0.5 text-xs">
                  <button
                    type="button"
                    onClick={() => setHistoryTab("logs")}
                    className={`cursor-pointer rounded-md px-2.5 py-1 font-semibold transition ${
                      historyTab === "logs"
                        ? "bg-bea-card text-bea-text-strong shadow-2xs"
                        : "text-bea-text-secondary hover:text-bea-text-strong"
                    }`}
                  >
                    Logs &amp; Runs
                  </button>
                  <button
                    type="button"
                    onClick={() => setHistoryTab("compare")}
                    className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 font-semibold transition ${
                      historyTab === "compare"
                        ? "bg-bea-card text-bea-text-strong shadow-2xs"
                        : "text-bea-text-secondary hover:text-bea-text-strong"
                    }`}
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
                    <Square className="size-3 shrink-0" />
                    <span>Cancel</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => setLogsModalOpen(false)}
                  aria-label="Close logs modal"
                  className="btn btn-sm btn-icon btn-ghost"
                >
                  <X className="size-4 shrink-0" />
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
                        className="cursor-pointer font-semibold text-bea-blue hover:underline"
                      >
                        Reset to Latest
                      </button>
                    )}
                  </div>
                  {runningLogs.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setSelectedHistoricalRun(null)}
                      className={`w-full cursor-pointer rounded-lg border p-2.5 text-left text-xs ${
                        selectedHistoricalRun === null
                          ? "border-solar-red bg-bea-card font-bold"
                          : "border-bea-border bg-bea-card"
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-solar-red">
                          Current Session Stream
                        </span>
                        {isEvalRunning && (
                          <span className="size-2 animate-pulse rounded-full bg-solar-orange" />
                        )}
                      </div>
                    </button>
                  )}
                  {(overview?.runs || []).map((r) => {
                    const isViewingSnapshot = selectedJobId === r.job_id;
                    const isViewingLogs =
                      selectedHistoricalRun?.run.job_id === r.job_id;
                    const isMutating = mutatingRunId === r.job_id;
                    return (
                      <div
                        key={r.job_id}
                        className={`rounded-lg border p-2.5 text-xs transition ${
                          isViewingLogs || isViewingSnapshot
                            ? "border-solar-red bg-bea-card shadow-2xs"
                            : "border-bea-border bg-bea-card hover:border-solar-orange/60"
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => void handleLoadHistoricalRun(r)}
                          className="w-full cursor-pointer text-left"
                        >
                          <div className="flex items-center justify-between gap-2 font-mono text-[11px]">
                            <span className="flex min-w-0 items-center gap-1.5 font-bold text-bea-text-strong">
                              {r.pinned && (
                                <Pin className="size-3 shrink-0 text-solar-orange" />
                              )}
                              <span className="truncate">{r.job_id}</span>
                            </span>
                            <span
                              title={r.status}
                              className={`size-2 shrink-0 rounded-full ${
                                r.status === "completed"
                                  ? "bg-bea-emerald"
                                  : r.status === "running"
                                  ? "bg-solar-orange animate-pulse"
                                  : "bg-solar-red"
                              }`}
                            />
                          </div>

                          <div className="mt-1 flex flex-wrap items-center justify-between gap-1 text-[11px] text-bea-text-secondary">
                            <span>{formatRelativeTime(r.started_at)}</span>
                            <div className="flex items-center gap-1.5">
                              {r.runs_requested && r.runs_requested > 1 && (
                                <span className="rounded bg-bea-surface-subtle px-1 py-0.5 font-mono text-[10px] font-semibold text-bea-text-strong">
                                  {r.runs_requested}x
                                </span>
                              )}
                              {typeof r.summary?.score_pct === "number" && (
                                <span className="font-mono font-semibold text-bea-text-strong tabular-nums">
                                  {r.summary.score_pct}%
                                </span>
                              )}
                            </div>
                          </div>

                          {(r.git_sha || r.case_ids_filter) && (
                            <div className="mt-1 flex flex-wrap items-center gap-1 text-[10px] text-bea-text-secondary">
                              {r.git_sha && (
                                <span className="rounded bg-bea-surface-subtle px-1 py-0.5 font-mono">
                                  {r.git_sha}
                                </span>
                              )}
                              {r.case_ids_filter && (
                                <span className="max-w-[140px] truncate rounded bg-bea-surface-subtle px-1 py-0.5 font-mono">
                                  {r.case_ids_filter}
                                </span>
                              )}
                            </div>
                          )}
                        </button>

                        <div className="mt-2 flex items-center justify-between gap-1 border-t border-bea-border/60 pt-1.5">
                          <button
                            type="button"
                            disabled={r.status === "running"}
                            onClick={() => {
                              onSelectJobId?.(
                                isViewingSnapshot ? "" : r.job_id
                              );
                              setLogsModalOpen(false);
                            }}
                            className={`inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-40 ${
                              isViewingSnapshot
                                ? "bg-bea-blue text-white"
                                : "text-bea-blue hover:bg-bea-blue/10"
                            }`}
                          >
                            <History className="size-3 shrink-0" />
                            <span>
                              {isViewingSnapshot ? "Viewing" : "View Snapshot"}
                            </span>
                          </button>

                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              disabled={isMutating}
                              onClick={() => void handleTogglePinRun(r)}
                              title={
                                r.pinned
                                  ? "Unpin run (allow auto-pruning)"
                                  : "Pin run (exempt from auto-pruning)"
                              }
                              aria-label={r.pinned ? "Unpin run" : "Pin run"}
                              className="btn btn-sm btn-icon btn-ghost h-6 min-h-0 w-6"
                            >
                              {r.pinned ? (
                                <PinOff className="size-3 shrink-0 text-solar-orange" />
                              ) : (
                                <Pin className="size-3 shrink-0 text-bea-text-secondary" />
                              )}
                            </button>
                            {r.status !== "running" && (
                              <button
                                type="button"
                                disabled={isMutating}
                                onClick={() => void handleDeleteRun(r)}
                                title="Delete historical run"
                                aria-label="Delete run"
                                className="btn btn-sm btn-icon btn-ghost h-6 min-h-0 w-6 text-bea-text-secondary hover:text-solar-red"
                              >
                                <Trash2 className="size-3 shrink-0" />
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Log Output */}
                <div className="col-span-2 flex min-h-0 flex-col bg-neutral-950 p-4 font-mono text-[11px] leading-5 text-neutral-100">
                  {loadingRunLogs ? (
                    <div className="py-8 text-center text-neutral-400">
                      Loading logs from SQLite DB...
                    </div>
                  ) : selectedHistoricalRun ? (
                    <div className="flex-1 overflow-auto">
                      {selectedHistoricalRun.lines.length > 0 ? (
                        selectedHistoricalRun.lines.map((ln, idx) => (
                          <div key={idx} className="whitespace-pre-wrap">
                            {ln}
                          </div>
                        ))
                      ) : (
                        <div className="text-neutral-400">
                          No logs recorded for{" "}
                          {selectedHistoricalRun.run.job_id}.
                        </div>
                      )}
                    </div>
                  ) : runningLogs.length > 0 ? (
                    <div className="flex-1 overflow-auto">
                      {runningLogs.map((ln, idx) => (
                        <div key={idx} className="whitespace-pre-wrap">
                          {ln}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="py-8 text-center text-neutral-400">
                      No active eval logs yet. Select a past run on the left or
                      start an Eval Run.
                    </div>
                  )}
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
                      className="input input-sm w-48 font-mono text-xs"
                    >
                      <option value="">Select base run...</option>
                      {(overview?.runs || [])
                        .filter((r) => r.status !== "running")
                        .map((r) => (
                          <option key={r.job_id} value={r.job_id}>
                            {r.job_id} ({r.runs_requested ?? 1}x ·{" "}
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
                      className="input input-sm w-48 font-mono text-xs"
                    >
                      <option value="">Select target run...</option>
                      {(overview?.runs || [])
                        .filter((r) => r.status !== "running")
                        .map((r) => (
                          <option key={r.job_id} value={r.job_id}>
                            {r.job_id} ({r.runs_requested ?? 1}x ·{" "}
                            {r.summary?.score_pct ?? "—"}%)
                          </option>
                        ))}
                    </select>
                  </div>

                  <button
                    type="button"
                    disabled={
                      compareLoading ||
                      !compareBaseJobId ||
                      !compareTargetJobId ||
                      compareBaseJobId === compareTargetJobId
                    }
                    onClick={() =>
                      void handleCompareRuns(
                        compareBaseJobId,
                        compareTargetJobId
                      )
                    }
                    className="btn btn-sm btn-solar"
                  >
                    <GitCompare className="size-3.5 shrink-0" />
                    <span>{compareLoading ? "Comparing..." : "Compare"}</span>
                  </button>
                </div>

                <div className="flex-1 space-y-4 overflow-y-auto p-5">
                  {compareError && (
                    <div className="alert border-solar-red/40 bg-bea-coral/20 text-xs text-bea-burgundy">
                      {compareError}
                    </div>
                  )}

                  {!compareResult ? (
                    <div className="card border-dashed p-6 text-center text-xs text-bea-text-secondary">
                      {(overview?.runs || []).filter(
                        (r) => r.status !== "running"
                      ).length < 2
                        ? "Run the eval suite at least twice to compare historical snapshots."
                        : "Select a Base and Target run above and click Compare to inspect regressions and improvements."}
                    </div>
                  ) : (
                    <>
                      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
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
                            {compareResult.base_run.summary?.score_pct ?? "—"}% →{" "}
                            {compareResult.target_run.summary?.score_pct ?? "—"}%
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

                      {compareResult.regressions.length > 0 && (
                        <div className="space-y-2">
                          <h4 className="text-xs font-bold tracking-wide text-solar-red uppercase">
                            Regressions ({compareResult.regressions.length})
                          </h4>
                          <div className="divide-y divide-bea-border rounded-xl border border-solar-red/30 bg-bea-card">
                            {compareResult.regressions.map((d) => (
                              <button
                                key={d.case_id}
                                type="button"
                                onClick={() => {
                                  setSelectedCaseId(d.case_id);
                                  setLogsModalOpen(false);
                                }}
                                className="flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-2.5 text-left text-xs hover:bg-bea-surface-subtle"
                              >
                                <span className="font-mono font-bold text-bea-text-strong">
                                  {d.case_id}
                                </span>
                                <span className="font-mono text-bea-text-secondary">
                                  {d.base_status || "PENDING"} (
                                  {d.base_score ?? "—"}) →{" "}
                                  <span className="font-bold text-solar-red">
                                    {d.target_status || "PENDING"} (
                                    {d.target_score ?? "—"})
                                  </span>
                                </span>
                              </button>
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
                              <button
                                key={d.case_id}
                                type="button"
                                onClick={() => {
                                  setSelectedCaseId(d.case_id);
                                  setLogsModalOpen(false);
                                }}
                                className="flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-2.5 text-left text-xs hover:bg-bea-surface-subtle"
                              >
                                <span className="font-mono font-bold text-bea-text-strong">
                                  {d.case_id}
                                </span>
                                <span className="font-mono text-bea-text-secondary">
                                  {d.base_status || "PENDING"} (
                                  {d.base_score ?? "—"}) →{" "}
                                  <span className="font-bold text-bea-teal">
                                    {d.target_status || "PENDING"} (
                                    {d.target_score ?? "—"})
                                  </span>
                                </span>
                              </button>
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
    </section>
  );
}
