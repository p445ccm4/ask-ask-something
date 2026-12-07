"use client";

import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  AlertTriangle,
  ArrowLeft,
  Bot,
  Check,
  CheckCircle2,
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
  Layers,
  Loader2,
  MessageSquareText,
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
  Save,
  Scale,
  Search,
  SlidersHorizontal,
  Sparkles,
  Square,
  Tag,
  Trash2,
  UnfoldVertical,
  User,
  X,
} from "lucide-react";
import { MessageList } from "@ag-workbench/components/MessageList";
import { ActiveJobsPopover } from "@/components/ActiveJobsPopover";
import { CaseEvalHistoryModal } from "@/components/CaseEvalHistoryModal";
import {
  EvalArtifactPreview,
  resolveArtifactWebUrl,
} from "@/components/EvalArtifactPreview";
import {
  CurrentSessionStreamButton,
  EvalLogViewer,
} from "@/components/EvalLogViewer";
import { ExpectationCommentCard } from "@/components/ExpectationCommentCard";
import { LatestRunSummaryPane } from "@/components/LatestRunSummaryPane";
import { LiveLogDrawer } from "@/components/LiveLogDrawer";
import { LiveRunBanner } from "@/components/LiveRunBanner";
import { TargetAgentComposer } from "@/components/TargetAgentComposer";
import { apiUrl } from "@/lib/basePath";
import {
  buildCaseExportJson,
  buildCaseTranscriptMarkdown,
  sanitizeFilenamePart,
  triggerTextFileDownload,
} from "@/lib/caseExport";
import {
  countDraftMissingExpectations,
  createDraftCase,
  filterDraftCases,
  mergeDraftTurnsForApi,
  removeTurnFromDraft,
  suggestPromoteCaseId,
  type DraftCaseRecord,
} from "@/lib/draftCases";
import { detectEndpointTarget } from "@/lib/endpointTarget";
import { readEvalActorName, writeEvalActorName } from "@/lib/evalActor";
import type { EvalLogStore } from "@/lib/evalLogStore";
import type { EvalRunStore } from "@/lib/evalRunStore";
import {
  formatRelativeTime,
  formatRunDateTime,
  formatRunTimeLabel,
} from "@/lib/evalFormat";
import {
  getTurnExpectation,
  turnsToChatMessages,
  type EvalTranscriptTurn,
} from "@/lib/evalTranscriptAdapter";
import {
  formatCaseProgressBadge,
  getLiveSummaryOrFallback,
  mergeLiveCaseDetail,
  mergeLiveCases,
  type LiveMergedEvalCaseSummary,
} from "@/lib/liveEvalMerge";
import type {
  ChatMessage,
  EnvName,
  EvalAttachment,
  EvalCaseDetail,
  EvalCaseSummary,
  EvalOverview,
  EvalRunCompareResult,
  EvalRunRecord,
  EvalTurnResult,
  PlaygroundChatSseEvent,
  PlaygroundJudgeResponse,
  PlaygroundPromoteResponse,
  PlaygroundTurn,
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
  evalLogStore: EvalLogStore;
  evalRunStore: EvalRunStore;
  isEvalRunning: boolean;
  isStartingRun?: boolean;
  onSelectSuite: (suiteId: string) => void;
  onSelectJobId?: (jobId: string) => void;
  onRefresh: () => void;
  onStartRun: (req: {
    suite_id?: string;
    case_ids?: string;
    turn?: number;
    runs?: number;
    source_job_id?: string;
    triggered_by?: string;
  }) => void;
  onCancelRun?: (jobId?: string) => void;
  onAskReference: (token: string) => void;
  onCasesLoaded?: (cases: EvalCaseSummary[]) => void;
  jumpToCaseRequest?: {
    caseId: string;
    jobId?: string;
    nonce: number;
  } | null;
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

function renderUserAttachmentsFooter(atts?: EvalAttachment[]) {
  if (!atts || atts.length === 0) return null;
  return (
    <div className="mt-2.5 flex flex-wrap gap-2 border-t border-white/25 pt-2">
      {atts.map((att, ai) => {
        const attUrl = resolveArtifactWebUrl(
          att.url ||
            (att.fixture_id ? `/api/eval/fixtures/${att.fixture_id}` : "")
        );
        const isImg = isImageEvalAttachment(att);
        return (
          <div
            key={`${att.fixture_id || att.name}-${ai}`}
            className="flex items-center gap-2 rounded border border-white/25 bg-black/15 px-2 py-1 text-xs text-white"
          >
            {isImg && attUrl ? (
              <a
                href={attUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="shrink-0"
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={attUrl}
                  alt={att.name}
                  className="size-8 rounded object-cover"
                />
              </a>
            ) : (
              <Paperclip className="size-3.5 shrink-0" aria-hidden="true" />
            )}
            {attUrl ? (
              <a
                href={attUrl}
                target="_blank"
                rel="noopener noreferrer"
                title={att.gcs_uri || att.name}
                className="max-w-[220px] truncate font-mono text-xs underline decoration-white/75 underline-offset-2 hover:decoration-white"
              >
                {att.name}
              </a>
            ) : (
              <span
                title={att.gcs_uri || att.path || att.name}
                className="max-w-[220px] truncate font-mono text-xs"
              >
                {att.name}
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}

function renderAssistantSourcesAndArtifactsFooter(
  rawResp?: EvalTurnResult["raw_response"]
) {
  const sources = rawResp?.sources;
  const hasSources = Boolean(sources && sources.length > 0);
  const hasMultimodalPreview = Boolean(
    rawResp?.artifacts?.length || rawResp?.verification_receipt
  );
  if (!hasSources && !hasMultimodalPreview) return null;
  return (
    <div className="space-y-2">
      {hasSources && (
        <div className="mt-2 min-w-0 border-t border-bea-border pt-2">
          <div className="mb-1.5 text-[11px] font-semibold tracking-wide text-bea-text-secondary uppercase">
            Retrieved Sources ({sources!.length})
          </div>
          <div className="flex min-w-0 flex-wrap gap-1.5">
            {sources!.map((src, sIdx) => (
              <span
                key={sIdx}
                title={src}
                className="tag tag-neutral max-w-full min-w-0 justify-start font-mono font-normal select-text"
              >
                <span className="min-w-0 truncate">{src}</span>
              </span>
            ))}
          </div>
        </div>
      )}
      {hasMultimodalPreview && <EvalArtifactPreview rawResponse={rawResp} />}
    </div>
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
  evalRunStore,
  isEvalRunning,
  isStartingRun = false,
  onSelectSuite,
  onSelectJobId,
  onRefresh,
  onStartRun,
  onCancelRun,
  onAskReference,
  onCasesLoaded,
  jumpToCaseRequest,
  onOpenCreateSuite,
  onOpenImportXlsx,
}: EvalDashboardProps) {
  const liveSnapshot = useSyncExternalStore(
    evalRunStore.subscribe,
    evalRunStore.getSnapshot,
    evalRunStore.getSnapshot
  );
  const [viewPriorDuringRun, setViewPriorDuringRun] = useState(false);
  const [liveDrawerOpen, setLiveDrawerOpen] = useState(false);

  const [actorName, setActorName] = useState("");
  useEffect(() => {
    setActorName(readEvalActorName());
  }, []);
  const handleActorNameChange = useCallback((next: string) => {
    setActorName(next);
    writeEvalActorName(next);
  }, []);

  useEffect(() => {
    setViewPriorDuringRun(false);
  }, [activeJobId]);

  const [selectedLatestInHistory, setSelectedLatestInHistory] = useState(false);

  const handleSelectLiveStream = useCallback(() => {
    setSelectedLatestInHistory(false);
    setSelectedHistoricalRun(null);
  }, []);
  // Dropdown & popover open states
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [runMenuOpen, setRunMenuOpen] = useState(false);
  const [sidebarFilterOpen, setSidebarFilterOpen] = useState(false);
  const [detailRunMenuOpen, setDetailRunMenuOpen] = useState(false);
  const [detailExportMenuOpen, setDetailExportMenuOpen] = useState(false);

  // Arbitrary N-run controls (never hardcoded to 5x)
  const [suiteRunCount, setSuiteRunCount] = useState<number>(1);
  const [caseRunCount, setCaseRunCount] = useState<number>(1);

  const exportMenuRef = useRef<HTMLDivElement | null>(null);
  const runMenuRef = useRef<HTMLDivElement | null>(null);
  const sidebarFilterRef = useRef<HTMLDivElement | null>(null);
  const detailRunMenuRef = useRef<HTMLDivElement | null>(null);
  const detailExportMenuRef = useRef<HTMLDivElement | null>(null);

  // Unsaved client-side Draft Cases (merged Add Eval Case + Live Chat)
  const [draftCases, setDraftCases] = useState<DraftCaseRecord[]>([]);
  const draftCasesRef = useRef<DraftCaseRecord[]>(draftCases);
  useEffect(() => {
    draftCasesRef.current = draftCases;
  }, [draftCases]);
  const draftAbortRefs = useRef<Record<string, AbortController>>({});

  const updateDraftById = useCallback(
    (draftId: string, updater: (prev: DraftCaseRecord) => DraftCaseRecord) => {
      setDraftCases((prev) =>
        prev.map((d) => (d.draftId === draftId ? updater(d) : d))
      );
    },
    []
  );

  // Sidebar & filter state
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [statusFilters, setStatusFilters] = useState<StatusValue[]>([]);
  const [turnFilter, setTurnFilter] = useState<TurnFilter>("ALL");
  const [sortBy, setSortBy] = useState<SortBy>("ORDER");
  const [caseSearch, setCaseSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");

  // Live follow-up chat drafts keyed by saved caseId
  const [savedCaseFollowUps, setSavedCaseFollowUps] = useState<
    Record<string, DraftCaseRecord>
  >({});
  const savedCaseFollowUpsRef = useRef<Record<string, DraftCaseRecord>>(
    savedCaseFollowUps
  );
  useEffect(() => {
    savedCaseFollowUpsRef.current = savedCaseFollowUps;
  }, [savedCaseFollowUps]);
  const followUpAbortRefs = useRef<Record<string, AbortController>>({});

  const updateFollowUpByCaseId = useCallback(
    (caseId: string, updater: (prev: DraftCaseRecord) => DraftCaseRecord) => {
      setSavedCaseFollowUps((prev) => {
        const current = prev[caseId];
        if (!current) return prev;
        return { ...prev, [caseId]: updater(current) };
      });
    },
    []
  );

  // Per-turn expectations state in Cases view
  const [expandedTurns, setExpandedTurns] = useState<Record<number, boolean>>(
    {}
  );
  const [judgeSummaryExpanded, setJudgeSummaryExpanded] = useState(false);
  const [caseDraftExpectations, setCaseDraftExpectations] = useState<
    Record<number, string>
  >({});
  const [caseSaveState, setCaseSaveState] = useState<
    Record<number, { saving: boolean; error: string | null }>
  >({});

  // Inline Tags editing (for saved case or active draft)
  const [editingCaseTags, setEditingCaseTags] = useState(false);
  const [caseTagsInput, setCaseTagsInput] = useState("");
  const [savingCaseTags, setSavingCaseTags] = useState(false);
  const [editingDraftTags, setEditingDraftTags] = useState(false);
  const [draftTagsInput, setDraftTagsInput] = useState("");

  // Inline user prompt editing & turn deletion
  const [editingPromptKey, setEditingPromptKey] = useState<string | null>(null);
  const [editingPromptText, setEditingPromptText] = useState("");
  const [savingPrompt, setSavingPrompt] = useState(false);
  const [promptError, setPromptError] = useState<string | null>(null);

  // Save/Promote modal for promoting an unsaved draft or saving a saved case variation to SQLite
  const [promoteModalOpen, setPromoteModalOpen] = useState(false);
  const [promotingDraftId, setPromotingDraftId] = useState<string>("");
  const [promotingSavedCaseId, setPromotingSavedCaseId] = useState<string>("");
  const [promoteCaseId, setPromoteCaseId] = useState("");
  const [promoteTagsInput, setPromoteTagsInput] = useState("");
  const [promoteOverwrite, setPromoteOverwrite] = useState(false);
  const [promotingCase, setPromotingCase] = useState(false);
  const [promoteError, setPromoteError] = useState<string | null>(null);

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

  const activeDraft = useMemo(
    () => draftCases.find((d) => d.draftId === selectedCaseId) || null,
    [draftCases, selectedCaseId]
  );

  // Case Eval History modal & refresh counter
  const [caseHistoryModalOpen, setCaseHistoryModalOpen] = useState(false);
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

  const activeSuite = overview?.active_suite || null;
  const resolvedSuiteId = activeSuite?.id || activeSuiteId || "";

  const suiteActiveJobs = useMemo(
    () =>
      (overview?.active_jobs || []).filter(
        (j) => !resolvedSuiteId || j.suite_id === resolvedSuiteId
      ),
    [overview?.active_jobs, resolvedSuiteId]
  );

  const runningJobId =
    activeJobId ||
    (liveSnapshot.status === "running" ? liveSnapshot.jobId : null);
  const liveJobMatchesSuite = Boolean(
    (isEvalRunning || liveSnapshot.status === "running") &&
      (!liveSnapshot.suiteId ||
        !resolvedSuiteId ||
        liveSnapshot.suiteId === resolvedSuiteId)
  );
  const isViewingLiveRun = Boolean(
    liveJobMatchesSuite &&
      (!selectedJobId || liveSnapshot.jobId === selectedJobId) &&
      !viewPriorDuringRun
  );
  const effectiveJobId =
    selectedJobId || (isViewingLiveRun && runningJobId ? runningJobId : "");
  const summary = getLiveSummaryOrFallback(
    liveSnapshot,
    overview?.summary,
    isViewingLiveRun
  );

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
  }, []);

  // Outside-click & Escape dismissal for all dropdowns/popovers
  useEffect(() => {
    const anyOpen =
      exportMenuOpen ||
      runMenuOpen ||
      sidebarFilterOpen ||
      detailRunMenuOpen ||
      detailExportMenuOpen;
    if (!anyOpen) return;

    const refs = [
      exportMenuRef,
      runMenuRef,
      sidebarFilterRef,
      detailRunMenuRef,
      detailExportMenuRef,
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

  useEffect(() => {
    if (!promoteModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !promotingCase) setPromoteModalOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [promoteModalOpen, promotingCase]);

  // Clear cases when overview clears
  useEffect(() => {
    if (!overview) {
      setCases([]);
      setCasesTotal(0);
      setCasesHasMore(false);
    }
  }, [overview]);

  // Reset selection & unsaved draft/follow-up cases when project/env/suite changes
  useEffect(() => {
    setSelectedCaseId("");
    setCaseDetail(null);
    setLegacyMessage(null);
    for (const ctrl of Object.values(draftAbortRefs.current)) {
      ctrl.abort();
    }
    draftAbortRefs.current = {};
    for (const ctrl of Object.values(followUpAbortRefs.current)) {
      ctrl.abort();
    }
    followUpAbortRefs.current = {};
    setDraftCases([]);
    setSavedCaseFollowUps({});
    setPromoteModalOpen(false);
    setPromotingDraftId("");
    setPromotingSavedCaseId("");
    setEditingCaseTags(false);
    setEditingDraftTags(false);
    setEditingPromptKey(null);
    setPromptError(null);
  }, [projectId, activeEnv, resolvedSuiteId]);

  // Abort all in-flight draft & follow-up streams on unmount
  useEffect(() => {
    const aborts = draftAbortRefs.current;
    const fAborts = followUpAbortRefs.current;
    return () => {
      for (const ctrl of Object.values(aborts)) {
        ctrl.abort();
      }
      for (const ctrl of Object.values(fAborts)) {
        ctrl.abort();
      }
    };
  }, []);

  // Reset per-turn expectations & inline edit state when selected case changes
  useEffect(() => {
    setExpandedTurns({});
    setJudgeSummaryExpanded(false);
    setCaseDraftExpectations({});
    setCaseSaveState({});
    setEditingCaseTags(false);
    setEditingDraftTags(false);
    setEditingPromptKey(null);
    setEditingPromptText("");
    setPromptError(null);
    setSelectedIterRun(null);
  }, [selectedCaseId]);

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
        if (effectiveJobId) params.set("job_id", effectiveJobId);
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
              if (curr && draftCasesRef.current.some((d) => d.draftId === curr)) {
                return curr;
              }
              if (curr && incoming.some((c) => c.id === curr)) return curr;
              return "";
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
      effectiveJobId,
      statusFilters,
      turnFilter,
      sortBy,
      debouncedSearch,
    ]
  );

  useEffect(() => {
    void fetchCasesPage(0, false);
  }, [fetchCasesPage, overviewVersion, caseDetailVersion]);

  useEffect(() => {
    onCasesLoaded?.(cases);
  }, [cases, onCasesLoaded]);

  const isDraftSelected = Boolean(activeDraft);

  // Fetch full case detail (skip for client-side unsaved drafts)
  useEffect(() => {
    if (!projectId || !resolvedSuiteId || !selectedCaseId || isDraftSelected) {
      setCaseDetail(null);
      setSelectedIterRun(null);
      setDetailError(null);
      setDetailLoading(false);
      return;
    }
    let active = true;
    setDetailLoading(true);
    setDetailError(null);
    const params = new URLSearchParams({ env: activeEnv });
    if (effectiveJobId) params.set("job_id", effectiveJobId);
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
        setSelectedIterRun((curr) => {
          if (curr !== null && iters.some((it) => it.run_index === curr)) {
            return curr;
          }
          if (iters.length > 0) {
            const firstFail = iters.find(
              (it) =>
                it.eval_review?.status === "FAIL" ||
                it.eval_review?.status === "PARTIAL"
            );
            return firstFail ? firstFail.run_index : iters[0].run_index;
          }
          return curr;
        });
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
    isDraftSelected,
    activeEnv,
    effectiveJobId,
    overviewVersion,
    caseDetailVersion,
  ]);

  // Debounced detail refresh when the currently inspected case finishes an iteration during a live run
  useEffect(() => {
    if (
      !isViewingLiveRun ||
      !selectedCaseId ||
      !liveSnapshot.lastCompletedCase
    ) {
      return;
    }
    if (
      liveSnapshot.lastCompletedCase.caseId.toLowerCase() !==
      selectedCaseId.toLowerCase()
    ) {
      return;
    }
    const t = setTimeout(() => {
      setCaseDetailVersion((v) => v + 1);
    }, 120);
    return () => clearTimeout(t);
  }, [isViewingLiveRun, selectedCaseId, liveSnapshot.lastCompletedCase]);

  const handleLoadHistoricalRun = async (run: EvalRunRecord) => {
    setSelectedLatestInHistory(false);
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

  const lastHandledJumpNonceRef = useRef(0);
  useEffect(() => {
    if (!jumpToCaseRequest || jumpToCaseRequest.nonce <= 0) return;
    if (jumpToCaseRequest.nonce === lastHandledJumpNonceRef.current) return;
    lastHandledJumpNonceRef.current = jumpToCaseRequest.nonce;
    jumpToCaseSnapshot(
      jumpToCaseRequest.caseId,
      jumpToCaseRequest.jobId !== undefined
        ? jumpToCaseRequest.jobId
        : selectedJobId
    );
  }, [jumpToCaseRequest, jumpToCaseSnapshot, selectedJobId]);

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

  const displayCases = useMemo(
    () => mergeLiveCases(cases, liveSnapshot, isViewingLiveRun),
    [cases, liveSnapshot, isViewingLiveRun]
  );

  const activeCaseSummary = useMemo<LiveMergedEvalCaseSummary | null>(() => {
    if (!selectedCaseId) return null;
    const fromPage = displayCases.find((c) => c.id === selectedCaseId);
    if (fromPage) return fromPage;
    if (!isViewingLiveRun && !selectedJobId) {
      return overview?.cases?.find((c) => c.id === selectedCaseId) || null;
    }
    return null;
  }, [selectedCaseId, displayCases, isViewingLiveRun, selectedJobId, overview?.cases]);

  const rawDisplayCaseDetail = useMemo(
    () =>
      selectedCaseId && caseDetail?.id === selectedCaseId ? caseDetail : null,
    [selectedCaseId, caseDetail]
  );

  const displayCaseDetail = useMemo(
    () => mergeLiveCaseDetail(rawDisplayCaseDetail, liveSnapshot, isViewingLiveRun),
    [rawDisplayCaseDetail, liveSnapshot, isViewingLiveRun]
  );

  const isCaseHeroActive = Boolean(selectedCaseId) && !activeDraft;

  const completedRunsCount = useMemo(
    () => (overview?.runs || []).filter((r) => r.status !== "running").length,
    [overview?.runs]
  );

  const triageCasesSource = useMemo(() => {
    if (isViewingLiveRun || selectedJobId) {
      return displayCases;
    }
    const ovCases = overview?.cases;
    if (ovCases && ovCases.length > 0) return ovCases;
    return displayCases;
  }, [isViewingLiveRun, selectedJobId, displayCases, overview?.cases]);

  const needsAttentionCases = useMemo(() => {
    const filtered = triageCasesSource.filter((c) => {
      const st = (c.status || "PENDING").toUpperCase();
      return st === "FAIL" || st === "PARTIAL";
    });
    return [...filtered].sort((a, b) => {
      const rank = (st?: string) => {
        const s = (st || "").toUpperCase();
        if (s === "FAIL") return 0;
        if (s === "PARTIAL") return 1;
        return 2;
      };
      const rDiff = rank(a.status) - rank(b.status);
      if (rDiff !== 0) return rDiff;
      const sA = typeof a.score === "number" ? a.score : 1;
      const sB = typeof b.score === "number" ? b.score : 1;
      if (sA !== sB) return sA - sB;
      return (a.sort_order ?? 0) - (b.sort_order ?? 0);
    });
  }, [triageCasesSource]);

  const activeIterations = useMemo(
    () => displayCaseDetail?.iterations ?? [],
    [displayCaseDetail]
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
    () => activeIteration?.turns ?? displayCaseDetail?.turns ?? [],
    [activeIteration, displayCaseDetail]
  );

  const activeFollowUp = useMemo(
    () =>
      displayCaseDetail
        ? savedCaseFollowUps[displayCaseDetail.id] || null
        : null,
    [displayCaseDetail, savedCaseFollowUps]
  );

  const combinedSavedTurns: EvalTranscriptTurn[] = useMemo(
    () => [...visibleTurns, ...(activeFollowUp?.turns || [])],
    [visibleTurns, activeFollowUp]
  );

  const anyExpectationExpanded = useMemo(
    () =>
      combinedSavedTurns.some((t, idx) =>
        idx < visibleTurns.length
          ? Boolean(expandedTurns[t.turn])
          : activeFollowUp?.expandedTurns[t.turn] ?? true
      ),
    [combinedSavedTurns, visibleTurns.length, expandedTurns, activeFollowUp]
  );

  const toggleTurnExpectation = useCallback((turnNum: number) => {
    setExpandedTurns((prev) => ({ ...prev, [turnNum]: !prev[turnNum] }));
  }, []);

  const toggleAllExpectations = useCallback(() => {
    const nextVal = !anyExpectationExpanded;
    const savedNext: Record<number, boolean> = {};
    for (const t of visibleTurns) savedNext[t.turn] = nextVal;
    setExpandedTurns(savedNext);
    if (displayCaseDetail && activeFollowUp) {
      const followNext: Record<number, boolean> = {};
      for (const ft of activeFollowUp.turns) followNext[ft.turn] = nextVal;
      updateFollowUpByCaseId(displayCaseDetail.id, (d) => ({
        ...d,
        expandedTurns: followNext,
      }));
    }
  }, [
    anyExpectationExpanded,
    visibleTurns,
    displayCaseDetail,
    activeFollowUp,
    updateFollowUpByCaseId,
  ]);

  const patchActiveCase = useCallback(
    async (
      caseId: string,
      payload: { turns?: Array<Record<string, unknown>>; tags?: string[] }
    ): Promise<EvalCaseDetail> => {
      const res = await fetch(
        apiUrl(
          `/api/projects/${encodeURIComponent(
            projectId
          )}/eval/suites/${encodeURIComponent(
            resolvedSuiteId
          )}/cases/${encodeURIComponent(caseId)}`
        ),
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        }
      );
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.detail || "Failed to update eval case");
      }
      if (data.case) {
        setCaseDetail(data.case as EvalCaseDetail);
      }
      onRefresh();
      return data.case as EvalCaseDetail;
    },
    [projectId, resolvedSuiteId, onRefresh]
  );

  const handleSaveCaseTurnExpectation = useCallback(
    async (turnNum: number) => {
      if (!projectId || !resolvedSuiteId || !displayCaseDetail || selectedJobId) {
        return;
      }
      const baseTurns = displayCaseDetail.turns || [];
      const targetIdx = baseTurns.findIndex((t) => t.turn === turnNum);
      if (targetIdx === -1) return;

      const updatedTurns = baseTurns.map((t) => ({
        turn: t.turn,
        question: t.question,
        expected: (
          caseDraftExpectations[t.turn] ?? getTurnExpectation(t)
        ).trim(),
        ...(t.attachments && t.attachments.length > 0
          ? { attachments: t.attachments }
          : {}),
      }));

      const targetPayload = updatedTurns[targetIdx];
      if (!targetPayload?.expected) {
        setCaseSaveState((prev) => ({
          ...prev,
          [turnNum]: {
            saving: false,
            error: "Expectation cannot be empty.",
          },
        }));
        return;
      }

      setCaseSaveState((prev) => ({
        ...prev,
        [turnNum]: { saving: true, error: null },
      }));

      try {
        await patchActiveCase(displayCaseDetail.id, { turns: updatedTurns });
        setCaseDraftExpectations({});
        setCaseSaveState((prev) => ({
          ...prev,
          [turnNum]: { saving: false, error: null },
        }));
      } catch (err) {
        setCaseSaveState((prev) => ({
          ...prev,
          [turnNum]: {
            saving: false,
            error: err instanceof Error ? err.message : String(err),
          },
        }));
      }
    },
    [
      projectId,
      resolvedSuiteId,
      displayCaseDetail,
      selectedJobId,
      caseDraftExpectations,
      patchActiveCase,
    ]
  );

  const handleSaveCaseTags = useCallback(async () => {
    if (!projectId || !resolvedSuiteId || !displayCaseDetail || selectedJobId) {
      return;
    }
    const tags = caseTagsInput
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    setSavingCaseTags(true);
    try {
      await patchActiveCase(displayCaseDetail.id, { tags });
      setEditingCaseTags(false);
    } catch (err) {
      setPromptError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingCaseTags(false);
    }
  }, [
    projectId,
    resolvedSuiteId,
    displayCaseDetail,
    selectedJobId,
    caseTagsInput,
    patchActiveCase,
  ]);

  const handleSaveCaseTurnPrompt = useCallback(
    async (turnNum: number) => {
      if (!projectId || !resolvedSuiteId || !displayCaseDetail || selectedJobId) {
        return;
      }
      const trimmed = editingPromptText.trim();
      if (!trimmed) {
        setPromptError("Prompt cannot be empty.");
        return;
      }
      const baseTurns = displayCaseDetail.turns || [];
      const updatedTurns = baseTurns.map((t) => ({
        turn: t.turn,
        question: t.turn === turnNum ? trimmed : t.question,
        expected: (caseDraftExpectations[t.turn] ?? getTurnExpectation(t)).trim(),
        ...(t.attachments && t.attachments.length > 0
          ? { attachments: t.attachments }
          : {}),
      }));
      setSavingPrompt(true);
      setPromptError(null);
      try {
        await patchActiveCase(displayCaseDetail.id, { turns: updatedTurns });
        setEditingPromptKey(null);
      } catch (err) {
        setPromptError(err instanceof Error ? err.message : String(err));
      } finally {
        setSavingPrompt(false);
      }
    },
    [
      projectId,
      resolvedSuiteId,
      displayCaseDetail,
      selectedJobId,
      editingPromptText,
      caseDraftExpectations,
      patchActiveCase,
    ]
  );

  const handleDeleteCaseTurn = useCallback(
    async (turnNum: number) => {
      if (!projectId || !resolvedSuiteId || !displayCaseDetail || selectedJobId) {
        return;
      }
      const baseTurns = displayCaseDetail.turns || [];
      if (baseTurns.length <= 1) return;
      const remainingTurns = baseTurns
        .filter((t) => t.turn !== turnNum)
        .map((t) => ({
          turn: t.turn,
          question: t.question,
          expected: (caseDraftExpectations[t.turn] ?? getTurnExpectation(t)).trim(),
          ...(t.attachments && t.attachments.length > 0
            ? { attachments: t.attachments }
            : {}),
        }));
      setSavingPrompt(true);
      setPromptError(null);
      try {
        await patchActiveCase(displayCaseDetail.id, { turns: remainingTurns });
        setCaseDraftExpectations({});
        setExpandedTurns({});
        setEditingPromptKey(null);
      } catch (err) {
        setPromptError(err instanceof Error ? err.message : String(err));
      } finally {
        setSavingPrompt(false);
      }
    },
    [
      projectId,
      resolvedSuiteId,
      displayCaseDetail,
      selectedJobId,
      caseDraftExpectations,
      patchActiveCase,
    ]
  );

  // Saved-case live follow-up handlers (TargetAgentComposer on saved cases)
  const handleSendFollowUpQuestion = useCallback(
    async (
      caseId: string,
      question: string,
      turnAttachments?: EvalAttachment[]
    ) => {
      if (!projectId || !resolvedSuiteId || !displayCaseDetail || selectedJobId) {
        return;
      }
      if (displayCaseDetail.id !== caseId) return;
      const baseTurns = displayCaseDetail.turns || [];
      const currentFollowUp = savedCaseFollowUpsRef.current[caseId];
      if (currentFollowUp?.streaming) return;

      const trimmed = question.trim();
      const atts =
        turnAttachments && turnAttachments.length > 0
          ? turnAttachments
          : undefined;
      if (!trimmed && !atts) return;

      const priorFollowUps = currentFollowUp?.turns || [];
      const turnNum = baseTurns.length + priorFollowUps.length + 1;
      const historyPayload = [
        ...baseTurns.map((t) => ({
          question: t.question,
          answer: t.raw_response?.text || "",
        })),
        ...priorFollowUps
          .filter((t) => Boolean(t.raw_response))
          .map((t) => ({
            question: t.question,
            answer: t.raw_response?.text || "",
          })),
      ];

      const displayQuestion =
        trimmed ||
        (atts ? `[Attached ${atts.map((a) => a.name).join(", ")}]` : "");

      const newTurn: PlaygroundTurn = {
        turn: turnNum,
        question: displayQuestion,
        expected: "",
        ...(atts ? { attachments: atts } : {}),
        raw_response: { text: "", sources: [], tool_events: [] },
        streaming: true,
      };

      setSavedCaseFollowUps((prev) => {
        const baseRecord: DraftCaseRecord = prev[caseId] || {
          ...createDraftCase([], []),
          draftId: caseId,
          tags: displayCaseDetail.tags || [],
        };
        return {
          ...prev,
          [caseId]: {
            ...baseRecord,
            error: null,
            review: null,
            streaming: true,
            turns: [...baseRecord.turns, newTurn],
            expandedTurns: { ...baseRecord.expandedTurns, [turnNum]: true },
          },
        };
      });

      const ctrl = new AbortController();
      followUpAbortRefs.current[caseId] = ctrl;

      try {
        const res = await fetch(
          apiUrl(
            `/api/projects/${encodeURIComponent(
              projectId
            )}/eval/suites/${encodeURIComponent(
              resolvedSuiteId
            )}/playground/chat`
          ),
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Accept: "text/event-stream",
            },
            body: JSON.stringify({
              env: activeEnv,
              session_id: currentFollowUp?.sessionId || null,
              user_id: currentFollowUp?.userId || null,
              question: trimmed,
              attachments: atts || [],
              history: historyPayload,
            }),
            signal: ctrl.signal,
          }
        );

        if (!res.ok || !res.body) {
          let errMsg = `HTTP ${res.status}`;
          try {
            const errJson = await res.json();
            if (errJson?.detail) errMsg = String(errJson.detail);
          } catch {
            // ignore non-json error body
          }
          throw new Error(errMsg);
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        const processLine = (rawLine: string) => {
          const line = rawLine.trim();
          if (!line || line.startsWith(":") || !line.startsWith("data:")) return;
          const jsonStr = line.slice(5).trim();
          if (!jsonStr || jsonStr === "[DONE]") return;
          let ev: PlaygroundChatSseEvent;
          try {
            ev = JSON.parse(jsonStr) as PlaygroundChatSseEvent;
          } catch {
            return;
          }

          if (ev.type === "session") {
            updateFollowUpByCaseId(caseId, (d) => ({
              ...d,
              sessionId: ev.session_id || d.sessionId,
              userId: ev.user_id || d.userId,
            }));
            return;
          }
          if (ev.type === "tool_event") {
            updateFollowUpByCaseId(caseId, (d) => ({
              ...d,
              turns: d.turns.map((t) =>
                t.turn === turnNum
                  ? {
                      ...t,
                      raw_response: {
                        ...t.raw_response,
                        tool_events: [
                          ...(t.raw_response?.tool_events || []),
                          ev.event,
                        ],
                      },
                    }
                  : t
              ),
            }));
            return;
          }
          if (ev.type === "sources") {
            updateFollowUpByCaseId(caseId, (d) => ({
              ...d,
              turns: d.turns.map((t) =>
                t.turn === turnNum
                  ? {
                      ...t,
                      raw_response: {
                        ...t.raw_response,
                        sources: ev.sources,
                      },
                    }
                  : t
              ),
            }));
            return;
          }
          if (ev.type === "delta") {
            updateFollowUpByCaseId(caseId, (d) => ({
              ...d,
              turns: d.turns.map((t) =>
                t.turn === turnNum
                  ? {
                      ...t,
                      raw_response: {
                        ...t.raw_response,
                        text: `${t.raw_response?.text || ""}${ev.text}`,
                      },
                    }
                  : t
              ),
            }));
            return;
          }
          if (ev.type === "done") {
            updateFollowUpByCaseId(caseId, (d) => ({
              ...d,
              sessionId: ev.session_id || d.sessionId,
              userId: ev.user_id || d.userId,
              turns: d.turns.map((t) =>
                t.turn === turnNum
                  ? {
                      ...t,
                      streaming: false,
                      error: ev.error || undefined,
                      raw_response: ev.raw_response || t.raw_response,
                    }
                  : t
              ),
            }));
            return;
          }
          if (ev.type === "error") {
            updateFollowUpByCaseId(caseId, (d) => ({
              ...d,
              turns: d.turns.map((t) =>
                t.turn === turnNum
                  ? {
                      ...t,
                      streaming: false,
                      error: ev.detail || "Agent stream error",
                    }
                  : t
              ),
            }));
          }
        };

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let nl = buffer.indexOf("\n");
          while (nl !== -1) {
            const line = buffer.slice(0, nl);
            buffer = buffer.slice(nl + 1);
            processLine(line);
            nl = buffer.indexOf("\n");
          }
        }
        if (buffer.trim()) processLine(buffer);
        updateFollowUpByCaseId(caseId, (d) => ({
          ...d,
          turns: d.turns.map((t) =>
            t.turn === turnNum && t.streaming ? { ...t, streaming: false } : t
          ),
        }));
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
          updateFollowUpByCaseId(caseId, (d) => ({
            ...d,
            turns: d.turns.map((t) =>
              t.turn === turnNum ? { ...t, streaming: false } : t
            ),
          }));
        } else {
          const msg = err instanceof Error ? err.message : String(err);
          updateFollowUpByCaseId(caseId, (d) => ({
            ...d,
            error: msg,
            turns: d.turns.map((t) =>
              t.turn === turnNum ? { ...t, streaming: false, error: msg } : t
            ),
          }));
        }
      } finally {
        delete followUpAbortRefs.current[caseId];
        updateFollowUpByCaseId(caseId, (d) => ({ ...d, streaming: false }));
      }
    },
    [
      projectId,
      resolvedSuiteId,
      displayCaseDetail,
      selectedJobId,
      activeEnv,
      updateFollowUpByCaseId,
    ]
  );

  const handleStopFollowUpStream = useCallback((caseId: string) => {
    followUpAbortRefs.current[caseId]?.abort();
  }, []);

  const handleResetFollowUpSession = useCallback(
    (caseId: string) => {
      followUpAbortRefs.current[caseId]?.abort();
      delete followUpAbortRefs.current[caseId];
      const followUp = savedCaseFollowUpsRef.current[caseId];
      if (followUp?.sessionId && projectId && resolvedSuiteId) {
        const params = new URLSearchParams({
          session_id: followUp.sessionId,
          env: activeEnv,
        });
        if (followUp.userId) params.set("user_id", followUp.userId);
        void fetch(
          apiUrl(
            `/api/projects/${encodeURIComponent(
              projectId
            )}/eval/suites/${encodeURIComponent(
              resolvedSuiteId
            )}/playground/session?${params.toString()}`
          ),
          { method: "DELETE" }
        ).catch(() => {});
      }
      setSavedCaseFollowUps((prev) => {
        const next = { ...prev };
        delete next[caseId];
        return next;
      });
    },
    [projectId, resolvedSuiteId, activeEnv]
  );

  const buildCombinedCaseAndFollowUpTurns = useCallback(
    (base: EvalCaseDetail, followUp: DraftCaseRecord) => {
      const savedApiTurns = (base.turns || []).map((t) => ({
        turn: t.turn,
        question: t.question,
        expected: (caseDraftExpectations[t.turn] ?? getTurnExpectation(t)).trim(),
        ...(t.attachments && t.attachments.length > 0
          ? { attachments: t.attachments }
          : {}),
        raw_response: t.raw_response,
        eval_review: t.eval_review,
      }));
      return [...savedApiTurns, ...mergeDraftTurnsForApi(followUp)];
    },
    [caseDraftExpectations]
  );

  const handleRunFollowUpJudge = useCallback(
    async (caseId: string) => {
      if (!projectId || !resolvedSuiteId || !displayCaseDetail) return;
      if (displayCaseDetail.id !== caseId) return;
      const followUp = savedCaseFollowUpsRef.current[caseId];
      if (
        !followUp ||
        followUp.streaming ||
        followUp.judging ||
        followUp.turns.length === 0 ||
        countDraftMissingExpectations(followUp) > 0 ||
        followUp.turns.some((t) => !t.raw_response)
      ) {
        return;
      }
      updateFollowUpByCaseId(caseId, (d) => ({
        ...d,
        judging: true,
        error: null,
      }));
      try {
        const allTurns = buildCombinedCaseAndFollowUpTurns(
          displayCaseDetail,
          followUp
        );
        const res = await fetch(
          apiUrl(
            `/api/projects/${encodeURIComponent(
              projectId
            )}/eval/suites/${encodeURIComponent(
              resolvedSuiteId
            )}/playground/judge`
          ),
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              env: activeEnv,
              case_id: caseId,
              turns: allTurns,
            }),
          }
        );
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.detail || "LLM-as-a-Judge evaluation failed");
        }
        const judged = data as PlaygroundJudgeResponse;
        updateFollowUpByCaseId(caseId, (d) => ({
          ...d,
          judging: false,
          review: judged.eval_review,
          turns: d.turns.map((t) => {
            const jt = judged.turns.find((item) => item.turn === t.turn);
            return jt
              ? {
                  ...t,
                  expected: jt.expected || t.expected,
                  eval_review: jt.eval_review,
                }
              : t;
          }),
        }));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        updateFollowUpByCaseId(caseId, (d) => ({
          ...d,
          judging: false,
          error: msg,
        }));
      }
    },
    [
      projectId,
      resolvedSuiteId,
      displayCaseDetail,
      activeEnv,
      updateFollowUpByCaseId,
      buildCombinedCaseAndFollowUpTurns,
    ]
  );

  const handleAppendFollowUpToCase = useCallback(
    async (caseId: string) => {
      if (!projectId || !resolvedSuiteId || !displayCaseDetail) return;
      if (displayCaseDetail.id !== caseId) return;
      const followUp = savedCaseFollowUpsRef.current[caseId];
      if (
        !followUp ||
        followUp.streaming ||
        followUp.judging ||
        followUp.turns.length === 0 ||
        countDraftMissingExpectations(followUp) > 0
      ) {
        return;
      }
      updateFollowUpByCaseId(caseId, (d) => ({
        ...d,
        judging: true,
        error: null,
      }));
      try {
        const allTurns = buildCombinedCaseAndFollowUpTurns(
          displayCaseDetail,
          followUp
        );
        const res = await fetch(
          apiUrl(
            `/api/projects/${encodeURIComponent(
              projectId
            )}/eval/suites/${encodeURIComponent(
              resolvedSuiteId
            )}/playground/promote`
          ),
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              env: activeEnv,
              case_id: caseId,
              tags: displayCaseDetail.tags || [],
              overwrite: true,
              eval_review: followUp.review || undefined,
              turns: allTurns,
            }),
          }
        );
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.detail || "Failed to append turns to case");
        }
        const saved = data as PlaygroundPromoteResponse;
        handleResetFollowUpSession(caseId);
        setCaseDetail(saved.case);
        setCaseDraftExpectations({});
        setCaseDetailVersion((v) => v + 1);
        onRefresh();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        updateFollowUpByCaseId(caseId, (d) => ({
          ...d,
          judging: false,
          error: msg,
        }));
      }
    },
    [
      projectId,
      resolvedSuiteId,
      displayCaseDetail,
      activeEnv,
      updateFollowUpByCaseId,
      buildCombinedCaseAndFollowUpTurns,
      handleResetFollowUpSession,
      onRefresh,
    ]
  );

  // Case Detail MessageList adapter (combined saved + live follow-up turns)
  const caseTranscript = useMemo(
    () => turnsToChatMessages<EvalTranscriptTurn>(combinedSavedTurns),
    [combinedSavedTurns]
  );

  const renderInlinePromptEditor = useCallback(
    (onSave: () => void | Promise<void>) => (
      <div
        onClick={(e) => e.stopPropagation()}
        className="mt-2.5 space-y-2 rounded-lg border border-white/30 bg-bea-card p-2.5 text-bea-text-strong shadow-xs"
      >
        <textarea
          rows={3}
          autoFocus
          value={editingPromptText}
          disabled={savingPrompt}
          onChange={(e) => {
            setEditingPromptText(e.target.value);
            if (promptError) setPromptError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              setEditingPromptKey(null);
              setPromptError(null);
            } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              void onSave();
            }
          }}
          placeholder="Edit user prompt..."
          className="textarea w-full px-2.5 py-1.5 text-xs leading-relaxed"
        />
        {promptError && (
          <div className="text-[11px] font-medium text-solar-red">
            {promptError}
          </div>
        )}
        <div className="flex items-center justify-end gap-1.5">
          <button
            type="button"
            disabled={savingPrompt}
            onClick={() => {
              setEditingPromptKey(null);
              setPromptError(null);
            }}
            className="btn btn-sm btn-secondary"
          >
            <X className="size-3 shrink-0" aria-hidden="true" />
            <span>Cancel</span>
          </button>
          <button
            type="button"
            disabled={savingPrompt || !editingPromptText.trim()}
            onClick={() => void onSave()}
            className="btn btn-sm btn-primary"
          >
            {savingPrompt ? (
              <Loader2
                className="size-3 shrink-0 animate-spin"
                aria-hidden="true"
              />
            ) : (
              <Check className="size-3 shrink-0" aria-hidden="true" />
            )}
            <span>{savingPrompt ? "Saving..." : "Save Prompt"}</span>
          </button>
        </div>
      </div>
    ),
    [editingPromptText, savingPrompt, promptError]
  );

  const renderCaseLeftAside = useCallback(
    (_msg: ChatMessage, idx: number) => {
      const meta = caseTranscript.metaByMsgIndex[idx];
      if (!meta || !displayCaseDetail) return null;
      const { turn, turnNumber, turnIndex } = meta;
      const isFollowUp = turnIndex >= visibleTurns.length;

      if (isFollowUp && activeFollowUp) {
        if (!(activeFollowUp.expandedTurns[turnNumber] ?? true)) return null;
        const pt = turn as PlaygroundTurn;
        const draftVal = activeFollowUp.draftExpectations[turnNumber] ?? pt.expected;
        const caseId = displayCaseDetail.id;
        return (
          <ExpectationCommentCard
            turnNumber={turnNumber}
            expectation={draftVal}
            editable={!pt.streaming && !activeFollowUp.judging}
            expanded={true}
            onToggleExpand={() =>
              updateFollowUpByCaseId(caseId, (d) => ({
                ...d,
                expandedTurns: {
                  ...d.expandedTurns,
                  [turnNumber]: !(d.expandedTurns[turnNumber] ?? true),
                },
              }))
            }
            onChangeExpectation={(val) =>
              updateFollowUpByCaseId(caseId, (d) => ({
                ...d,
                draftExpectations: {
                  ...d.draftExpectations,
                  [turnNumber]: val,
                },
              }))
            }
            review={pt.eval_review}
          />
        );
      }

      if (!expandedTurns[turnNumber]) return null;
      const savedTurn = turn as EvalTurnResult;
      const baseExpected = getTurnExpectation(savedTurn);
      const draftVal = caseDraftExpectations[turnNumber] ?? baseExpected;
      const saveInfo = caseSaveState[turnNumber];
      const canEditTurn = !selectedJobId && !isViewingLiveRun;
      return (
        <ExpectationCommentCard
          turnNumber={turnNumber}
          expectation={draftVal}
          originalExpectation={baseExpected}
          editable={canEditTurn}
          expanded={true}
          onToggleExpand={() => toggleTurnExpectation(turnNumber)}
          onChangeExpectation={
            canEditTurn
              ? (val) => {
                  setCaseDraftExpectations((prev) => ({
                    ...prev,
                    [turnNumber]: val,
                  }));
                  setCaseSaveState((prev) =>
                    prev[turnNumber]?.error
                      ? {
                          ...prev,
                          [turnNumber]: { saving: false, error: null },
                        }
                      : prev
                  );
                }
              : undefined
          }
          onSaveExpectation={
            canEditTurn
              ? () => void handleSaveCaseTurnExpectation(turnNumber)
              : undefined
          }
          saving={Boolean(saveInfo?.saving)}
          saveError={saveInfo?.error ?? null}
          review={savedTurn.eval_review}
        />
      );
    },
    [
      caseTranscript,
      displayCaseDetail,
      visibleTurns.length,
      activeFollowUp,
      updateFollowUpByCaseId,
      expandedTurns,
      caseDraftExpectations,
      caseSaveState,
      selectedJobId,
      isViewingLiveRun,
      toggleTurnExpectation,
      handleSaveCaseTurnExpectation,
    ]
  );

  const renderCaseFloatingActions = useCallback(
    (_msg: ChatMessage, idx: number) => {
      const meta = caseTranscript.metaByMsgIndex[idx];
      if (!meta || !displayCaseDetail) return null;
      const { turn, turnNumber, turnIndex } = meta;
      const isFollowUp = turnIndex >= visibleTurns.length;
      const isExpanded =
        isFollowUp && activeFollowUp
          ? activeFollowUp.expandedTurns[turnNumber] ?? true
          : Boolean(expandedTurns[turnNumber]);
      const baseExpected = getTurnExpectation(turn);
      const draftVal =
        isFollowUp && activeFollowUp
          ? activeFollowUp.draftExpectations[turnNumber] ?? baseExpected
          : caseDraftExpectations[turnNumber] ?? baseExpected;
      const isMissing = !draftVal.trim();
      const isDirty = isFollowUp ? false : draftVal !== baseExpected;
      const toneClass = isExpanded
        ? "border-solar-red/45 bg-bea-card text-solar-red opacity-100 hover:bg-bea-surface-subtle"
        : isMissing
        ? "border-solar-orange/70 bg-bea-card text-solar-orange opacity-100 hover:border-solar-orange hover:bg-solar-orange/10"
        : isDirty
        ? "border-solar-red/50 bg-bea-card text-solar-red opacity-100 hover:bg-solar-red/10"
        : "border-bea-border bg-bea-card text-bea-text-secondary opacity-0 hover:border-solar-red/40 hover:bg-bea-canvas hover:text-bea-text-strong group-hover/msg:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100";
      const label = isExpanded
        ? `Collapse Turn ${turnNumber} expectation`
        : isMissing
        ? `Turn ${turnNumber} missing expectation — click to add`
        : isDirty
        ? `Turn ${turnNumber} has unsaved expectation edits`
        : `Expand Turn ${turnNumber} expectation`;
      const caseId = displayCaseDetail.id;
      return (
        <button
          type="button"
          onClick={() => {
            if (isFollowUp && activeFollowUp) {
              updateFollowUpByCaseId(caseId, (d) => ({
                ...d,
                expandedTurns: {
                  ...d.expandedTurns,
                  [turnNumber]: !(d.expandedTurns[turnNumber] ?? true),
                },
              }));
            } else {
              toggleTurnExpectation(turnNumber);
            }
          }}
          aria-pressed={isExpanded}
          aria-label={label}
          title={label}
          className={`inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-lg border shadow-2xs transition ${toneClass}`}
        >
          <MessageSquareText className="size-3.5 shrink-0" aria-hidden="true" />
        </button>
      );
    },
    [
      caseTranscript,
      displayCaseDetail,
      visibleTurns.length,
      activeFollowUp,
      expandedTurns,
      caseDraftExpectations,
      toggleTurnExpectation,
      updateFollowUpByCaseId,
    ]
  );

  const renderCaseHeaderStart = useCallback(
    (msg: ChatMessage, idx: number) => {
      const meta = caseTranscript.metaByMsgIndex[idx];
      if (!meta) return null;
      const { turn, turnNumber, turnIndex } = meta;
      const isFollowUp = turnIndex >= visibleTurns.length;
      if (msg.role === "user") {
        return (
          <>
            <User className="size-3.5 shrink-0" aria-hidden="true" />
            <span>User · Turn {turnNumber}</span>
            {isFollowUp && (
              <span className="rounded bg-white/20 px-1.5 py-0 text-[10px] font-semibold">
                Follow-up
              </span>
            )}
          </>
        );
      }
      const trRev = turn.eval_review;
      const isTurnStreaming = "streaming" in turn && Boolean(turn.streaming);
      const st = (trRev?.status || (isFollowUp ? "" : "PENDING")).toUpperCase();
      const hasStatusTag = Boolean(st) && !(isTurnStreaming && st === "PENDING");
      const tagClass =
        st === "PASS"
          ? "tag-success"
          : st === "PARTIAL"
          ? "tag-warning"
          : st === "FAIL"
          ? "tag-danger"
          : "tag-neutral";
      return (
        <>
          <Bot
            className={`size-3.5 shrink-0 ${
              isTurnStreaming
                ? "animate-pulse text-solar-orange"
                : st === "PASS"
                ? "text-bea-emerald"
                : st === "PARTIAL"
                ? "text-solar-orange"
                : st === "FAIL"
                ? "text-solar-red"
                : "text-bea-text-secondary"
            }`}
            aria-hidden="true"
          />
          <span className="font-semibold text-bea-text-strong">
            Assistant · Turn {turnNumber}
          </span>
          {isTurnStreaming && (
            <span className="tag tag-warning py-0 text-[10px]">
              <span className="size-1.5 animate-pulse rounded-full bg-solar-orange" />
              <span>Streaming</span>
            </span>
          )}
          {hasStatusTag && (
            <span className={`tag py-0 text-[10px] ${tagClass}`}>
              {st}
              {typeof trRev?.score === "number" ? ` · ${trRev.score}` : ""}
            </span>
          )}
        </>
      );
    },
    [caseTranscript, visibleTurns.length]
  );

  const renderCaseHeaderActions = useCallback(
    (msg: ChatMessage, idx: number) => {
      if (msg.role !== "user") return null;
      const meta = caseTranscript.metaByMsgIndex[idx];
      if (!meta || !displayCaseDetail) return null;
      const { turn, turnNumber, turnIndex } = meta;
      const isFollowUp = turnIndex >= visibleTurns.length;
      const caseId = displayCaseDetail.id;
      const promptKey = isFollowUp
        ? `followup:${caseId}:${turnNumber}`
        : `case:${caseId}:${turnNumber}`;
      const canDeleteSavedTurn = visibleTurns.length > 1;
      const readOnlyCase = Boolean(selectedJobId || isViewingLiveRun);

      if (readOnlyCase && !isFollowUp) return null;

      return (
        <>
          {!readOnlyCase && (
            <>
              <button
                type="button"
                disabled={savingPrompt || Boolean(activeFollowUp?.streaming)}
                onClick={() => {
                  setEditingPromptKey(promptKey);
                  setEditingPromptText(turn.question || "");
                  setPromptError(null);
                }}
                title={`Edit Turn ${turnNumber} prompt`}
                aria-label={`Edit Turn ${turnNumber} prompt`}
                className="inline-flex min-h-[26px] items-center gap-1 rounded-md border border-white/25 bg-white/10 px-1.5 text-[11px] font-semibold text-white opacity-0 transition group-hover/msg:opacity-100 group-focus-within/msg:opacity-100 hover:bg-white/20 disabled:opacity-40 [@media(hover:none)]:opacity-100"
              >
                <Pencil className="size-3 shrink-0" aria-hidden="true" />
              </button>
              <button
                type="button"
                disabled={
                  savingPrompt ||
                  Boolean(activeFollowUp?.streaming) ||
                  (!isFollowUp && !canDeleteSavedTurn)
                }
                onClick={() => {
                  if (isFollowUp) {
                    const startTurn = visibleTurns.length + 1;
                    updateFollowUpByCaseId(caseId, (d) =>
                      removeTurnFromDraft(d, turnNumber, startTurn)
                    );
                    if (editingPromptKey === promptKey) {
                      setEditingPromptKey(null);
                    }
                  } else {
                    void handleDeleteCaseTurn(turnNumber);
                  }
                }}
                title={
                  !isFollowUp && !canDeleteSavedTurn
                    ? "Case must retain at least 1 turn"
                    : `Delete Turn ${turnNumber}`
                }
                aria-label={`Delete Turn ${turnNumber}`}
                className="inline-flex min-h-[26px] items-center gap-1 rounded-md border border-white/25 bg-white/10 px-1.5 text-[11px] font-semibold text-white opacity-0 transition group-hover/msg:opacity-100 group-focus-within/msg:opacity-100 hover:bg-white/20 disabled:opacity-40 [@media(hover:none)]:opacity-100"
              >
                <Trash2 className="size-3 shrink-0" aria-hidden="true" />
              </button>
            </>
          )}
          {!isFollowUp && overview?.has_config && (
            <button
              type="button"
              disabled={Boolean(isStartingRun)}
              onClick={() => {
                onStartRun({
                  suite_id: resolvedSuiteId,
                  case_ids: displayCaseDetail.id,
                  turn: turnNumber,
                  source_job_id: effectiveJobId || undefined,
                  triggered_by: actorName.trim() || undefined,
                });
              }}
              title={`Replay from Turn ${turnNumber}`}
              aria-label={`Replay from Turn ${turnNumber}`}
              className="inline-flex min-h-[26px] items-center gap-1 rounded-md border border-white/25 bg-white/10 px-2 text-[11px] font-semibold text-white opacity-0 transition group-hover/msg:opacity-100 group-focus-within/msg:opacity-100 hover:bg-white/20 disabled:opacity-40 [@media(hover:none)]:opacity-100"
            >
              <RotateCcw className="size-3 shrink-0" aria-hidden="true" />
              <span>Replay</span>
            </button>
          )}
        </>
      );
    },
    [
      caseTranscript,
      displayCaseDetail,
      visibleTurns.length,
      selectedJobId,
      isViewingLiveRun,
      savingPrompt,
      activeFollowUp?.streaming,
      editingPromptKey,
      overview?.has_config,
      isStartingRun,
      effectiveJobId,
      actorName,
      onStartRun,
      resolvedSuiteId,
      updateFollowUpByCaseId,
      handleDeleteCaseTurn,
    ]
  );

  const renderCaseFooter = useCallback(
    (msg: ChatMessage, idx: number) => {
      const meta = caseTranscript.metaByMsgIndex[idx];
      if (!meta || !displayCaseDetail) return null;
      const { turn, turnNumber, turnIndex } = meta;
      if (msg.role === "user") {
        const isFollowUp = turnIndex >= visibleTurns.length;
        const caseId = displayCaseDetail.id;
        const promptKey = isFollowUp
          ? `followup:${caseId}:${turnNumber}`
          : `case:${caseId}:${turnNumber}`;
        const isEditing = editingPromptKey === promptKey;
        const attsNode = renderUserAttachmentsFooter(turn.attachments);
        if (!isEditing) return attsNode;
        const editorNode = renderInlinePromptEditor(() => {
          if (isFollowUp) {
            const nextQ = editingPromptText.trim();
            if (!nextQ) {
              setPromptError("Prompt cannot be empty.");
              return;
            }
            updateFollowUpByCaseId(caseId, (d) => ({
              ...d,
              review: null,
              turns: d.turns.map((t) =>
                t.turn === turnNumber ? { ...t, question: nextQ } : t
              ),
            }));
            setEditingPromptKey(null);
            setPromptError(null);
          } else {
            return handleSaveCaseTurnPrompt(turnNumber);
          }
        });
        return (
          <>
            {editorNode}
            {attsNode}
          </>
        );
      }
      return renderAssistantSourcesAndArtifactsFooter(turn.raw_response);
    },
    [
      caseTranscript,
      displayCaseDetail,
      visibleTurns.length,
      editingPromptKey,
      editingPromptText,
      renderInlinePromptEditor,
      updateFollowUpByCaseId,
      handleSaveCaseTurnPrompt,
    ]
  );

  const getCaseBubbleClassName = useCallback(
    (msg: ChatMessage, idx: number) => {
      if (msg.role !== "assistant") return "";
      const meta = caseTranscript.metaByMsgIndex[idx];
      if (!meta) return "";
      const trRev = meta.turn.eval_review;
      const st = (trRev?.status || "").toUpperCase();
      if (st === "PASS" || st === "PARTIAL" || st === "FAIL") {
        return getBubbleToneClass(st);
      }
      return meta.turnIndex < visibleTurns.length
        ? getBubbleToneClass("PENDING")
        : "";
    },
    [caseTranscript, visibleTurns.length]
  );

  const activeEndpointLabel = useMemo(() => {
    const ep = activeSuite?.endpoint || "";
    if (!ep) return "";
    const epInfo = detectEndpointTarget(ep);
    const suiteCfg = (overview?.config || {}) as Record<string, unknown>;
    const epDisplayName = String(suiteCfg.display_name || "").trim();
    return epDisplayName
      ? `${epInfo.label} · ${epDisplayName}`
      : epInfo.targetKind === "vertex_agent_engine" ||
          epInfo.targetKind === "gemini_enterprise"
        ? epInfo.label
        : ep;
  }, [activeSuite?.endpoint, overview?.config]);

  const filteredDraftCases = useMemo(
    () => filterDraftCases(draftCases, debouncedSearch),
    [draftCases, debouncedSearch]
  );

  const activeDraftMissingCount = useMemo(
    () => (activeDraft ? countDraftMissingExpectations(activeDraft) : 0),
    [activeDraft]
  );

  const canJudgeActiveDraft = Boolean(
    activeDraft &&
      !activeDraft.streaming &&
      !activeDraft.judging &&
      activeDraft.turns.length > 0 &&
      activeDraftMissingCount === 0 &&
      !activeDraft.turns.some((t) => !t.raw_response)
  );

  const canPromoteActiveDraft = Boolean(
    activeDraft &&
      !activeDraft.streaming &&
      !activeDraft.judging &&
      activeDraft.turns.length > 0 &&
      activeDraftMissingCount === 0
  );

  const anyDraftExpectationExpanded = useMemo(
    () =>
      activeDraft
        ? activeDraft.turns.some((t) => activeDraft.expandedTurns[t.turn] ?? true)
        : false,
    [activeDraft]
  );

  const toggleAllDraftExpectations = useCallback(() => {
    if (!activeDraft || activeDraft.turns.length === 0) return;
    const nextExpanded: Record<number, boolean> = {};
    const targetVal = !anyDraftExpectationExpanded;
    for (const t of activeDraft.turns) {
      nextExpanded[t.turn] = targetVal;
    }
    updateDraftById(activeDraft.draftId, (d) => ({
      ...d,
      expandedTurns: nextExpanded,
    }));
  }, [activeDraft, anyDraftExpectationExpanded, updateDraftById]);

  const handleCreateDraftCase = useCallback(() => {
    closeAllMenus();
    if (!resolvedSuiteId) return;
    const nextDraft = createDraftCase(draftCasesRef.current, cases);
    setDraftCases((prev) => [nextDraft, ...prev]);
    setSelectedCaseId(nextDraft.draftId);
    setSidebarCollapsed(false);
  }, [closeAllMenus, resolvedSuiteId, cases]);

  const handleDiscardDraftCase = useCallback(
    (draftId: string) => {
      draftAbortRefs.current[draftId]?.abort();
      delete draftAbortRefs.current[draftId];
      const target = draftCasesRef.current.find((d) => d.draftId === draftId);
      if (target?.sessionId && projectId && resolvedSuiteId) {
        const params = new URLSearchParams({
          session_id: target.sessionId,
          env: activeEnv,
        });
        if (target.userId) params.set("user_id", target.userId);
        void fetch(
          apiUrl(
            `/api/projects/${encodeURIComponent(
              projectId
            )}/eval/suites/${encodeURIComponent(
              resolvedSuiteId
            )}/playground/session?${params.toString()}`
          ),
          { method: "DELETE" }
        ).catch(() => {});
      }
      const remaining = draftCasesRef.current.filter(
        (d) => d.draftId !== draftId
      );
      setDraftCases(remaining);
      if (promotingDraftId === draftId) {
        setPromoteModalOpen(false);
        setPromotingDraftId("");
      }
      if (selectedCaseId === draftId) {
        setSelectedCaseId(remaining[0]?.draftId || cases[0]?.id || "");
      }
    },
    [
      projectId,
      resolvedSuiteId,
      activeEnv,
      promotingDraftId,
      selectedCaseId,
      cases,
    ]
  );

  const handleSendDraftQuestion = useCallback(
    async (
      draftId: string,
      question: string,
      turnAttachments?: EvalAttachment[]
    ) => {
      const draft = draftCasesRef.current.find((d) => d.draftId === draftId);
      const trimmed = question.trim();
      const atts =
        turnAttachments && turnAttachments.length > 0
          ? turnAttachments
          : undefined;
      if (
        !projectId ||
        !resolvedSuiteId ||
        !draft ||
        draft.streaming ||
        (!trimmed && !atts)
      ) {
        return;
      }

      const priorTurns = draft.turns;
      const turnNum = priorTurns.length + 1;
      const historyPayload = priorTurns
        .filter((t) => Boolean(t.raw_response))
        .map((t) => ({
          question: t.question,
          answer: t.raw_response?.text || "",
        }));

      const displayQuestion =
        trimmed ||
        (atts ? `[Attached ${atts.map((a) => a.name).join(", ")}]` : "");

      const newTurn: PlaygroundTurn = {
        turn: turnNum,
        question: displayQuestion,
        expected: "",
        ...(atts ? { attachments: atts } : {}),
        raw_response: { text: "", sources: [], tool_events: [] },
        streaming: true,
      };

      updateDraftById(draftId, (d) => ({
        ...d,
        error: null,
        review: null,
        streaming: true,
        turns: [...d.turns, newTurn],
        expandedTurns: { ...d.expandedTurns, [turnNum]: true },
      }));

      const ctrl = new AbortController();
      draftAbortRefs.current[draftId] = ctrl;

      try {
        const res = await fetch(
          apiUrl(
            `/api/projects/${encodeURIComponent(
              projectId
            )}/eval/suites/${encodeURIComponent(
              resolvedSuiteId
            )}/playground/chat`
          ),
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Accept: "text/event-stream",
            },
            body: JSON.stringify({
              env: activeEnv,
              session_id: draft.sessionId,
              user_id: draft.userId,
              question: trimmed,
              attachments: atts || [],
              history: historyPayload,
            }),
            signal: ctrl.signal,
          }
        );

        if (!res.ok || !res.body) {
          let errMsg = `HTTP ${res.status}`;
          try {
            const errJson = await res.json();
            if (errJson?.detail) errMsg = String(errJson.detail);
          } catch {
            // ignore non-json error body
          }
          throw new Error(errMsg);
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        const processLine = (rawLine: string) => {
          const line = rawLine.trim();
          if (!line || line.startsWith(":") || !line.startsWith("data:")) return;
          const jsonStr = line.slice(5).trim();
          if (!jsonStr || jsonStr === "[DONE]") return;
          let ev: PlaygroundChatSseEvent;
          try {
            ev = JSON.parse(jsonStr) as PlaygroundChatSseEvent;
          } catch {
            return;
          }

          if (ev.type === "session") {
            updateDraftById(draftId, (d) => ({
              ...d,
              sessionId: ev.session_id || d.sessionId,
              userId: ev.user_id || d.userId,
            }));
            return;
          }
          if (ev.type === "tool_event") {
            updateDraftById(draftId, (d) => ({
              ...d,
              turns: d.turns.map((t) =>
                t.turn === turnNum
                  ? {
                      ...t,
                      raw_response: {
                        ...t.raw_response,
                        tool_events: [
                          ...(t.raw_response?.tool_events || []),
                          ev.event,
                        ],
                      },
                    }
                  : t
              ),
            }));
            return;
          }
          if (ev.type === "sources") {
            updateDraftById(draftId, (d) => ({
              ...d,
              turns: d.turns.map((t) =>
                t.turn === turnNum
                  ? {
                      ...t,
                      raw_response: {
                        ...t.raw_response,
                        sources: ev.sources,
                      },
                    }
                  : t
              ),
            }));
            return;
          }
          if (ev.type === "delta") {
            updateDraftById(draftId, (d) => ({
              ...d,
              turns: d.turns.map((t) =>
                t.turn === turnNum
                  ? {
                      ...t,
                      raw_response: {
                        ...t.raw_response,
                        text: `${t.raw_response?.text || ""}${ev.text}`,
                      },
                    }
                  : t
              ),
            }));
            return;
          }
          if (ev.type === "done") {
            updateDraftById(draftId, (d) => ({
              ...d,
              sessionId: ev.session_id || d.sessionId,
              userId: ev.user_id || d.userId,
              turns: d.turns.map((t) =>
                t.turn === turnNum
                  ? {
                      ...t,
                      streaming: false,
                      error: ev.error || undefined,
                      raw_response: ev.raw_response || t.raw_response,
                    }
                  : t
              ),
            }));
            return;
          }
          if (ev.type === "error") {
            updateDraftById(draftId, (d) => ({
              ...d,
              turns: d.turns.map((t) =>
                t.turn === turnNum
                  ? {
                      ...t,
                      streaming: false,
                      error: ev.detail || "Agent stream error",
                    }
                  : t
              ),
            }));
          }
        };

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let nl = buffer.indexOf("\n");
          while (nl !== -1) {
            const line = buffer.slice(0, nl);
            buffer = buffer.slice(nl + 1);
            processLine(line);
            nl = buffer.indexOf("\n");
          }
        }
        if (buffer.trim()) {
          processLine(buffer);
        }
        updateDraftById(draftId, (d) => ({
          ...d,
          turns: d.turns.map((t) =>
            t.turn === turnNum && t.streaming ? { ...t, streaming: false } : t
          ),
        }));
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
          updateDraftById(draftId, (d) => ({
            ...d,
            turns: d.turns.map((t) =>
              t.turn === turnNum ? { ...t, streaming: false } : t
            ),
          }));
        } else {
          const msg = err instanceof Error ? err.message : String(err);
          updateDraftById(draftId, (d) => ({
            ...d,
            error: msg,
            turns: d.turns.map((t) =>
              t.turn === turnNum ? { ...t, streaming: false, error: msg } : t
            ),
          }));
        }
      } finally {
        delete draftAbortRefs.current[draftId];
        updateDraftById(draftId, (d) => ({ ...d, streaming: false }));
      }
    },
    [projectId, resolvedSuiteId, activeEnv, updateDraftById]
  );

  const handleStopDraftStream = useCallback((draftId: string) => {
    draftAbortRefs.current[draftId]?.abort();
  }, []);

  const handleResetDraftSession = useCallback(
    (draftId: string) => {
      draftAbortRefs.current[draftId]?.abort();
      delete draftAbortRefs.current[draftId];
      const draft = draftCasesRef.current.find((d) => d.draftId === draftId);
      const sid = draft?.sessionId;
      const uid = draft?.userId;
      if (sid && projectId && resolvedSuiteId) {
        const params = new URLSearchParams({ session_id: sid, env: activeEnv });
        if (uid) params.set("user_id", uid);
        void fetch(
          apiUrl(
            `/api/projects/${encodeURIComponent(
              projectId
            )}/eval/suites/${encodeURIComponent(
              resolvedSuiteId
            )}/playground/session?${params.toString()}`
          ),
          { method: "DELETE" }
        ).catch(() => {});
      }
      updateDraftById(draftId, (d) => ({
        ...d,
        turns: [],
        draftExpectations: {},
        expandedTurns: {},
        pendingAttachments: [],
        sessionId: null,
        userId: null,
        streaming: false,
        judging: false,
        error: null,
        review: null,
      }));
    },
    [projectId, resolvedSuiteId, activeEnv, updateDraftById]
  );

  const handleRunDraftJudge = useCallback(
    async (draftId: string) => {
      const draft = draftCasesRef.current.find((d) => d.draftId === draftId);
      if (
        !projectId ||
        !resolvedSuiteId ||
        !draft ||
        draft.streaming ||
        draft.judging ||
        draft.turns.length === 0 ||
        countDraftMissingExpectations(draft) > 0 ||
        draft.turns.some((t) => !t.raw_response)
      ) {
        return;
      }

      updateDraftById(draftId, (d) => ({ ...d, judging: true, error: null }));

      try {
        const mergedTurns = mergeDraftTurnsForApi(draft);
        const res = await fetch(
          apiUrl(
            `/api/projects/${encodeURIComponent(
              projectId
            )}/eval/suites/${encodeURIComponent(
              resolvedSuiteId
            )}/playground/judge`
          ),
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              env: activeEnv,
              case_id: draftId,
              turns: mergedTurns,
            }),
          }
        );
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.detail || "LLM-as-a-Judge evaluation failed");
        }
        const judged = data as PlaygroundJudgeResponse;
        updateDraftById(draftId, (d) => ({
          ...d,
          judging: false,
          review: judged.eval_review,
          turns: d.turns.map((t) => {
            const jt = judged.turns.find((item) => item.turn === t.turn);
            return jt
              ? {
                  ...t,
                  expected: jt.expected || t.expected,
                  eval_review: jt.eval_review,
                }
              : t;
          }),
        }));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        updateDraftById(draftId, (d) => ({
          ...d,
          judging: false,
          error: msg,
        }));
      }
    },
    [projectId, resolvedSuiteId, activeEnv, updateDraftById]
  );

  const openPromoteModalForDraft = useCallback(
    (draftId: string) => {
      const targetDraft = draftCasesRef.current.find(
        (d) => d.draftId === draftId
      );
      setPromotingSavedCaseId("");
      setPromotingDraftId(draftId);
      setPromoteCaseId(suggestPromoteCaseId(cases));
      setPromoteTagsInput(
        targetDraft && targetDraft.tags.length > 0
          ? targetDraft.tags.join(", ")
          : "playground"
      );
      setPromoteOverwrite(false);
      setPromoteError(null);
      setPromoteModalOpen(true);
    },
    [cases]
  );

  const openSaveVariationModal = useCallback(
    (caseId: string) => {
      const taken = new Set(cases.map((c) => c.id.toUpperCase()));
      let suffix = 2;
      while (taken.has(`${caseId.toUpperCase()}-V${suffix}`)) {
        suffix += 1;
      }
      setPromotingDraftId("");
      setPromotingSavedCaseId(caseId);
      setPromoteCaseId(`${caseId}-v${suffix}`);
      setPromoteTagsInput((displayCaseDetail?.tags || []).join(", "));
      setPromoteOverwrite(false);
      setPromoteError(null);
      setPromoteModalOpen(true);
    },
    [cases, displayCaseDetail?.tags]
  );

  const promotingDraft = useMemo(
    () => draftCases.find((d) => d.draftId === promotingDraftId) || null,
    [draftCases, promotingDraftId]
  );

  const promotingFollowUp = useMemo(
    () =>
      promotingSavedCaseId
        ? savedCaseFollowUps[promotingSavedCaseId] || null
        : null,
    [promotingSavedCaseId, savedCaseFollowUps]
  );

  const handlePromoteDraftCase = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      if (!projectId || !resolvedSuiteId) return;

      const cid = promoteCaseId.trim();
      if (!cid) {
        setPromoteError("Case ID is required.");
        return;
      }

      const tags = promoteTagsInput
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);

      if (promotingSavedCaseId) {
        const followUp = savedCaseFollowUpsRef.current[promotingSavedCaseId];
        if (
          !displayCaseDetail ||
          displayCaseDetail.id !== promotingSavedCaseId ||
          !followUp ||
          followUp.streaming ||
          followUp.judging ||
          followUp.turns.length === 0 ||
          countDraftMissingExpectations(followUp) > 0
        ) {
          return;
        }
        setPromotingCase(true);
        setPromoteError(null);
        try {
          const allTurns = buildCombinedCaseAndFollowUpTurns(
            displayCaseDetail,
            followUp
          );
          const res = await fetch(
            apiUrl(
              `/api/projects/${encodeURIComponent(
                projectId
              )}/eval/suites/${encodeURIComponent(
                resolvedSuiteId
              )}/playground/promote`
            ),
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                env: activeEnv,
                case_id: cid,
                tags,
                overwrite: promoteOverwrite,
                eval_review: followUp.review || undefined,
                turns: allTurns,
              }),
            }
          );
          const data = await res.json();
          if (!res.ok) {
            throw new Error(data.detail || "Failed to save case variation");
          }
          const saved = data as PlaygroundPromoteResponse;
          handleResetFollowUpSession(promotingSavedCaseId);
          setPromoteModalOpen(false);
          setPromotingSavedCaseId("");
          pendingJumpCaseIdRef.current = saved.case.id;
          setSelectedCaseId(saved.case.id);
          if (selectedJobId) {
            onSelectJobId?.("");
          }
          setCaseDetailVersion((v) => v + 1);
          onRefresh();
        } catch (err) {
          setPromoteError(err instanceof Error ? err.message : String(err));
        } finally {
          setPromotingCase(false);
        }
        return;
      }

      const draft = draftCasesRef.current.find(
        (d) => d.draftId === promotingDraftId
      );
      if (
        !draft ||
        draft.streaming ||
        draft.judging ||
        draft.turns.length === 0 ||
        countDraftMissingExpectations(draft) > 0
      ) {
        return;
      }
      setPromotingCase(true);
      setPromoteError(null);
      try {
        const mergedTurns = mergeDraftTurnsForApi(draft);
        const res = await fetch(
          apiUrl(
            `/api/projects/${encodeURIComponent(
              projectId
            )}/eval/suites/${encodeURIComponent(
              resolvedSuiteId
            )}/playground/promote`
          ),
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              env: activeEnv,
              case_id: cid,
              tags,
              overwrite: promoteOverwrite,
              eval_review: draft.review || undefined,
              turns: mergedTurns,
            }),
          }
        );
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.detail || "Failed to save case");
        }
        const saved = data as PlaygroundPromoteResponse;
        draftAbortRefs.current[draft.draftId]?.abort();
        delete draftAbortRefs.current[draft.draftId];
        setPromoteModalOpen(false);
        setPromotingDraftId("");
        setDraftCases((prev) =>
          prev.filter((item) => item.draftId !== draft.draftId)
        );
        pendingJumpCaseIdRef.current = saved.case.id;
        setSelectedCaseId(saved.case.id);
        if (selectedJobId) {
          onSelectJobId?.("");
        }
        setCaseDetailVersion((v) => v + 1);
        onRefresh();
      } catch (err) {
        setPromoteError(err instanceof Error ? err.message : String(err));
      } finally {
        setPromotingCase(false);
      }
    },
    [
      promotingDraftId,
      promotingSavedCaseId,
      displayCaseDetail,
      projectId,
      resolvedSuiteId,
      promoteCaseId,
      promoteTagsInput,
      promoteOverwrite,
      activeEnv,
      selectedJobId,
      buildCombinedCaseAndFollowUpTurns,
      handleResetFollowUpSession,
      onSelectJobId,
      onRefresh,
    ]
  );

  // Active Draft MessageList adapter & stable callbacks
  const activeDraftTurns = activeDraft?.turns;
  const activeDraftTranscript = useMemo(
    () => turnsToChatMessages<PlaygroundTurn>(activeDraftTurns || []),
    [activeDraftTurns]
  );

  const renderDraftLeftAside = useCallback(
    (_msg: ChatMessage, idx: number) => {
      if (!activeDraft) return null;
      const meta = activeDraftTranscript.metaByMsgIndex[idx];
      if (!meta || !(activeDraft.expandedTurns[meta.turnNumber] ?? true)) {
        return null;
      }
      const { turn, turnNumber } = meta;
      const draftVal =
        activeDraft.draftExpectations[turnNumber] ?? turn.expected;
      const draftId = activeDraft.draftId;
      return (
        <ExpectationCommentCard
          turnNumber={turnNumber}
          expectation={draftVal}
          editable={!turn.streaming && !activeDraft.judging}
          expanded={true}
          onToggleExpand={() =>
            updateDraftById(draftId, (d) => ({
              ...d,
              expandedTurns: {
                ...d.expandedTurns,
                [turnNumber]: !(d.expandedTurns[turnNumber] ?? true),
              },
            }))
          }
          onChangeExpectation={(val) =>
            updateDraftById(draftId, (d) => ({
              ...d,
              draftExpectations: {
                ...d.draftExpectations,
                [turnNumber]: val,
              },
            }))
          }
          review={turn.eval_review}
        />
      );
    },
    [activeDraft, activeDraftTranscript, updateDraftById]
  );

  const renderDraftFloatingActions = useCallback(
    (_msg: ChatMessage, idx: number) => {
      if (!activeDraft) return null;
      const meta = activeDraftTranscript.metaByMsgIndex[idx];
      if (!meta) return null;
      const { turn, turnNumber } = meta;
      const isExpanded = activeDraft.expandedTurns[turnNumber] ?? true;
      const draftVal =
        activeDraft.draftExpectations[turnNumber] ?? turn.expected;
      const isMissing = !draftVal.trim();
      const toneClass = isExpanded
        ? "border-solar-red/45 bg-bea-card text-solar-red opacity-100 hover:bg-bea-surface-subtle"
        : isMissing
        ? "border-solar-orange/70 bg-bea-card text-solar-orange opacity-100 hover:border-solar-orange hover:bg-solar-orange/10"
        : "border-bea-border bg-bea-card text-bea-text-secondary opacity-0 hover:border-solar-red/40 hover:bg-bea-canvas hover:text-bea-text-strong group-hover/msg:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100";
      const label = isExpanded
        ? `Collapse Turn ${turnNumber} expectation`
        : isMissing
        ? `Turn ${turnNumber} missing expectation — click to add`
        : `Expand Turn ${turnNumber} expectation`;
      const draftId = activeDraft.draftId;
      return (
        <button
          type="button"
          onClick={() =>
            updateDraftById(draftId, (d) => ({
              ...d,
              expandedTurns: {
                ...d.expandedTurns,
                [turnNumber]: !(d.expandedTurns[turnNumber] ?? true),
              },
            }))
          }
          aria-pressed={isExpanded}
          aria-label={label}
          title={label}
          className={`inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-lg border shadow-2xs transition ${toneClass}`}
        >
          <MessageSquareText className="size-3.5 shrink-0" aria-hidden="true" />
        </button>
      );
    },
    [activeDraft, activeDraftTranscript, updateDraftById]
  );

  const renderDraftHeaderStart = useCallback(
    (msg: ChatMessage, idx: number) => {
      const meta = activeDraftTranscript.metaByMsgIndex[idx];
      if (!meta) return null;
      const { turn, turnNumber } = meta;
      if (msg.role === "user") {
        return (
          <>
            <User className="size-3.5 shrink-0" aria-hidden="true" />
            <span>User · Turn {turnNumber}</span>
          </>
        );
      }
      const trRev = turn.eval_review;
      const st = (trRev?.status || "").toUpperCase();
      const hasEvalStatus =
        st === "PASS" || st === "PARTIAL" || st === "FAIL";
      const tagClass =
        st === "PASS"
          ? "tag-success"
          : st === "PARTIAL"
          ? "tag-warning"
          : "tag-danger";
      return (
        <>
          <Bot
            className={`size-3.5 shrink-0 ${
              st === "PASS"
                ? "text-bea-emerald"
                : st === "PARTIAL"
                ? "text-solar-orange"
                : "text-solar-red"
            }`}
            aria-hidden="true"
          />
          <span className="font-semibold text-bea-text-strong">
            Assistant · Turn {turnNumber}
          </span>
          {hasEvalStatus && (
            <span className={`tag py-0 text-[10px] ${tagClass}`}>
              {st}
              {typeof trRev?.score === "number" ? ` · ${trRev.score}` : ""}
            </span>
          )}
        </>
      );
    },
    [activeDraftTranscript]
  );

  const renderDraftHeaderActions = useCallback(
    (msg: ChatMessage, idx: number) => {
      if (msg.role !== "user" || !activeDraft) return null;
      const meta = activeDraftTranscript.metaByMsgIndex[idx];
      if (!meta) return null;
      const { turn, turnNumber } = meta;
      const draftId = activeDraft.draftId;
      const promptKey = `draft:${draftId}:${turnNumber}`;
      return (
        <>
          <button
            type="button"
            disabled={activeDraft.streaming || activeDraft.judging}
            onClick={() => {
              setEditingPromptKey(promptKey);
              setEditingPromptText(turn.question || "");
              setPromptError(null);
            }}
            title={`Edit Turn ${turnNumber} prompt`}
            aria-label={`Edit Turn ${turnNumber} prompt`}
            className="inline-flex min-h-[26px] items-center gap-1 rounded-md border border-white/25 bg-white/10 px-1.5 text-[11px] font-semibold text-white opacity-0 transition group-hover/msg:opacity-100 group-focus-within/msg:opacity-100 hover:bg-white/20 disabled:opacity-40 [@media(hover:none)]:opacity-100"
          >
            <Pencil className="size-3 shrink-0" aria-hidden="true" />
          </button>
          <button
            type="button"
            disabled={activeDraft.streaming || activeDraft.judging}
            onClick={() => {
              updateDraftById(draftId, (d) =>
                removeTurnFromDraft(d, turnNumber, 1)
              );
              if (editingPromptKey === promptKey) {
                setEditingPromptKey(null);
                setPromptError(null);
              }
            }}
            title={`Delete Turn ${turnNumber}`}
            aria-label={`Delete Turn ${turnNumber}`}
            className="inline-flex min-h-[26px] items-center gap-1 rounded-md border border-white/25 bg-white/10 px-1.5 text-[11px] font-semibold text-white opacity-0 transition group-hover/msg:opacity-100 group-focus-within/msg:opacity-100 hover:bg-white/20 disabled:opacity-40 [@media(hover:none)]:opacity-100"
          >
            <Trash2 className="size-3 shrink-0" aria-hidden="true" />
          </button>
        </>
      );
    },
    [activeDraft, activeDraftTranscript, editingPromptKey, updateDraftById]
  );

  const renderDraftFooter = useCallback(
    (msg: ChatMessage, idx: number) => {
      if (!activeDraft) return null;
      const meta = activeDraftTranscript.metaByMsgIndex[idx];
      if (!meta) return null;
      const { turn, turnNumber } = meta;
      if (msg.role === "user") {
        const draftId = activeDraft.draftId;
        const promptKey = `draft:${draftId}:${turnNumber}`;
        const isEditing = editingPromptKey === promptKey;
        const attsNode = renderUserAttachmentsFooter(turn.attachments);
        if (!isEditing) return attsNode;
        const editorNode = renderInlinePromptEditor(() => {
          const nextQ = editingPromptText.trim();
          if (!nextQ) {
            setPromptError("Prompt cannot be empty.");
            return;
          }
          updateDraftById(draftId, (d) => ({
            ...d,
            review: null,
            turns: d.turns.map((t) =>
              t.turn === turnNumber ? { ...t, question: nextQ } : t
            ),
          }));
          setEditingPromptKey(null);
          setPromptError(null);
        });
        return (
          <>
            {editorNode}
            {attsNode}
          </>
        );
      }
      return renderAssistantSourcesAndArtifactsFooter(turn.raw_response);
    },
    [
      activeDraft,
      activeDraftTranscript,
      editingPromptKey,
      editingPromptText,
      renderInlinePromptEditor,
      updateDraftById,
    ]
  );

  const getDraftBubbleClassName = useCallback(
    (msg: ChatMessage, idx: number) => {
      if (msg.role !== "assistant") return "";
      const meta = activeDraftTranscript.metaByMsgIndex[idx];
      if (!meta) return "";
      const st = (meta.turn.eval_review?.status || "").toUpperCase();
      if (st === "PASS" || st === "PARTIAL" || st === "FAIL") {
        return getBubbleToneClass(st);
      }
      return "";
    },
    [activeDraftTranscript]
  );

  const renderDraftEmptyState = useCallback(
    () => (
      <div className="flex h-full flex-col items-center justify-center p-4 text-center">
        <div className="card max-w-lg space-y-3 border-dashed p-6">
          <div className="ag-white-on-solar mx-auto flex size-11 items-center justify-center rounded-xl shadow-xs">
            <Bot className="size-5 shrink-0" aria-hidden="true" />
          </div>
          <h3 className="text-section-title">
            {activeDraft?.draftId || "New Draft"} · Live Agent Session
          </h3>
          <p className="text-muted text-xs leading-relaxed">
            Chat live with{" "}
            <span className="font-semibold text-bea-text-strong">
              {activeSuite?.name || "this Eval Suite"}
            </span>{" "}
            ({activeEnv.toUpperCase()}). Write each turn&apos;s Expected Answer
            &amp; Behavior in the left margin card, run LLM-as-a-Judge, and
            click Save in the header to add it to Eval Cases.
          </p>
        </div>
      </div>
    ),
    [activeDraft?.draftId, activeSuite?.name, activeEnv]
  );

  const caseStatus = (
    displayCaseDetail?.eval_review?.status ||
    activeCaseSummary?.status ||
    "PENDING"
  ).toUpperCase();
  const caseScoreRaw =
    typeof displayCaseDetail?.eval_review?.score === "number"
      ? displayCaseDetail.eval_review.score
      : typeof activeCaseSummary?.score === "number"
      ? activeCaseSummary.score
      : undefined;
  const caseScorePct =
    typeof caseScoreRaw === "number" ? Math.round(caseScoreRaw * 100) : null;
  const caseTurnCount =
    displayCaseDetail?.turn_count ?? activeCaseSummary?.turn_count ?? 0;
  const caseUpdatedAt =
    displayCaseDetail?.updated_at ?? activeCaseSummary?.updated_at ?? null;
  const caseRunsCount =
    displayCaseDetail?.runs_count ?? activeCaseSummary?.runs_count ?? 0;
  const caseRunPassCount =
    displayCaseDetail?.run_pass_count ?? activeCaseSummary?.run_pass_count ?? 0;
  const caseIsFlaky =
    displayCaseDetail?.is_flaky ?? activeCaseSummary?.is_flaky ?? false;

  const triggerExportDownload = (type: "csv" | "xlsx") => {
    if (!projectId || !resolvedSuiteId) return;
    const params = new URLSearchParams({ env: activeEnv });
    const effectiveJob = effectiveJobId || summary?.job_id || "";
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
    if (!displayCaseDetail || !projectId || !resolvedSuiteId) return;
    const effectiveJob =
      effectiveJobId || displayCaseDetail.job_id || summary?.job_id || "";
    const suiteSlug = sanitizeFilenamePart(resolvedSuiteId, "suite");
    const caseSlug = sanitizeFilenamePart(displayCaseDetail.id, "case");
    const iterSuffix =
      activeIteration && activeIterations.length > 1
        ? `_R${activeIteration.run_index}`
        : "";

    if (format === "csv") {
      const params = new URLSearchParams({
        env: activeEnv,
        case_id: displayCaseDetail.id,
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
      evalReview: activeIteration?.eval_review ?? displayCaseDetail.eval_review,
    };

    if (format === "md") {
      const md = buildCaseTranscriptMarkdown(displayCaseDetail, exportOptions);
      triggerTextFileDownload(
        md,
        `${suiteSlug}_${caseSlug}${iterSuffix}_transcript.md`,
        "text/markdown;charset=utf-8"
      );
      return;
    }

    const json = buildCaseExportJson(displayCaseDetail, exportOptions);
    triggerTextFileDownload(
      json,
      `${suiteSlug}_${caseSlug}${iterSuffix}.json`,
      "application/json;charset=utf-8"
    );
  };

  return (
    <section className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* LIVE EVAL RUN BANNER & COLLAPSIBLE LOG DRAWER */}
      <LiveRunBanner
        evalRunStore={evalRunStore}
        resolvedSuiteId={resolvedSuiteId}
        selectedJobId={selectedJobId}
        viewPriorDuringRun={viewPriorDuringRun}
        onToggleViewPrior={() => setViewPriorDuringRun((prev) => !prev)}
        onReturnToLatest={() => onSelectJobId?.("")}
        liveDrawerOpen={liveDrawerOpen}
        onToggleLiveDrawer={() => setLiveDrawerOpen((prev) => !prev)}
        onCancelRun={(jid) => onCancelRun?.(jid)}
        onOpenHistoryModal={() => {
          setSelectedLatestInHistory(false);
          setSelectedHistoricalRun(null);
          setHistoryTab("logs");
          setLogsModalOpen(true);
        }}
      />
      <LiveLogDrawer
        open={liveDrawerOpen}
        evalLogStore={evalLogStore}
        isEvalRunning={isEvalRunning}
        jobId={runningJobId || liveSnapshot.jobId}
        onClose={() => setLiveDrawerOpen(false)}
        onOpenFullHistory={() => {
          setLiveDrawerOpen(false);
          setSelectedLatestInHistory(false);
          setSelectedHistoricalRun(null);
          setHistoryTab("logs");
          setLogsModalOpen(true);
        }}
      />

      {/* RUN SNAPSHOT BANNER (shown for completed or archived ?job= views) */}
      {selectedJobId && !(isViewingLiveRun && liveSnapshot.status === "running") && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-bea-blue/30 bg-bea-blue/10 px-5 py-1.5 text-xs">
          <div className="flex flex-wrap items-center gap-2 text-bea-text-strong">
            <History className="size-3.5 shrink-0 text-bea-blue" aria-hidden="true" />
            <span>
              Viewing run snapshot{" "}
              <span className="font-mono font-bold">{selectedJobId}</span>
            </span>
            {selectedRunRecord?.triggered_by && (
              <span className="inline-flex items-center gap-1 text-bea-text-secondary">
                <span>·</span>
                <User className="size-3.5 shrink-0" aria-hidden="true" />
                <span>{selectedRunRecord.triggered_by}</span>
              </span>
            )}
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
      <div className="shrink-0 border-b border-bea-border bg-bea-surface-subtle px-5 py-2">
        <div className="flex flex-wrap items-center justify-between gap-4 lg:flex-nowrap">
          {activeDraft ? (
            <>
              {/* Morphed Draft Hero Left: <- Suite chip + Draft Score + Draft ID + Unsaved + Inline Tags */}
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-3 sm:flex-nowrap">
                <button
                  type="button"
                  onClick={() => {
                    closeAllMenus();
                    setSelectedCaseId("");
                  }}
                  title="Return to Suite Triage Overview"
                  aria-label="Back to Suite Overview"
                  className="inline-flex h-7 shrink-0 items-center gap-1 rounded border border-bea-border bg-bea-card px-2 text-[11px] font-semibold text-bea-text-secondary transition hover:border-solar-red/50 hover:text-bea-text-strong"
                >
                  <ArrowLeft className="size-3 shrink-0" aria-hidden="true" />
                  <span>Suite</span>
                </button>

                {/* Draft Score Hero */}
                <div className="shrink-0">
                  <div className="flex items-center gap-1.5 text-[10px] font-semibold tracking-wide text-bea-text-secondary uppercase">
                    <span
                      title={
                        activeDraft.streaming
                          ? "Streaming response"
                          : activeDraft.review?.status || "Unsaved draft"
                      }
                      className={`size-1.5 shrink-0 rounded-full ${
                        activeDraft.streaming
                          ? "animate-pulse bg-solar-red"
                          : activeDraft.review?.status
                          ? getStatusDotClass(activeDraft.review.status)
                          : "bg-solar-orange"
                      }`}
                    />
                    <span>Draft Score</span>
                  </div>
                  <div className="mt-0.5 flex items-baseline gap-1.5">
                    <span
                      className={`text-xl leading-none font-extrabold tabular-nums ${getCaseScoreToneClass(
                        activeDraft.review?.score,
                        activeDraft.review?.status
                      )}`}
                    >
                      {typeof activeDraft.review?.score === "number"
                        ? `${Math.round(activeDraft.review.score * 100)}%`
                        : "—"}
                    </span>
                    {typeof activeDraft.review?.score === "number" && (
                      <span className="font-mono text-xs font-medium text-bea-text-secondary tabular-nums">
                        ({activeDraft.review.score}/1.0)
                      </span>
                    )}
                  </div>
                  {typeof activeDraft.review?.score === "number" && (
                    <div className="mt-1 h-1 w-24 overflow-hidden rounded bg-bea-border">
                      <div
                        className={`h-full rounded transition-all ${
                          activeDraft.review.status === "PASS"
                            ? "bg-bea-emerald"
                            : activeDraft.review.status === "PARTIAL"
                            ? "bg-solar-orange"
                            : "bg-solar-red"
                        }`}
                        style={{
                          width: `${Math.min(
                            100,
                            Math.max(0, Math.round(activeDraft.review.score * 100))
                          )}%`,
                        }}
                      />
                    </div>
                  )}
                </div>

                <div className="hidden h-8 w-px shrink-0 bg-bea-border sm:block" />

                {/* Draft ID, Unsaved Badge, Inline Draft Tags & Env/Turn Metadata */}
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="font-mono text-sm font-bold text-bea-text-strong">
                      {activeDraft.draftId}
                    </span>
                    <span className="tag tag-warning py-0 text-[10px]">
                      Unsaved
                    </span>
                    {editingDraftTags ? (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          const nextTags = Array.from(
                            new Set(
                              draftTagsInput
                                .split(",")
                                .map((s) => s.trim())
                                .filter(Boolean)
                            )
                          );
                          updateDraftById(activeDraft.draftId, (d) => ({
                            ...d,
                            tags: nextTags,
                          }));
                          setEditingDraftTags(false);
                        }}
                        className="inline-flex items-center gap-1"
                      >
                        <Tag
                          className="size-3 shrink-0 text-bea-text-secondary"
                          aria-hidden="true"
                        />
                        <input
                          type="text"
                          autoFocus
                          value={draftTagsInput}
                          onChange={(e) => setDraftTagsInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Escape") {
                              e.preventDefault();
                              setEditingDraftTags(false);
                            }
                          }}
                          placeholder="tag1, tag2"
                          aria-label="Draft tags (comma-separated)"
                          className="input input-sm h-6 w-44 px-2 py-0 text-[11px]"
                        />
                        <button
                          type="submit"
                          title="Apply draft tags"
                          aria-label="Apply draft tags"
                          className="btn btn-sm btn-icon btn-primary size-6 min-h-0"
                        >
                          <Check className="size-3 shrink-0" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingDraftTags(false)}
                          title="Cancel editing draft tags"
                          aria-label="Cancel editing draft tags"
                          className="btn btn-sm btn-icon btn-ghost size-6 min-h-0"
                        >
                          <X className="size-3 shrink-0" aria-hidden="true" />
                        </button>
                      </form>
                    ) : (
                      <>
                        {activeDraft.tags.map((tag) => (
                          <span
                            key={tag}
                            className="tag tag-neutral py-0 text-[10px] font-normal"
                          >
                            {tag}
                          </span>
                        ))}
                        <button
                          type="button"
                          onClick={() => {
                            setDraftTagsInput(activeDraft.tags.join(", "));
                            setEditingDraftTags(true);
                          }}
                          title="Edit draft tags"
                          aria-label="Edit draft tags"
                          className="inline-flex h-5 cursor-pointer items-center gap-1 rounded border border-dashed border-bea-border px-1.5 text-[10px] font-medium text-bea-text-secondary transition hover:border-solar-red/40 hover:text-bea-text-strong"
                        >
                          <Tag className="size-2.5 shrink-0" aria-hidden="true" />
                          <span>
                            {activeDraft.tags.length > 0
                              ? "Edit tags"
                              : "Add tags"}
                          </span>
                        </button>
                      </>
                    )}
                  </div>

                  <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-bea-text-secondary">
                    {activeSuite?.name && (
                      <span
                        title={activeSuite.name}
                        className="max-w-[200px] truncate font-medium text-bea-text-primary"
                      >
                        {activeSuite.name}
                      </span>
                    )}
                    <span className="font-mono uppercase">
                      {activeSuite?.name ? `· ${activeEnv}` : activeEnv}
                    </span>
                    <span>
                      · {activeDraft.turns.length}{" "}
                      {activeDraft.turns.length === 1 ? "turn" : "turns"}
                    </span>
                  </div>
                </div>
              </div>

              {/* Morphed Draft Hero Right: Fold/Unfold Expectations + Judge [⚖] + Save + Discard */}
              <div className="flex shrink-0 flex-wrap items-center gap-1.5 lg:flex-nowrap">
                <button
                  type="button"
                  disabled={activeDraft.turns.length === 0}
                  onClick={toggleAllDraftExpectations}
                  title={
                    anyDraftExpectationExpanded
                      ? "Collapse all turn expectations"
                      : "Expand all turn expectations"
                  }
                  aria-label={
                    anyDraftExpectationExpanded
                      ? "Collapse all draft expectations"
                      : "Expand all draft expectations"
                  }
                  aria-pressed={anyDraftExpectationExpanded}
                  className={`btn btn-sm btn-icon ${
                    anyDraftExpectationExpanded
                      ? "btn-primary"
                      : "btn-secondary"
                  }`}
                >
                  {anyDraftExpectationExpanded ? (
                    <FoldVertical className="size-3.5 shrink-0" />
                  ) : (
                    <UnfoldVertical className="size-3.5 shrink-0 text-bea-text-secondary" />
                  )}
                </button>

                <button
                  type="button"
                  disabled={!canJudgeActiveDraft}
                  onClick={() => void handleRunDraftJudge(activeDraft.draftId)}
                  title={
                    activeDraft.turns.length === 0
                      ? "Send at least one message before running Judge"
                      : activeDraftMissingCount > 0
                      ? "Fill in Expected Answer & Behavior for every turn before running Judge"
                      : "Evaluate captured turns using LLM-as-a-Judge"
                  }
                  aria-label="Run LLM-as-a-Judge"
                  className={`btn btn-sm ${
                    activeDraft.review ? "btn-secondary" : "btn-primary"
                  }`}
                >
                  {activeDraft.judging ? (
                    <Loader2
                      className="size-3.5 shrink-0 animate-spin"
                      aria-hidden="true"
                    />
                  ) : (
                    <Scale className="size-3.5 shrink-0" aria-hidden="true" />
                  )}
                  <span>
                    {activeDraft.judging
                      ? "Judging..."
                      : activeDraft.review
                      ? "Re-run Judge"
                      : "Judge"}
                  </span>
                </button>

                <button
                  type="button"
                  disabled={!canPromoteActiveDraft}
                  onClick={() => openPromoteModalForDraft(activeDraft.draftId)}
                  title={
                    activeDraft.turns.length === 0
                      ? "Send at least one turn before saving"
                      : activeDraftMissingCount > 0
                      ? "Fill in Expected Answer & Behavior for every turn before saving"
                      : `Save ${activeDraft.draftId} to Eval Cases`
                  }
                  aria-label={`Save ${activeDraft.draftId} to Eval Cases`}
                  className={`btn btn-sm btn-icon ${
                    canPromoteActiveDraft ? "btn-solar" : "btn-secondary"
                  }`}
                >
                  <Save className="size-3.5 shrink-0" aria-hidden="true" />
                </button>

                <button
                  type="button"
                  onClick={() => handleDiscardDraftCase(activeDraft.draftId)}
                  title={`Discard ${activeDraft.draftId}`}
                  aria-label={`Discard ${activeDraft.draftId}`}
                  className="btn btn-sm btn-secondary text-solar-red hover:border-solar-red/50"
                >
                  <Trash2 className="size-3.5 shrink-0" aria-hidden="true" />
                  <span>Discard</span>
                </button>
              </div>
            </>
          ) : !isCaseHeroActive ? (
            <>
              {/* Left: Suite Mean/Overall Score + Combined Stats & Metadata Column */}
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-3.5 sm:flex-nowrap">
                {/* Overall Eval Score Hero */}
                <div className="shrink-0">
                  <div className="flex items-center gap-1.5 text-[10px] font-semibold tracking-wide text-bea-text-secondary uppercase">
                    <span>
                      {isMultiRunSummary
                        ? `Mean Score (${runsRequested}x)`
                        : "Overall Eval Score"}
                    </span>
                  </div>
                  <div className="mt-0.5 flex items-baseline gap-2">
                    <span
                      className={`text-xl leading-none font-extrabold tabular-nums ${getScoreToneClass(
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
                    <div className="mt-1 h-1 w-28 overflow-hidden rounded bg-bea-border">
                      <div
                        className={`h-full rounded transition-all ${
                          scorePct >= 80
                            ? "bg-bea-emerald"
                            : scorePct >= 50
                            ? "bg-solar-orange"
                            : "bg-solar-red"
                        }`}
                        style={{
                          width: `${Math.min(100, Math.max(0, scorePct))}%`,
                        }}
                      />
                    </div>
                  )}
                </div>

                <div className="hidden h-8 w-px shrink-0 bg-bea-border sm:block" />

                {/* Combined Stats (PASS/PARTIAL/FAIL) & Suite/Endpoint Metadata Column */}
                <div className="min-w-0 flex-1 space-y-0.5">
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

                  {/* Quiet Suite, Timing & Endpoint Metadata (single compact line) */}
                  <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-bea-text-secondary">
                    <span
                      title={activeSuite?.name || "No Eval Suite"}
                      className="max-w-[260px] truncate text-xs font-semibold text-bea-text-strong"
                    >
                      {activeSuite?.name || "No Eval Suite"}
                    </span>
                    <span className="shrink-0">
                      ·{" "}
                      {isViewingLiveRun
                        ? "Running eval..."
                        : `Last eval ${formatRelativeTime(
                            overview?.results_updated_at
                          )}`}
                    </span>
                    {activeSuite?.endpoint ? (() => {
                      const epInfo = detectEndpointTarget(activeSuite.endpoint);
                      const suiteCfg = (overview?.config || {}) as Record<
                        string,
                        unknown
                      >;
                      const epDisplayName = String(
                        suiteCfg.display_name || ""
                      ).trim();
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
                          · {displayText}
                        </span>
                      );
                    })() : (
                      <span className="italic">· No endpoint configured</span>
                    )}
                    {activeRepoPath && (
                      <span
                        title={activeRepoPath}
                        className="hidden max-w-[220px] shrink-0 truncate font-mono 2xl:inline"
                      >
                        · {activeBranch ? `${activeBranch}` : "no-git"} ·{" "}
                        {activeRepoPath}
                      </span>
                    )}
                  </div>
                </div>
              </div>

              {/* Right: Suite Icon-Only Toolbar (Active Jobs + Refresh + History + Export/Import + Run Evals) */}
              <div className="flex shrink-0 flex-wrap items-center gap-1.5 lg:flex-nowrap">
                <ActiveJobsPopover
                  activeJobs={suiteActiveJobs}
                  selectedJobId={selectedJobId}
                  onWatchJob={(jid) => onSelectJobId?.(jid)}
                  onCancelJob={(jid) => onCancelRun?.(jid)}
                />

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
                    setSelectedLatestInHistory(false);
                    setSelectedHistoricalRun(null);
                    setHistoryTab("logs");
                    setLogsModalOpen(true);
                  }}
                  title="View Eval Logs, Run History & Compare Runs"
                  aria-label="Run History"
                  className="btn btn-sm btn-icon btn-secondary"
                >
                  <History
                    className="size-3.5 shrink-0 text-bea-text-secondary"
                    aria-hidden="true"
                  />
                </button>

                {/* Consolidated Export / Import Dropdown (icon-only + chevron) */}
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
                    className={`btn btn-sm gap-1 px-2 ${
                      exportMenuOpen ? "btn-primary" : "btn-secondary"
                    }`}
                  >
                    <Download
                      className={`size-3.5 shrink-0 ${
                        exportMenuOpen ? "" : "text-bea-text-secondary"
                      }`}
                      aria-hidden="true"
                    />
                    <ChevronDown
                      className={`size-3 shrink-0 transition-transform ${
                        exportMenuOpen
                          ? "rotate-180"
                          : "text-bea-text-secondary"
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
                            {selectedJobId || isMultiRunSummary
                              ? " (All Runs)"
                              : ""}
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

                {/* Consolidated Run Test Dropdown (icon-only + status dot + chevron) */}
                <div className="relative" ref={runMenuRef}>
                  <button
                    type="button"
                    disabled={!projectId || Boolean(isStartingRun)}
                    aria-haspopup="menu"
                    aria-expanded={runMenuOpen}
                    onClick={() => {
                      const next = !runMenuOpen;
                      closeAllMenus();
                      setRunMenuOpen(next);
                    }}
                    title={
                      isStartingRun
                        ? "Starting eval run..."
                        : "Run Eval Tests (1x, 5x, 10x, or custom N)"
                    }
                    aria-label="Run Eval Tests"
                    className="btn btn-sm btn-primary gap-1 px-2"
                  >
                    {isStartingRun ? (
                      <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden="true" />
                    ) : (
                      <Play className="size-3.5 shrink-0" aria-hidden="true" />
                    )}
                    {(suiteActiveJobs.length > 0 || isEvalRunning) && !isStartingRun && (
                      <span
                        aria-hidden="true"
                        className="size-1.5 shrink-0 animate-pulse rounded-full bg-white"
                      />
                    )}
                    <ChevronDown
                      className={`size-3 shrink-0 transition-transform ${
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
                            <FlaskConical
                              className="size-3.5 shrink-0 text-bea-teal"
                              aria-hidden="true"
                            />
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
                                suiteRunCount === n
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
                            value={suiteRunCount}
                            aria-label="Custom run count"
                            onChange={(e) => {
                              const v = parseInt(e.target.value, 10);
                              setSuiteRunCount(
                                Number.isNaN(v) ? 1 : clampRunCount(v)
                              );
                            }}
                            className="input input-sm w-16 px-1.5 py-0.5 text-center font-mono text-[11px]"
                          />
                        </div>
                      </div>

                      {/* Optional Actor Label */}
                      <div className="mb-2 flex items-center gap-1.5 rounded-lg border border-bea-border bg-bea-surface-subtle px-2 py-1.5">
                        <User
                          className="size-3.5 shrink-0 text-bea-text-secondary"
                          aria-hidden="true"
                        />
                        <input
                          type="text"
                          value={actorName}
                          onChange={(e) => handleActorNameChange(e.target.value)}
                          placeholder="Run as (optional)"
                          aria-label="Run as actor name"
                          className="w-full bg-transparent text-xs text-bea-text-strong placeholder:text-bea-text-secondary focus:outline-none"
                        />
                      </div>

                      <button
                        type="button"
                        disabled={
                          Boolean(isStartingRun) ||
                          !overview?.has_config ||
                          !overview?.has_questions
                        }
                        onClick={() => {
                          setRunMenuOpen(false);
                          onStartRun({
                            suite_id: resolvedSuiteId,
                            runs: suiteRunCount,
                            triggered_by: actorName.trim() || undefined,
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
                          Boolean(isStartingRun) ||
                          !overview?.has_config ||
                          failingIds.length === 0
                        }
                        onClick={() => {
                          setRunMenuOpen(false);
                          onStartRun({
                            suite_id: resolvedSuiteId,
                            case_ids: failingIds.join(","),
                            runs: suiteRunCount,
                            triggered_by: actorName.trim() || undefined,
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

                      {isViewingLiveRun && activeJobId && (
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

                <button
                  type="button"
                  disabled={!projectId || !resolvedSuiteId}
                  onClick={() => {
                    closeAllMenus();
                    onAskReference(
                      resolvedSuiteId ? `@suite:${resolvedSuiteId}` : ""
                    );
                  }}
                  title={
                    resolvedSuiteId
                      ? `Add @suite:${resolvedSuiteId} to Ask${projectName} chat`
                      : `Open Ask${projectName} chat`
                  }
                  aria-label={`Ask${projectName} about suite ${activeSuite?.name || resolvedSuiteId}`}
                  className="btn btn-sm btn-icon btn-solar"
                >
                  <Sparkles className="size-3.5 shrink-0" aria-hidden="true" />
                </button>
              </div>
            </>
          ) : (
            <>
              {/* Morphed Case Hero Left: <- Suite chip + Case Score + Case ID & Metadata */}
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-3 sm:flex-nowrap">
                <button
                  type="button"
                  onClick={() => {
                    closeAllMenus();
                    setSelectedCaseId("");
                  }}
                  title="Return to Suite Triage Overview"
                  aria-label="Back to Suite Overview"
                  className="inline-flex h-7 shrink-0 items-center gap-1 rounded border border-bea-border bg-bea-card px-2 text-[11px] font-semibold text-bea-text-secondary transition hover:border-solar-red/50 hover:text-bea-text-strong"
                >
                  <ArrowLeft className="size-3 shrink-0" aria-hidden="true" />
                  <span>Suite</span>
                </button>

                {/* Case Score Hero */}
                <div className="shrink-0">
                  <div className="flex items-center gap-1.5 text-[10px] font-semibold tracking-wide text-bea-text-secondary uppercase">
                    <span
                      className={`size-1.5 shrink-0 rounded-full ${getStatusDotClass(
                        caseStatus
                      )}`}
                    />
                    <span>
                      {caseRunsCount > 1
                        ? `Case Mean (${caseRunsCount}x)`
                        : "Case Score"}
                    </span>
                  </div>
                  <div className="mt-0.5 flex items-baseline gap-1.5">
                    <span
                      className={`text-xl leading-none font-extrabold tabular-nums ${getCaseScoreToneClass(
                        caseScoreRaw,
                        caseStatus
                      )}`}
                    >
                      {caseScorePct !== null ? `${caseScorePct}%` : "—"}
                    </span>
                    {typeof caseScoreRaw === "number" && (
                      <span className="font-mono text-xs font-medium text-bea-text-secondary tabular-nums">
                        ({caseScoreRaw}/1.0)
                      </span>
                    )}
                  </div>
                  {caseScorePct !== null && (
                    <div className="mt-1 h-1 w-24 overflow-hidden rounded bg-bea-border">
                      <div
                        className={`h-full rounded transition-all ${
                          caseStatus === "PASS"
                            ? "bg-bea-emerald"
                            : caseStatus === "PARTIAL"
                            ? "bg-solar-orange"
                            : caseStatus === "FAIL"
                            ? "bg-solar-red"
                            : "bg-bea-border-strong"
                        }`}
                        style={{
                          width: `${Math.min(100, Math.max(0, caseScorePct))}%`,
                        }}
                      />
                    </div>
                  )}
                </div>

                <div className="hidden h-8 w-px shrink-0 bg-bea-border sm:block" />

                {/* Case ID, Status, Inline Tags, Multi-run Info & Suite/Env Metadata */}
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="font-mono text-sm font-bold text-bea-text-strong">
                      {selectedCaseId}
                    </span>
                    <span
                      className={`tag py-0 text-[10px] ${
                        caseStatus === "PASS"
                          ? "tag-success"
                          : caseStatus === "PARTIAL"
                          ? "tag-warning"
                          : caseStatus === "FAIL"
                          ? "tag-danger"
                          : "tag-neutral"
                      }`}
                    >
                      {caseStatus}
                    </span>
                    {caseRunsCount > 1 && (
                      <span className="font-mono text-[11px] font-semibold text-bea-text-secondary tabular-nums">
                        {caseRunPassCount}/{caseRunsCount} pass
                      </span>
                    )}
                    {caseIsFlaky && (
                      <span className="tag tag-warning py-0 text-[10px]">
                        Flaky
                      </span>
                    )}
                    {isViewingLiveRun && activeCaseSummary?.liveProgress && (
                      <span className="tag tag-warning py-0 font-mono text-[10px]">
                        <span className="size-1.5 animate-pulse rounded-full bg-solar-orange" />
                        <span>
                          {formatCaseProgressBadge(
                            activeCaseSummary.liveProgress
                          )}
                        </span>
                      </span>
                    )}
                    {selectedJobId && !(isViewingLiveRun && liveSnapshot.status === "running") && (
                      <span className="tag tag-neutral py-0 text-[10px]">
                        <span>Run snapshot</span>
                      </span>
                    )}
                    {editingCaseTags && !selectedJobId && !isViewingLiveRun ? (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          void handleSaveCaseTags();
                        }}
                        className="inline-flex items-center gap-1"
                      >
                        <Tag
                          className="size-3 shrink-0 text-bea-text-secondary"
                          aria-hidden="true"
                        />
                        <input
                          type="text"
                          autoFocus
                          value={caseTagsInput}
                          disabled={savingCaseTags}
                          onChange={(e) => setCaseTagsInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Escape") {
                              e.preventDefault();
                              setEditingCaseTags(false);
                            }
                          }}
                          placeholder="tag1, tag2"
                          aria-label="Case tags (comma-separated)"
                          className="input input-sm h-6 w-44 px-2 py-0 text-[11px]"
                        />
                        <button
                          type="submit"
                          disabled={savingCaseTags}
                          title="Save tags"
                          aria-label="Save tags"
                          className="btn btn-sm btn-icon btn-primary size-6 min-h-0"
                        >
                          {savingCaseTags ? (
                            <Loader2
                              className="size-3 shrink-0 animate-spin"
                              aria-hidden="true"
                            />
                          ) : (
                            <Check
                              className="size-3 shrink-0"
                              aria-hidden="true"
                            />
                          )}
                        </button>
                        <button
                          type="button"
                          disabled={savingCaseTags}
                          onClick={() => setEditingCaseTags(false)}
                          title="Cancel editing tags"
                          aria-label="Cancel editing tags"
                          className="btn btn-sm btn-icon btn-ghost size-6 min-h-0"
                        >
                          <X className="size-3 shrink-0" aria-hidden="true" />
                        </button>
                      </form>
                    ) : (
                      <>
                        {(displayCaseDetail?.tags || []).map((tag) => (
                          <span
                            key={tag}
                            className="tag tag-neutral py-0 text-[10px] font-normal"
                          >
                            {tag}
                          </span>
                        ))}
                        {displayCaseDetail && !selectedJobId && !isViewingLiveRun && (
                          <button
                            type="button"
                            onClick={() => {
                              setCaseTagsInput(
                                (displayCaseDetail.tags || []).join(", ")
                              );
                              setEditingCaseTags(true);
                              setPromptError(null);
                            }}
                            title="Edit case tags"
                            aria-label="Edit case tags"
                            className="inline-flex h-5 cursor-pointer items-center gap-1 rounded border border-dashed border-bea-border px-1.5 text-[10px] font-medium text-bea-text-secondary transition hover:border-solar-red/40 hover:text-bea-text-strong"
                          >
                            <Tag
                              className="size-2.5 shrink-0"
                              aria-hidden="true"
                            />
                            <span>
                              {(displayCaseDetail.tags || []).length > 0
                                ? "Edit tags"
                                : "Add tags"}
                            </span>
                          </button>
                        )}
                      </>
                    )}
                  </div>

                  <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-bea-text-secondary">
                    {activeSuite?.name && (
                      <span
                        title={activeSuite.name}
                        className="max-w-[200px] truncate font-medium text-bea-text-primary"
                      >
                        {activeSuite.name}
                      </span>
                    )}
                    <span className="font-mono uppercase">
                      {activeSuite?.name ? `· ${activeEnv}` : activeEnv}
                    </span>
                    <span>
                      · {caseTurnCount}{" "}
                      {caseTurnCount === 1 ? "turn" : "turns"}
                      {activeFollowUp && activeFollowUp.turns.length > 0
                        ? ` (+${activeFollowUp.turns.length} follow-up)`
                        : ""}
                    </span>
                    {caseUpdatedAt && (
                      <span title={formatRunDateTime(caseUpdatedAt)}>
                        · Updated {formatRelativeTime(caseUpdatedAt)}
                      </span>
                    )}
                    {!effectiveJobId &&
                      (displayCaseDetail?.job_id || activeCaseSummary?.job_id) && (
                        <button
                          type="button"
                          onClick={() => {
                            const srcJobId =
                              displayCaseDetail?.job_id || activeCaseSummary?.job_id;
                            const targetCaseId =
                              displayCaseDetail?.id ||
                              activeCaseSummary?.id ||
                              selectedCaseId;
                            if (srcJobId && targetCaseId) {
                              jumpToCaseSnapshot(targetCaseId, srcJobId);
                            }
                          }}
                          title={`Open run snapshot ${
                            displayCaseDetail?.job_id || activeCaseSummary?.job_id
                          }`}
                          className="cursor-pointer font-mono text-bea-blue hover:underline"
                        >
                          · from {displayCaseDetail?.job_id || activeCaseSummary?.job_id}
                        </button>
                      )}
                  </div>
                </div>
              </div>

              {/* Morphed Case Hero Right: Icon-Only Case Toolbar */}
              <div className="flex shrink-0 flex-wrap items-center gap-1.5 lg:flex-nowrap">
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
                  disabled={!displayCaseDetail}
                  onClick={toggleAllExpectations}
                  title={
                    anyExpectationExpanded
                      ? "Collapse all turn expectations"
                      : "Expand all turn expectations"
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
                    <FoldVertical className="size-3.5 shrink-0" aria-hidden="true" />
                  ) : (
                    <UnfoldVertical
                      className="size-3.5 shrink-0 text-bea-text-secondary"
                      aria-hidden="true"
                    />
                  )}
                </button>

                <button
                  type="button"
                  disabled={!displayCaseDetail}
                  onClick={() => {
                    closeAllMenus();
                    setCaseHistoryModalOpen(true);
                  }}
                  title={`Eval History for ${selectedCaseId}`}
                  aria-label="Case Eval History"
                  className="btn btn-sm btn-icon btn-secondary"
                >
                  <History
                    className="size-3.5 shrink-0 text-bea-text-secondary"
                    aria-hidden="true"
                  />
                </button>

                {/* Case Export Dropdown (icon-only + chevron) */}
                <div className="relative" ref={detailExportMenuRef}>
                  <button
                    type="button"
                    disabled={!displayCaseDetail}
                    aria-haspopup="menu"
                    aria-expanded={detailExportMenuOpen}
                    onClick={() => {
                      const next = !detailExportMenuOpen;
                      closeAllMenus();
                      setDetailExportMenuOpen(next);
                    }}
                    title={`Export ${selectedCaseId} (CSV, Markdown, JSON)`}
                    aria-label="Export Case"
                    className={`btn btn-sm gap-1 px-2 ${
                      detailExportMenuOpen ? "btn-primary" : "btn-secondary"
                    }`}
                  >
                    <Download
                      className={`size-3.5 shrink-0 ${
                        detailExportMenuOpen ? "" : "text-bea-text-secondary"
                      }`}
                      aria-hidden="true"
                    />
                    <ChevronDown
                      className={`size-3 shrink-0 transition-transform ${
                        detailExportMenuOpen
                          ? "rotate-180"
                          : "text-bea-text-secondary"
                      }`}
                      aria-hidden="true"
                    />
                  </button>

                  {detailExportMenuOpen && displayCaseDetail && (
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

                {/* Run Case Dropdown (icon-only + running dot + chevron) */}
                {overview?.has_config && (
                  <div className="relative" ref={detailRunMenuRef}>
                    <button
                      type="button"
                      disabled={Boolean(isStartingRun) || !displayCaseDetail}
                      aria-haspopup="menu"
                      aria-expanded={detailRunMenuOpen}
                      onClick={() => {
                        const next = !detailRunMenuOpen;
                        closeAllMenus();
                        setDetailRunMenuOpen(next);
                      }}
                      title={
                        isStartingRun
                          ? "Starting eval run..."
                          : `Run ${selectedCaseId} (1x, 5x, 10x, or custom N)`
                      }
                      aria-label="Run Case"
                      className="btn btn-sm btn-primary gap-1 px-2"
                    >
                      {isStartingRun ? (
                        <Loader2
                          className="size-3.5 shrink-0 animate-spin"
                          aria-hidden="true"
                        />
                      ) : (
                        <Play className="size-3.5 shrink-0" aria-hidden="true" />
                      )}
                      {(suiteActiveJobs.length > 0 || isEvalRunning) &&
                        !isStartingRun && (
                          <span
                            aria-hidden="true"
                            className="size-1.5 shrink-0 animate-pulse rounded-full bg-white"
                          />
                        )}
                      <ChevronDown
                        className={`size-3 shrink-0 transition-transform ${
                          detailRunMenuOpen ? "rotate-180" : ""
                        }`}
                        aria-hidden="true"
                      />
                    </button>

                    {detailRunMenuOpen && displayCaseDetail && (
                      <div
                        onClick={(e) => e.stopPropagation()}
                        className="dropdown-menu absolute right-0 z-30 mt-1.5 w-72 p-2"
                      >
                        <div className="mb-2 space-y-1.5 rounded-lg border border-bea-border bg-bea-surface-subtle p-2">
                          <div className="flex items-center justify-between text-[11px] font-semibold text-bea-text-secondary">
                            <span className="inline-flex items-center gap-1.5">
                              <FlaskConical
                                className="size-3.5 shrink-0 text-bea-teal"
                                aria-hidden="true"
                              />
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

                        {/* Optional Actor Label */}
                        <div className="mb-2 flex items-center gap-1.5 rounded-lg border border-bea-border bg-bea-surface-subtle px-2 py-1.5">
                          <User
                            className="size-3.5 shrink-0 text-bea-text-secondary"
                            aria-hidden="true"
                          />
                          <input
                            type="text"
                            value={actorName}
                            onChange={(e) => handleActorNameChange(e.target.value)}
                            placeholder="Run as (optional)"
                            aria-label="Run as actor name"
                            className="w-full bg-transparent text-xs text-bea-text-strong placeholder:text-bea-text-secondary focus:outline-none"
                          />
                        </div>

                        <button
                          type="button"
                          disabled={Boolean(isStartingRun)}
                          onClick={() => {
                            setDetailRunMenuOpen(false);
                            onStartRun({
                              suite_id: resolvedSuiteId,
                              case_ids: displayCaseDetail.id,
                              runs: caseRunCount,
                              triggered_by: actorName.trim() || undefined,
                            });
                          }}
                          className="dropdown-item text-xs disabled:cursor-not-allowed disabled:opacity-45"
                        >
                          <span className="inline-flex items-center gap-2">
                            <Play className="size-3.5 shrink-0 text-solar-red" />
                            <span>
                              Run {displayCaseDetail.id}
                              {caseRunCount > 1 ? ` (${caseRunCount}x)` : ""}
                            </span>
                          </span>
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {/* Ask[Project] button: opens AgentWidget and injects @case:<CASE_ID> into composer */}
                <button
                  type="button"
                  disabled={!displayCaseDetail && !selectedCaseId}
                  onClick={() => {
                    const targetCaseId = displayCaseDetail?.id || selectedCaseId;
                    if (!targetCaseId) return;
                    closeAllMenus();
                    onAskReference(`@case:${targetCaseId}`);
                  }}
                  title={`Add @case:${displayCaseDetail?.id || selectedCaseId} to Ask${projectName} chat`}
                  aria-label={`Ask${projectName} about ${displayCaseDetail?.id || selectedCaseId}`}
                  className="btn btn-sm btn-icon btn-solar"
                >
                  <Sparkles className="size-3.5 shrink-0" aria-hidden="true" />
                </button>
              </div>
            </>
          )}
        </div>

        {/* Morphed Draft Hero Row 2: Errors / Missing Expectation Notice / Judge Summary */}
        {activeDraft &&
          (activeDraft.error ||
            (promptError && !editingPromptKey) ||
            (activeDraft.turns.length > 0 &&
              activeDraftMissingCount > 0 &&
              !activeDraft.streaming) ||
            activeDraft.review) && (
            <div className="mt-2 space-y-1.5 border-t border-bea-border/70 pt-2">
              {promptError && !editingPromptKey && (
                <div className="alert alert-danger items-center justify-between gap-2 py-1.5 text-xs">
                  <div className="flex items-start gap-2">
                    <AlertTriangle
                      className="mt-0.5 size-3.5 shrink-0"
                      aria-hidden="true"
                    />
                    <span>{promptError}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setPromptError(null)}
                    aria-label="Dismiss error"
                    className="btn btn-sm btn-icon btn-ghost size-6 min-h-0"
                  >
                    <X className="size-3.5 shrink-0" aria-hidden="true" />
                  </button>
                </div>
              )}

              {activeDraft.error && (
                <div className="alert alert-danger items-center justify-between gap-2 py-1.5 text-xs">
                  <div className="flex items-start gap-2">
                    <AlertTriangle
                      className="mt-0.5 size-3.5 shrink-0"
                      aria-hidden="true"
                    />
                    <span>{activeDraft.error}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      updateDraftById(activeDraft.draftId, (d) => ({
                        ...d,
                        error: null,
                      }))
                    }
                    aria-label="Dismiss draft error"
                    className="btn btn-sm btn-icon btn-ghost size-6 min-h-0"
                  >
                    <X className="size-3.5 shrink-0" aria-hidden="true" />
                  </button>
                </div>
              )}

              {activeDraft.turns.length > 0 &&
                activeDraftMissingCount > 0 &&
                !activeDraft.streaming && (
                  <div className="flex items-center gap-1.5 text-xs text-solar-orange">
                    <AlertTriangle
                      className="size-3.5 shrink-0"
                      aria-hidden="true"
                    />
                    <span>
                      {activeDraftMissingCount}{" "}
                      {activeDraftMissingCount === 1
                        ? "turn missing expectation"
                        : "turns missing expectation"}{" "}
                      — fill in the left margin card before running Judge or
                      saving.
                    </span>
                  </div>
                )}

              {activeDraft.review && (
                <div className="flex flex-wrap items-center gap-2 text-xs leading-snug text-bea-text-primary">
                  <span
                    className={`tag py-0 text-[10px] ${
                      activeDraft.review.status === "PASS"
                        ? "tag-success"
                        : activeDraft.review.status === "PARTIAL"
                        ? "tag-warning"
                        : "tag-danger"
                    }`}
                  >
                    {activeDraft.review.status || "PENDING"}
                  </span>
                  {activeDraft.review.notes && (
                    <span className="min-w-0 text-bea-text-primary">
                      <span className="font-semibold text-bea-text-strong">
                        Notes:{" "}
                      </span>
                      {activeDraft.review.notes}
                    </span>
                  )}
                </div>
              )}
            </div>
          )}

        {/* Morphed Case Hero Row 2: Iteration Tabs (R1/R2/...) & Clamped Judge Notes */}
        {isCaseHeroActive &&
          displayCaseDetail &&
          (activeIterations.length > 1 ||
            displayCaseDetail.eval_review?.notes ||
            activeIteration?.eval_review?.notes) &&
          (() => {
            const activeNotes = activeIteration?.eval_review?.notes || "";
            const overallNotes = displayCaseDetail.eval_review?.notes || "";
            const totalNotesLen =
              (activeIterations.length > 1 ? activeNotes.length : 0) +
              overallNotes.length;
            const canToggleNotes = totalNotesLen > 160;
            return (
              <div className="mt-2 space-y-1.5 border-t border-bea-border/70 pt-2">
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
                        const isLiveIter = Boolean(it.live_stage) && itStatus === "PENDING";
                        const isCurrent =
                          (activeIteration?.run_index ?? 1) === it.run_index;
                        const iterBadge = isLiveIter
                          ? it.live_stage === "running_turn"
                            ? it.total_turns
                              ? `T${it.current_turn || 1}/${it.total_turns}`
                              : `T${it.current_turn || 1}`
                            : it.live_stage === "judging"
                            ? "Judging"
                            : "Live"
                          : null;
                        return (
                          <button
                            key={it.run_index}
                            type="button"
                            role="tab"
                            aria-selected={isCurrent}
                            onClick={() => setSelectedIterRun(it.run_index)}
                            title={`Run #${it.run_index}: ${isLiveIter ? iterBadge : itStatus}${
                              !isLiveIter && typeof it.eval_review?.score === "number"
                                ? ` (${it.eval_review.score})`
                                : ""
                            }`}
                            className="tab-item px-2.5 py-1 font-mono text-xs"
                          >
                            <span
                              className={`size-1.5 shrink-0 rounded-full ${
                                isLiveIter
                                  ? "animate-pulse bg-solar-orange"
                                  : getStatusDotClass(itStatus)
                              }`}
                            />
                            <span>R{it.run_index}</span>
                            {iterBadge ? (
                              <span className="text-[10px] font-semibold text-solar-orange">
                                {iterBadge}
                              </span>
                            ) : (
                              typeof it.eval_review?.score === "number" && (
                                <span className="text-[11px] opacity-75">
                                  {it.eval_review.score}
                                </span>
                              )
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {(activeNotes || overallNotes) && (
                  <div className="flex items-start justify-between gap-2 text-xs leading-snug text-bea-text-primary">
                    <div
                      className={`min-w-0 flex-1 space-y-0.5 ${
                        judgeSummaryExpanded ? "" : "line-clamp-2"
                      }`}
                    >
                      {activeIterations.length > 1 && activeIteration ? (
                        <>
                          {activeNotes && (
                            <p>
                              <span className="font-semibold text-bea-text-strong">
                                Run #{activeIteration.run_index} Notes (
                                {activeIteration.eval_review?.status || "PENDING"}
                                {typeof activeIteration.eval_review?.score ===
                                "number"
                                  ? ` · ${activeIteration.eval_review.score}`
                                  : ""}
                                ):{" "}
                              </span>
                              {activeNotes}
                            </p>
                          )}
                          {overallNotes &&
                            overallNotes !== activeNotes && (
                              <p className="text-bea-text-secondary">
                                <span className="font-semibold text-bea-text-strong">
                                  Overall Notes:{" "}
                                </span>
                                {overallNotes}
                              </p>
                            )}
                        </>
                      ) : (
                        overallNotes && (
                          <p>
                            <span className="font-semibold text-bea-text-strong">
                              Notes:{" "}
                            </span>
                            {overallNotes}
                          </p>
                        )
                      )}
                    </div>
                    {canToggleNotes && (
                      <button
                        type="button"
                        onClick={() =>
                          setJudgeSummaryExpanded((prev) => !prev)
                        }
                        className="shrink-0 cursor-pointer text-[11px] font-semibold text-solar-red hover:underline"
                      >
                        {judgeSummaryExpanded ? "Show less" : "Show more"}
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })()}
      </div>

      {/* MAIN BODY: Unified Sidebar (Unsaved Drafts + Saved Cases) & Suite Triage / Live Draft / Case Detail Pane */}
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
                  ({casesTotal + draftCases.length})
                </span>
              </div>
            )}
            <div className="flex items-center gap-1">
              {!sidebarCollapsed && resolvedSuiteId && (
                <button
                  type="button"
                  onClick={handleCreateDraftCase}
                  title="New Eval Case Draft (chat live with target agent)"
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
                {totalCases + draftCases.length}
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
                    placeholder="Search ID, question, notes..."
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

              {/* Scrollable Case List (Unsaved Drafts at top, then Saved SQLite Cases) */}
              <div className="flex-1 space-y-2 overflow-y-auto p-3">
                {casesLoading && displayCases.length === 0 && filteredDraftCases.length === 0 ? (
                  <div className="py-10 text-center text-xs text-bea-text-secondary">
                    Loading eval cases...
                  </div>
                ) : filteredDraftCases.length === 0 && displayCases.length === 0 ? (
                  <div className="card border-dashed p-4 text-center text-xs text-bea-text-secondary">
                    No matching eval cases.
                  </div>
                ) : (
                  <>
                    {filteredDraftCases.map((d) => {
                      const isSelected = d.draftId === selectedCaseId;
                      const firstQ = d.turns[0]?.question;
                      return (
                        <button
                          key={d.draftId}
                          type="button"
                          onClick={() => setSelectedCaseId(d.draftId)}
                          className={`flex w-full cursor-pointer flex-col gap-1.5 rounded-xl border border-dashed p-3 text-left transition ${
                            isSelected
                              ? "border-solar-red border-l-4 bg-bea-card shadow-xs"
                              : "border-solar-orange/65 bg-bea-card hover:border-solar-red/70"
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex min-w-0 items-center gap-1.5">
                              <span
                                title={
                                  d.streaming
                                    ? "Streaming response"
                                    : d.review?.status || "Unsaved draft"
                                }
                                className={`size-2 shrink-0 rounded-full ${
                                  d.streaming
                                    ? "animate-pulse bg-solar-red"
                                    : d.review?.status
                                    ? getStatusDotClass(d.review.status)
                                    : "bg-solar-orange"
                                }`}
                              />
                              <span className="truncate font-mono text-xs font-bold text-bea-text-strong">
                                {d.draftId}
                              </span>
                              <span className="tag tag-warning py-0 text-[10px]">
                                Unsaved
                              </span>
                            </div>
                            <span
                              className={`font-mono text-sm font-extrabold tabular-nums ${getCaseScoreToneClass(
                                d.review?.score,
                                d.review?.status
                              )}`}
                            >
                              {typeof d.review?.score === "number"
                                ? d.review.score
                                : "—"}
                            </span>
                          </div>

                          <div className="line-clamp-2 text-xs leading-snug font-medium text-bea-text-strong">
                            {firstQ || (
                              <span className="italic text-bea-text-secondary">
                                New live chat draft — ask a question to begin
                              </span>
                            )}
                          </div>

                          <div className="flex items-center justify-between gap-2 text-[11px] text-bea-text-secondary">
                            <span className="shrink-0">
                              {d.turns.length}{" "}
                              {d.turns.length === 1 ? "turn" : "turns"}
                            </span>
                            <span className="truncate">
                              {d.streaming
                                ? "Streaming..."
                                : d.judging
                                ? "Judging..."
                                : d.review?.notes || "Live draft"}
                            </span>
                          </div>
                        </button>
                      );
                    })}

                    {displayCases.map((c) => {
                      const isSelected = c.id === selectedCaseId;
                      const liveProg = c.liveProgress;
                      const liveBadge = liveProg
                        ? formatCaseProgressBadge(liveProg)
                        : "";
                      const isQueuedLive =
                        isViewingLiveRun &&
                        !liveProg &&
                        (c.status || "PENDING").toUpperCase() === "PENDING" &&
                        liveSnapshot.status === "running";
                      const multiRunTotal =
                        isViewingLiveRun && liveSnapshot.runsRequested > 1
                          ? liveSnapshot.runsRequested
                          : c.runs_count || 0;
                      return (
                        <button
                          key={c.id}
                          type="button"
                          aria-pressed={isSelected}
                          title={
                            isSelected
                              ? `Click to deselect ${c.id} and return to Suite Overview`
                              : `Inspect ${c.id}`
                          }
                          onClick={() =>
                            setSelectedCaseId((prev) =>
                              prev === c.id ? "" : c.id
                            )
                          }
                          className={`flex w-full cursor-pointer flex-col gap-1.5 rounded-xl border p-3 text-left transition ${
                            isSelected
                              ? "border-solar-red border-l-4 bg-bea-card shadow-xs"
                              : liveProg
                              ? "border-solar-orange/60 bg-bea-card hover:border-solar-red/60"
                              : "border-bea-border bg-bea-card hover:border-solar-orange/60"
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex min-w-0 items-center gap-1.5">
                              <span
                                title={
                                  liveProg
                                    ? `Running: ${liveBadge}`
                                    : `Status: ${c.status || "PENDING"}`
                                }
                                className={`size-2 shrink-0 rounded-full ${
                                  liveProg
                                    ? "animate-pulse bg-solar-orange"
                                    : getStatusDotClass(c.status)
                                }`}
                              />
                              <span className="truncate font-mono text-xs font-bold text-bea-text-strong">
                                {c.id}
                              </span>
                              {liveBadge ? (
                                <span className="tag tag-warning shrink-0 py-0 font-mono text-[10px]">
                                  {liveBadge}
                                </span>
                              ) : isQueuedLive ? (
                                <span className="tag tag-neutral shrink-0 py-0 text-[10px]">
                                  Queued
                                </span>
                              ) : multiRunTotal > 1 && (c.runs_count || 0) > 0 ? (
                                <span className="shrink-0 font-mono text-[10px] text-bea-text-secondary tabular-nums">
                                  {c.runs_count}/{multiRunTotal}
                                </span>
                              ) : null}
                            </div>
                            <span
                              className={`shrink-0 font-mono text-sm font-extrabold tabular-nums ${getCaseScoreToneClass(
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
                            {c.notes && (
                              <span className="truncate">{c.notes}</span>
                            )}
                          </div>
                          {!effectiveJobId && (c.job_id || c.updated_at) && (
                            <div className="flex items-center justify-between gap-2 font-mono text-[10px] text-bea-text-secondary">
                              <span className="truncate">{c.job_id || "—"}</span>
                              {c.updated_at && (
                                <span
                                  className="shrink-0"
                                  title={formatRunDateTime(c.updated_at)}
                                >
                                  {formatRelativeTime(c.updated_at)}
                                </span>
                              )}
                            </div>
                          )}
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

        {/* Right Case Detail / Live Draft Pane */}
        <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-bea-canvas/45">
          {!resolvedSuiteId ||
          (!activeDraft &&
            !overview?.has_questions &&
            !casesLoading &&
            casesTotal === 0) ? (
            <div className="flex-1 overflow-y-auto p-5">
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
                      onClick={handleCreateDraftCase}
                      className="btn btn-sm btn-solar"
                    >
                      <Plus className="size-3.5 shrink-0" aria-hidden="true" />
                      <span>Add Eval Case</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={onOpenImportXlsx}
                    className={
                      resolvedSuiteId
                        ? "btn btn-sm btn-secondary"
                        : "btn btn-sm btn-solar"
                    }
                  >
                    <FileSpreadsheet className="size-3.5 shrink-0" aria-hidden="true" />
                    <span>Import .xlsx Workbook</span>
                  </button>
                  <button
                    type="button"
                    onClick={onOpenCreateSuite}
                    className="btn btn-sm btn-secondary"
                  >
                    <Plus className="size-3.5 shrink-0" aria-hidden="true" />
                    <span>Create Empty Suite</span>
                  </button>
                  <button
                    type="button"
                    disabled={importingLegacy}
                    onClick={handleImportLegacy}
                    className="btn btn-sm btn-secondary"
                  >
                    <Database className="size-3.5 shrink-0 text-bea-teal" aria-hidden="true" />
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
            </div>
          ) : activeDraft ? (
            <>
              {/* Live Draft MessageList + Left Margin Expectations */}
              <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                <MessageList
                  activeConversationId={`draft:${projectId}:${resolvedSuiteId}:${activeDraft.draftId}`}
                  messages={activeDraftTranscript.messages}
                  streaming={activeDraft.streaming}
                  initialScrollPosition="bottom"
                  showAvatars={false}
                  parseUserTokens={false}
                  scrollContainerClassName="bg-transparent"
                  renderAssistantLeftAside={renderDraftLeftAside}
                  renderAssistantFloatingActions={renderDraftFloatingActions}
                  renderMessageHeaderStart={renderDraftHeaderStart}
                  renderMessageHeaderActions={renderDraftHeaderActions}
                  renderMessageFooter={renderDraftFooter}
                  getMessageBubbleClassName={getDraftBubbleClassName}
                  renderEmptyState={renderDraftEmptyState}
                />
              </div>

              {/* Live Target Agent Composer with file/image upload */}
              <TargetAgentComposer
                projectId={projectId}
                suiteId={resolvedSuiteId}
                streaming={activeDraft.streaming}
                hasEndpoint={Boolean(overview?.has_config)}
                endpointLabel={activeEndpointLabel}
                activeEnvLabel={activeEnv.toUpperCase()}
                suiteName={activeSuite?.name}
                turnsCount={activeDraft.turns.length}
                disabled={!resolvedSuiteId}
                attachments={activeDraft.pendingAttachments}
                onAttachmentsChange={(nextAtts) =>
                  updateDraftById(activeDraft.draftId, (d) => ({
                    ...d,
                    pendingAttachments: nextAtts,
                  }))
                }
                onSend={(question, atts) =>
                  void handleSendDraftQuestion(
                    activeDraft.draftId,
                    question,
                    atts
                  )
                }
                onStop={() => handleStopDraftStream(activeDraft.draftId)}
                onResetSession={() => handleResetDraftSession(activeDraft.draftId)}
              />
            </>
          ) : !selectedCaseId ? (
            <div className="flex-1 overflow-y-auto p-6 pb-16">
              <div className="mx-auto max-w-4xl space-y-5">
                {/* Triage Header & Quick Actions */}
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-section-title">
                        {activeSuite?.name || "Suite Triage Overview"}
                      </h2>
                      <span className="tag tag-neutral py-0 font-mono text-[10px] uppercase">
                        <span>{activeEnv}</span>
                      </span>
                      {isViewingLiveRun && (
                        <span className="tag tag-info py-0 text-[10px]">
                          <span className="size-1.5 animate-pulse rounded-full bg-bea-blue" />
                          <span>Live Eval</span>
                        </span>
                      )}
                      {selectedJobId && !(isViewingLiveRun && liveSnapshot.status === "running") && (
                        <span className="tag tag-neutral py-0 text-[10px]">
                          <span>Run snapshot</span>
                        </span>
                      )}
                    </div>
                    <p className="text-muted text-xs">
                      {activeSuite?.description
                        ? activeSuite.description
                        : `${totalCases} ${
                            totalCases === 1 ? "case" : "cases"
                          } in suite · ${evaluatedCases} evaluated · Last eval ${formatRelativeTime(
                            overview?.results_updated_at
                          )}`}
                    </p>
                  </div>

                  {/* Quick Actions */}
                  <div className="flex flex-wrap items-center gap-2">
                    {overview?.has_config &&
                      (failingIds.length > 0 ? (
                        <button
                          type="button"
                          disabled={Boolean(isStartingRun)}
                          onClick={() => {
                            onStartRun({
                              suite_id: resolvedSuiteId,
                              case_ids: failingIds.join(","),
                              runs: suiteRunCount,
                              triggered_by: actorName.trim() || undefined,
                            });
                          }}
                          className="btn btn-sm btn-primary"
                        >
                          <RotateCcw
                            className="size-3.5 shrink-0"
                            aria-hidden="true"
                          />
                          <span>
                            Re-run Failing ({failingIds.length})
                            {suiteRunCount > 1 ? ` · ${suiteRunCount}x` : ""}
                          </span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={Boolean(isStartingRun) || !overview?.has_questions}
                          onClick={() => {
                            onStartRun({
                              suite_id: resolvedSuiteId,
                              runs: suiteRunCount,
                              triggered_by: actorName.trim() || undefined,
                            });
                          }}
                          className="btn btn-sm btn-primary"
                        >
                          <Play
                            className="size-3.5 shrink-0"
                            aria-hidden="true"
                          />
                          <span>
                            Run All Tests
                            {suiteRunCount > 1 ? ` (${suiteRunCount}x)` : ""}
                          </span>
                        </button>
                      ))}

                    <button
                      type="button"
                      disabled={!resolvedSuiteId}
                      onClick={handleCreateDraftCase}
                      className="btn btn-sm btn-secondary"
                    >
                      <Plus
                        className="size-3.5 shrink-0 text-solar-red"
                        aria-hidden="true"
                      />
                      <span>Add Eval Case</span>
                    </button>

                    {completedRunsCount >= 2 && (
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedHistoricalRun(null);
                          setHistoryTab("compare");
                          setLogsModalOpen(true);
                        }}
                        className="btn btn-sm btn-secondary"
                      >
                        <GitCompare
                          className="size-3.5 shrink-0 text-bea-text-secondary"
                          aria-hidden="true"
                        />
                        <span>Compare Runs</span>
                      </button>
                    )}

                    {resolvedSuiteId && (
                      <button
                        type="button"
                        onClick={() =>
                          onAskReference(`@suite:${resolvedSuiteId}`)
                        }
                        title={`Add @suite:${resolvedSuiteId} to Ask${projectName} chat`}
                        aria-label={`Ask${projectName} about suite ${activeSuite?.name || resolvedSuiteId}`}
                        className="btn btn-sm btn-solar"
                      >
                        <Sparkles
                          className="size-3.5 shrink-0"
                          aria-hidden="true"
                        />
                        <span>Ask{projectName}</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Outcome Distribution Card */}
                <div className="card space-y-3 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs font-bold tracking-wide text-bea-text-strong uppercase">
                      Outcome Distribution
                    </div>
                    <div className="font-mono text-xs text-bea-text-secondary tabular-nums">
                      {evaluatedCases}/{totalCases} evaluated
                      {evaluatedCases > 0 ? ` · ${scorePct}% overall` : ""}
                    </div>
                  </div>

                  {/* Proportional Stacked Bar */}
                  <div
                    role="img"
                    aria-label={`Pass ${passCount}, Partial ${partialCount}, Fail ${failCount}, Pending ${pendingCount} out of ${totalCases} cases`}
                    className="flex h-3 w-full overflow-hidden rounded border border-bea-border/60 bg-bea-surface-subtle"
                  >
                    {totalCases > 0 ? (
                      <>
                        {passCount > 0 && (
                          <div
                            title={`PASS: ${passCount} (${Math.round(
                              (passCount / totalCases) * 100
                            )}%)`}
                            className="h-full bg-bea-emerald transition-all"
                            style={{
                              width: `${(passCount / totalCases) * 100}%`,
                            }}
                          />
                        )}
                        {partialCount > 0 && (
                          <div
                            title={`PARTIAL: ${partialCount} (${Math.round(
                              (partialCount / totalCases) * 100
                            )}%)`}
                            className="h-full bg-solar-orange transition-all"
                            style={{
                              width: `${(partialCount / totalCases) * 100}%`,
                            }}
                          />
                        )}
                        {failCount > 0 && (
                          <div
                            title={`FAIL: ${failCount} (${Math.round(
                              (failCount / totalCases) * 100
                            )}%)`}
                            className="h-full bg-solar-red transition-all"
                            style={{
                              width: `${(failCount / totalCases) * 100}%`,
                            }}
                          />
                        )}
                        {pendingCount > 0 && (
                          <div
                            title={`PENDING: ${pendingCount} (${Math.round(
                              (pendingCount / totalCases) * 100
                            )}%)`}
                            className="h-full bg-bea-border transition-all"
                            style={{
                              width: `${(pendingCount / totalCases) * 100}%`,
                            }}
                          />
                        )}
                      </>
                    ) : null}
                  </div>

                  {/* Clickable Filter Legend */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      {(
                        [
                          ["PASS", "Pass", passCount, "text-bea-teal"],
                          ["PARTIAL", "Partial", partialCount, "text-solar-orange"],
                          ["FAIL", "Fail", failCount, "text-solar-red"],
                          [
                            "PENDING",
                            "Pending",
                            pendingCount,
                            "text-bea-text-secondary",
                          ],
                        ] as const
                      ).map(([st, label, count, toneClass]) => {
                        const isOnlyActive =
                          statusFilters.length === 1 && statusFilters[0] === st;
                        const pct =
                          totalCases > 0
                            ? Math.round((count / totalCases) * 100)
                            : 0;
                        return (
                          <button
                            key={st}
                            type="button"
                            onClick={() =>
                              setStatusFilters((prev) =>
                                prev.length === 1 && prev[0] === st ? [] : [st]
                              )
                            }
                            aria-pressed={isOnlyActive}
                            title={
                              isOnlyActive
                                ? `Clear ${label} sidebar filter`
                                : `Filter sidebar to ${label} cases (${count})`
                            }
                            className={`inline-flex items-center gap-1.5 rounded border px-2.5 py-1 text-xs transition ${
                              isOnlyActive
                                ? "border-solar-red bg-solar-red/5 font-semibold"
                                : "border-bea-border bg-bea-surface-subtle hover:border-bea-border-strong"
                            }`}
                          >
                            <span
                              className={`size-2 shrink-0 rounded-full ${getStatusDotClass(
                                st
                              )}`}
                            />
                            <span className={`font-semibold ${toneClass}`}>
                              {label}
                            </span>
                            <span className="font-mono font-bold text-bea-text-strong tabular-nums">
                              {count}
                            </span>
                            <span className="font-mono text-[11px] text-bea-text-secondary tabular-nums">
                              ({pct}%)
                            </span>
                          </button>
                        );
                      })}
                    </div>

                    {statusFilters.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setStatusFilters([])}
                        className="btn btn-sm btn-ghost text-xs"
                      >
                        <span>Clear filter</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Multi-Run Stability Stats (when N > 1 or per_run/pass@k available) */}
                {(isMultiRunSummary ||
                  typeof summary?.pass_at_k_pct === "number" ||
                  (summary?.per_run?.length ?? 0) > 1) && (
                  <div className="card space-y-3 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <FlaskConical
                          className="size-4 shrink-0 text-bea-teal"
                          aria-hidden="true"
                        />
                        <span className="text-xs font-bold tracking-wide text-bea-text-strong uppercase">
                          Multi-Run Stability
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="tag tag-neutral py-0 font-mono text-[10px]">
                          <span>{runsRequested}x runs</span>
                        </span>
                        {(summary?.flaky_count ?? 0) > 0 && (
                          <span className="tag tag-warning py-0 font-mono text-[10px]">
                            <span>{summary?.flaky_count} flaky</span>
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                      <div className="rounded-lg border border-bea-border bg-bea-surface-subtle p-3">
                        <div className="text-[11px] font-semibold text-bea-text-secondary uppercase">
                          Mean Score
                        </div>
                        <div className="mt-1 font-mono text-lg font-extrabold text-bea-text-strong tabular-nums">
                          {summary?.mean_score_pct ?? scorePct}%
                        </div>
                        <div className="mt-0.5 font-mono text-[11px] text-bea-text-secondary tabular-nums">
                          {typeof summary?.stddev_score_pct === "number"
                            ? `±${summary.stddev_score_pct}% stddev`
                            : "across runs"}
                        </div>
                      </div>

                      <div className="rounded-lg border border-bea-border bg-bea-surface-subtle p-3">
                        <div className="text-[11px] font-semibold text-bea-text-secondary uppercase">
                          pass@{runsRequested}
                        </div>
                        <div className="mt-1 font-mono text-lg font-extrabold text-bea-teal tabular-nums">
                          {typeof summary?.pass_at_k_pct === "number"
                            ? `${summary.pass_at_k_pct}%`
                            : "—"}
                        </div>
                        <div className="mt-0.5 font-mono text-[11px] text-bea-text-secondary tabular-nums">
                          {typeof summary?.pass_at_k_count === "number"
                            ? `${summary.pass_at_k_count}/${evaluatedCases} any pass`
                            : "at least 1 pass"}
                        </div>
                      </div>

                      <div className="rounded-lg border border-bea-border bg-bea-surface-subtle p-3">
                        <div className="text-[11px] font-semibold text-bea-text-secondary uppercase">
                          pass^{runsRequested}
                        </div>
                        <div className="mt-1 font-mono text-lg font-extrabold text-bea-text-strong tabular-nums">
                          {typeof summary?.pass_all_k_pct === "number"
                            ? `${summary.pass_all_k_pct}%`
                            : "—"}
                        </div>
                        <div className="mt-0.5 font-mono text-[11px] text-bea-text-secondary tabular-nums">
                          {typeof summary?.pass_all_k_count === "number"
                            ? `${summary.pass_all_k_count}/${evaluatedCases} all pass`
                            : "consistent pass"}
                        </div>
                      </div>

                      <div className="rounded-lg border border-bea-border bg-bea-surface-subtle p-3">
                        <div className="text-[11px] font-semibold text-bea-text-secondary uppercase">
                          Flaky Cases
                        </div>
                        <div
                          className={`mt-1 font-mono text-lg font-extrabold tabular-nums ${
                            (summary?.flaky_count ?? 0) > 0
                              ? "text-solar-orange"
                              : "text-bea-text-strong"
                          }`}
                        >
                          {summary?.flaky_count ?? 0}
                        </div>
                        <div className="mt-0.5 text-[11px] text-bea-text-secondary">
                          mixed run outcomes
                        </div>
                      </div>
                    </div>

                    {summary?.per_run && summary.per_run.length > 0 && (
                      <div className="flex flex-wrap items-center gap-2 border-t border-bea-border/70 pt-2.5">
                        <span className="text-[11px] font-semibold text-bea-text-secondary">
                          Per Run:
                        </span>
                        {summary.per_run.map((r) => (
                          <span
                            key={r.run_index}
                            title={`Run #${r.run_index}: ${r.pass_count} PASS, ${r.partial_count} PARTIAL, ${r.fail_count} FAIL (${r.evaluated_cases} evaluated)`}
                            className="inline-flex items-center gap-1.5 rounded border border-bea-border bg-bea-surface-subtle px-2 py-0.5 font-mono text-[11px] text-bea-text-strong tabular-nums"
                          >
                            <span className="font-bold">R{r.run_index}</span>
                            <span
                              className={getScoreToneClass(
                                r.score_pct,
                                r.evaluated_cases
                              )}
                            >
                              {r.score_pct}%
                            </span>
                            <span className="text-[10px] text-bea-text-secondary">
                              {r.pass_count}P/{r.partial_count}Pa/{r.fail_count}F
                            </span>
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Clickable Needs Attention List */}
                <div className="card overflow-hidden p-0">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-bea-border px-4 py-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-bold tracking-wide text-bea-text-strong uppercase">
                        Needs Attention
                      </span>
                      <span
                        className={`tag py-0 font-mono text-[10px] ${
                          failCount > 0
                            ? "tag-danger"
                            : partialCount > 0
                            ? "tag-warning"
                            : "tag-success"
                        }`}
                      >
                        <span>{failCount + partialCount}</span>
                      </span>
                      {failCount + partialCount > 0 && (
                        <span className="font-mono text-[11px] text-bea-text-secondary tabular-nums">
                          {failCount} FAIL · {partialCount} PARTIAL
                        </span>
                      )}
                    </div>

                    {needsAttentionCases.length > 0 &&
                      !(
                        statusFilters.length === 2 &&
                        statusFilters.includes("FAIL") &&
                        statusFilters.includes("PARTIAL")
                      ) && (
                        <button
                          type="button"
                          onClick={() => setStatusFilters(["FAIL", "PARTIAL"])}
                          className="btn btn-sm btn-ghost text-xs"
                        >
                          <span>Filter Sidebar</span>
                        </button>
                      )}
                  </div>

                  {evaluatedCases === 0 && needsAttentionCases.length === 0 ? (
                    <div className="space-y-3 p-6 text-center">
                      <p className="text-muted text-xs">
                        {isViewingLiveRun && liveSnapshot.status === "running"
                          ? "Evaluation is running — waiting for live case verdicts and triage results..."
                          : "No evaluation results recorded yet for this suite. Run an evaluation to populate triage metrics and identify failing cases."}
                      </p>
                      {overview?.has_config &&
                        overview?.has_questions &&
                        !(isViewingLiveRun && liveSnapshot.status === "running") && (
                          <div className="flex justify-center">
                            <button
                              type="button"
                              disabled={Boolean(isStartingRun)}
                              onClick={() => {
                                onStartRun({
                                  suite_id: resolvedSuiteId,
                                  runs: suiteRunCount,
                                  triggered_by: actorName.trim() || undefined,
                                });
                              }}
                              className="btn btn-sm btn-primary"
                            >
                              <Play
                                className="size-3.5 shrink-0"
                                aria-hidden="true"
                              />
                              <span>Run Initial Evaluation</span>
                            </button>
                          </div>
                        )}
                    </div>
                  ) : failCount + partialCount === 0 &&
                    needsAttentionCases.length === 0 ? (
                    <div className="flex items-center gap-3 p-5 text-xs">
                      <CheckCircle2
                        className="size-5 shrink-0 text-bea-emerald"
                        aria-hidden="true"
                      />
                      <div>
                        <div className="font-semibold text-bea-text-strong">
                          All {evaluatedCases} evaluated cases are passing
                        </div>
                        <div className="text-bea-text-secondary">
                          No failing or partial cases require attention. Select
                          any case from the left sidebar to inspect its
                          transcript.
                        </div>
                      </div>
                    </div>
                  ) : needsAttentionCases.length === 0 ? (
                    <div className="p-5 text-center text-xs text-bea-text-secondary">
                      {failCount + partialCount} failing or partial cases exist
                      in this suite. Clear sidebar filters or use the sidebar
                      filter menu to view them.
                    </div>
                  ) : (
                    <>
                      <div className="divide-y divide-bea-border">
                        {needsAttentionCases.map((c) => {
                          const st = (c.status || "PENDING").toUpperCase();
                          const pct =
                            typeof c.score === "number"
                              ? Math.round(c.score * 100)
                              : null;
                          return (
                            <button
                              key={c.id}
                              type="button"
                              onClick={() => setSelectedCaseId(c.id)}
                              className="flex w-full cursor-pointer items-center justify-between gap-4 px-4 py-3 text-left transition hover:bg-bea-surface-subtle"
                            >
                              <div className="min-w-0 flex-1 space-y-1">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span
                                    className={`size-2 shrink-0 rounded-full ${getStatusDotClass(
                                      st
                                    )}`}
                                  />
                                  <span className="font-mono text-xs font-bold text-bea-text-strong">
                                    {c.id}
                                  </span>
                                  <span
                                    className={`tag py-0 text-[10px] ${
                                      st === "FAIL"
                                        ? "tag-danger"
                                        : "tag-warning"
                                    }`}
                                  >
                                    <span>{st}</span>
                                  </span>
                                  {c.is_flaky && (
                                    <span className="tag tag-warning py-0 text-[10px]">
                                      <span>Flaky</span>
                                    </span>
                                  )}
                                  {(c.runs_count ?? 0) > 1 && (
                                    <span className="font-mono text-[11px] text-bea-text-secondary tabular-nums">
                                      {c.run_pass_count ?? 0}/{c.runs_count} pass
                                    </span>
                                  )}
                                  <span className="text-[11px] text-bea-text-secondary">
                                    {c.turn_count}{" "}
                                    {c.turn_count === 1 ? "turn" : "turns"}
                                  </span>
                                  {!effectiveJobId && c.job_id && (
                                    <span
                                      className="font-mono text-[11px] text-bea-text-secondary"
                                      title={
                                        c.updated_at
                                          ? formatRunDateTime(c.updated_at)
                                          : undefined
                                      }
                                    >
                                      · {c.job_id}
                                      {c.updated_at
                                        ? ` · ${formatRelativeTime(c.updated_at)}`
                                        : ""}
                                    </span>
                                  )}
                                </div>
                                <div className="line-clamp-1 text-xs font-medium text-bea-text-strong">
                                  {c.first_question || "(No question)"}
                                </div>
                                {c.notes && (
                                  <div className="line-clamp-1 text-[11px] text-bea-text-secondary">
                                    {c.notes}
                                  </div>
                                )}
                              </div>

                              <div className="flex shrink-0 items-center gap-2">
                                <span
                                  className={`font-mono text-sm font-extrabold tabular-nums ${getCaseScoreToneClass(
                                    c.score,
                                    c.status
                                  )}`}
                                >
                                  {pct !== null ? `${pct}%` : "—"}
                                </span>
                                <ChevronRight
                                  className="size-4 shrink-0 text-bea-text-secondary"
                                  aria-hidden="true"
                                />
                              </div>
                            </button>
                          );
                        })}
                      </div>
                      {failCount + partialCount > needsAttentionCases.length && (
                        <div className="border-t border-bea-border bg-bea-surface-subtle px-4 py-2 text-[11px] text-bea-text-secondary">
                          Showing {needsAttentionCases.length} of{" "}
                          {failCount + partialCount} failing/partial cases
                          loaded in overview. Use the sidebar search or status
                          filter to inspect more.
                        </div>
                      )}
                    </>
                  )}
                </div>
              </div>
            </div>
          ) : detailLoading && !displayCaseDetail ? (
            <div className="flex flex-1 items-center justify-center p-5">
              <div className="inline-flex items-center gap-2 text-xs text-bea-text-secondary">
                <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden="true" />
                <span>Loading case detail...</span>
              </div>
            </div>
          ) : detailError ? (
            <div className="flex-1 overflow-y-auto p-5">
              <div className="alert alert-danger mx-auto max-w-2xl text-xs">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <span>{detailError}</span>
              </div>
            </div>
          ) : !displayCaseDetail ? (
            <div className="flex-1 overflow-y-auto p-5">
              <div className="py-16 text-center text-xs text-bea-text-secondary">
                Unable to load case detail for {selectedCaseId}.
              </div>
            </div>
          ) : (
            <>
              {((promptError && !editingPromptKey) ||
                activeFollowUp?.error ||
                (activeFollowUp &&
                  activeFollowUp.turns.length > 0 &&
                  !selectedJobId)) && (
                <div className="shrink-0 space-y-1.5 border-b border-bea-border bg-bea-card px-5 py-2">
                  {promptError && !editingPromptKey && (
                    <div className="alert alert-danger items-center justify-between gap-2 py-1.5 text-xs">
                      <div className="flex items-start gap-2">
                        <AlertTriangle
                          className="mt-0.5 size-3.5 shrink-0"
                          aria-hidden="true"
                        />
                        <span>{promptError}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setPromptError(null)}
                        aria-label="Dismiss error"
                        className="btn btn-sm btn-icon btn-ghost size-6 min-h-0"
                      >
                        <X className="size-3.5 shrink-0" aria-hidden="true" />
                      </button>
                    </div>
                  )}

                  {activeFollowUp?.error && (
                    <div className="alert alert-danger items-center justify-between gap-2 py-1.5 text-xs">
                      <div className="flex items-start gap-2">
                        <AlertTriangle
                          className="mt-0.5 size-3.5 shrink-0"
                          aria-hidden="true"
                        />
                        <span>{activeFollowUp.error}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          updateFollowUpByCaseId(displayCaseDetail.id, (d) => ({
                            ...d,
                            error: null,
                          }))
                        }
                        aria-label="Dismiss follow-up error"
                        className="btn btn-sm btn-icon btn-ghost size-6 min-h-0"
                      >
                        <X className="size-3.5 shrink-0" aria-hidden="true" />
                      </button>
                    </div>
                  )}

                  {activeFollowUp &&
                    activeFollowUp.turns.length > 0 &&
                    !selectedJobId &&
                    (() => {
                      const followUpMissingCount =
                        countDraftMissingExpectations(activeFollowUp);
                      const canJudgeFollowUp =
                        !activeFollowUp.streaming &&
                        !activeFollowUp.judging &&
                        followUpMissingCount === 0 &&
                        !activeFollowUp.turns.some((t) => !t.raw_response);
                      const canSaveFollowUp =
                        !activeFollowUp.streaming &&
                        !activeFollowUp.judging &&
                        followUpMissingCount === 0;
                      return (
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
                            <span className="tag tag-warning py-0 text-[10px]">
                              Live follow-up ({activeFollowUp.turns.length}{" "}
                              {activeFollowUp.turns.length === 1
                                ? "new turn"
                                : "new turns"}
                              )
                            </span>
                            {followUpMissingCount > 0 &&
                              !activeFollowUp.streaming && (
                                <span className="inline-flex items-center gap-1 text-solar-orange">
                                  <AlertTriangle
                                    className="size-3.5 shrink-0"
                                    aria-hidden="true"
                                  />
                                  <span>
                                    {followUpMissingCount}{" "}
                                    {followUpMissingCount === 1
                                      ? "turn missing expectation"
                                      : "turns missing expectation"}
                                  </span>
                                </span>
                              )}
                            {activeFollowUp.review && (
                              <span className="inline-flex min-w-0 items-center gap-1.5 text-bea-text-primary">
                                <span
                                  className={`tag py-0 text-[10px] ${
                                    activeFollowUp.review.status === "PASS"
                                      ? "tag-success"
                                      : activeFollowUp.review.status === "PARTIAL"
                                      ? "tag-warning"
                                      : "tag-danger"
                                  }`}
                                >
                                  {activeFollowUp.review.status || "PENDING"}
                                  {typeof activeFollowUp.review.score === "number"
                                    ? ` · ${activeFollowUp.review.score}`
                                    : ""}
                                </span>
                                {activeFollowUp.review.notes && (
                                  <span
                                    className="line-clamp-1 max-w-md text-bea-text-secondary"
                                    title={activeFollowUp.review.notes}
                                  >
                                    {activeFollowUp.review.notes}
                                  </span>
                                )}
                              </span>
                            )}
                          </div>

                          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              disabled={!canJudgeFollowUp}
                              onClick={() =>
                                void handleRunFollowUpJudge(displayCaseDetail.id)
                              }
                              title={
                                followUpMissingCount > 0
                                  ? "Fill in Expected Answer & Behavior for every new turn before running Judge"
                                  : "Evaluate conversation + follow-up turns using LLM-as-a-Judge"
                              }
                              className={`btn btn-sm ${
                                activeFollowUp.review
                                  ? "btn-secondary"
                                  : "btn-primary"
                              }`}
                            >
                              {activeFollowUp.judging ? (
                                <Loader2
                                  className="size-3.5 shrink-0 animate-spin"
                                  aria-hidden="true"
                                />
                              ) : (
                                <Scale
                                  className="size-3.5 shrink-0"
                                  aria-hidden="true"
                                />
                              )}
                              <span>
                                {activeFollowUp.judging ? "Judging..." : "Judge"}
                              </span>
                            </button>

                            <button
                              type="button"
                              disabled={!canSaveFollowUp}
                              onClick={() =>
                                void handleAppendFollowUpToCase(
                                  displayCaseDetail.id
                                )
                              }
                              title={`Append follow-up turns to ${displayCaseDetail.id}`}
                              className={`btn btn-sm ${
                                canSaveFollowUp ? "btn-solar" : "btn-secondary"
                              }`}
                            >
                              <Save
                                className="size-3.5 shrink-0"
                                aria-hidden="true"
                              />
                              <span>Append to {displayCaseDetail.id}</span>
                            </button>

                            <button
                              type="button"
                              disabled={!canSaveFollowUp}
                              onClick={() =>
                                openSaveVariationModal(displayCaseDetail.id)
                              }
                              title={`Save ${displayCaseDetail.id} + follow-up turns as a new Eval Case`}
                              className="btn btn-sm btn-secondary"
                            >
                              <Plus
                                className="size-3.5 shrink-0"
                                aria-hidden="true"
                              />
                              <span>Save as Variation...</span>
                            </button>

                            <button
                              type="button"
                              onClick={() =>
                                handleResetFollowUpSession(displayCaseDetail.id)
                              }
                              title="Discard unsaved follow-up turns"
                              aria-label="Discard follow-up turns"
                              className="btn btn-sm btn-secondary text-solar-red hover:border-solar-red/50"
                            >
                              <Trash2
                                className="size-3.5 shrink-0"
                                aria-hidden="true"
                              />
                              <span>Discard</span>
                            </button>
                          </div>
                        </div>
                      );
                    })()}
                </div>
              )}

              <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                <MessageList
                  activeConversationId={`case:${displayCaseDetail.id}:${activeIteration?.run_index ?? "latest"}`}
                  messages={caseTranscript.messages}
                  streaming={Boolean(
                    activeFollowUp?.streaming ||
                      combinedSavedTurns.some(
                        (t) => "streaming" in t && t.streaming
                      )
                  )}
                  initialScrollPosition="top"
                  showAvatars={false}
                  parseUserTokens={false}
                  scrollContainerClassName="bg-transparent"
                  renderAssistantLeftAside={renderCaseLeftAside}
                  renderAssistantFloatingActions={renderCaseFloatingActions}
                  renderMessageHeaderStart={renderCaseHeaderStart}
                  renderMessageHeaderActions={renderCaseHeaderActions}
                  renderMessageFooter={renderCaseFooter}
                  getMessageBubbleClassName={getCaseBubbleClassName}
                />
              </div>

              <TargetAgentComposer
                projectId={projectId}
                suiteId={resolvedSuiteId}
                streaming={Boolean(activeFollowUp?.streaming)}
                hasEndpoint={Boolean(overview?.has_config)}
                endpointLabel={activeEndpointLabel}
                activeEnvLabel={activeEnv.toUpperCase()}
                suiteName={activeSuite?.name}
                turnsCount={activeFollowUp?.turns.length ?? 0}
                disabled={
                  !resolvedSuiteId || Boolean(selectedJobId) || isViewingLiveRun
                }
                placeholder={
                  selectedJobId
                    ? "Return to Latest run snapshot to send live follow-up turns..."
                    : isViewingLiveRun
                      ? "Wait for live eval run to finish (or view prior latest) to send follow-up turns..."
                      : "Send a follow-up turn or variation, drop/paste files, or @ for fixtures / gs:// URIs..."
                }
                attachments={activeFollowUp?.pendingAttachments || []}
                onAttachmentsChange={(nextAtts) => {
                  const cid = displayCaseDetail.id;
                  setSavedCaseFollowUps((prev) => {
                    const existing = prev[cid] || {
                      ...createDraftCase([], []),
                      draftId: cid,
                      tags: displayCaseDetail.tags || [],
                    };
                    return {
                      ...prev,
                      [cid]: { ...existing, pendingAttachments: nextAtts },
                    };
                  });
                }}
                onSend={(question, atts) =>
                  void handleSendFollowUpQuestion(
                    displayCaseDetail.id,
                    question,
                    atts
                  )
                }
                onStop={() => handleStopFollowUpStream(displayCaseDetail.id)}
                onResetSession={() =>
                  handleResetFollowUpSession(displayCaseDetail.id)
                }
              />
            </>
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
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedLatestInHistory(true);
                      setSelectedHistoricalRun(null);
                    }}
                    className={`w-full cursor-pointer rounded-lg border px-2.5 py-2 text-left text-xs transition ${
                      selectedLatestInHistory
                        ? "border-solar-red bg-bea-card shadow-2xs ring-1 ring-solar-red/20"
                        : "border-bea-border bg-bea-card hover:border-bea-border-strong"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex min-w-0 items-center gap-1.5 font-bold text-bea-text-strong">
                        <Layers
                          className="size-3.5 shrink-0 text-solar-red"
                          aria-hidden="true"
                        />
                        <span className="truncate">
                          Latest Results (All Runs)
                        </span>
                      </span>
                      {!selectedJobId &&
                        overview?.summary &&
                        overview.summary.evaluated_cases > 0 && (
                          <span
                            className={`shrink-0 font-mono text-[11px] font-bold tabular-nums ${getScoreToneClass(
                              overview.summary.score_pct,
                              overview.summary.evaluated_cases
                            )}`}
                          >
                            {overview.summary.score_pct}%
                          </span>
                        )}
                    </div>
                    <div className="mt-1 text-[11px] text-bea-text-secondary">
                      Per-case latest verdict across all runs
                    </div>
                  </button>
                  <CurrentSessionStreamButton
                    evalLogStore={evalLogStore}
                    isSelected={
                      !selectedLatestInHistory && selectedHistoricalRun === null
                    }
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

                          {/* Row 2: Flat metadata (timestamp · actor · Nx · git sha · case filter) */}
                          <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-bea-text-secondary">
                            <span>{formatRunTimeLabel(r.started_at)}</span>
                            {r.triggered_by && (
                              <span className="inline-flex items-center gap-1 text-bea-text-primary">
                                <span>·</span>
                                <User
                                  className="size-3.5 shrink-0"
                                  aria-hidden="true"
                                />
                                <span>{r.triggered_by}</span>
                              </span>
                            )}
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
                              onClick={() => {
                                setViewPriorDuringRun(false);
                                onSelectJobId?.(
                                  isViewingSnapshot ? "" : r.job_id
                                );
                                setLogsModalOpen(false);
                              }}
                              title={
                                isViewingSnapshot
                                  ? "Snapshot loaded in dashboard (click to return to latest)"
                                  : r.status === "running"
                                    ? `View live run ${r.job_id} in dashboard`
                                    : `Load snapshot ${r.job_id} in dashboard`
                              }
                              aria-label={
                                isViewingSnapshot
                                  ? `Unload snapshot ${r.job_id}`
                                  : r.status === "running"
                                    ? `View live run ${r.job_id}`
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

                {/* Right Pane: Merged Latest Summary OR Log Output */}
                {selectedLatestInHistory && resolvedSuiteId ? (
                  <div className="col-span-2 flex min-h-0 flex-col overflow-hidden">
                    <LatestRunSummaryPane
                      projectId={projectId}
                      suiteId={resolvedSuiteId}
                      activeEnv={activeEnv}
                      overviewSummary={!selectedJobId ? overview?.summary : null}
                      selectedJobId={selectedJobId}
                      overviewVersion={overviewVersion}
                      onJumpToCase={jumpToCaseSnapshot}
                      onLoadLatestInDashboard={() => {
                        onSelectJobId?.("");
                        setLogsModalOpen(false);
                      }}
                    />
                  </div>
                ) : (
                  <div className="log-panel col-span-2 flex min-h-0 flex-col p-4 font-mono text-[11px] leading-5">
                    <EvalLogViewer
                      evalLogStore={evalLogStore}
                      selectedHistoricalRun={selectedHistoricalRun}
                      loadingRunLogs={loadingRunLogs}
                    />
                  </div>
                )}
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
        caseId={displayCaseDetail?.id || selectedCaseId || ""}
        selectedJobId={selectedJobId}
        onSelectSnapshot={(jobId) => {
          const targetId = displayCaseDetail?.id || selectedCaseId;
          if (targetId) {
            jumpToCaseSnapshot(targetId, jobId);
          }
        }}
      />
      {/* Save Draft Case or Saved-Case Variation to Eval Suite Modal */}
      {promoteModalOpen &&
        (promotingDraft ||
          (promotingSavedCaseId && promotingFollowUp && displayCaseDetail)) &&
        (() => {
          const isVariation = Boolean(
            promotingSavedCaseId && promotingFollowUp && displayCaseDetail
          );
          const modalTitle = isVariation
            ? `Save ${promotingSavedCaseId} Variation to Eval Cases`
            : `Save ${promotingDraft?.draftId || "Draft"} to Eval Cases`;
          const turnCount = isVariation
            ? combinedSavedTurns.length
            : promotingDraft?.turns.length ?? 0;
          const reviewSnapshot = isVariation
            ? promotingFollowUp?.review
            : promotingDraft?.review;
          const closePromoteModal = () => {
            setPromoteModalOpen(false);
            setPromotingSavedCaseId("");
          };
          return (
            <div
              onClick={() => {
                if (!promotingCase) closePromoteModal();
              }}
              className="modal-backdrop"
            >
              <div
                role="dialog"
                aria-modal="true"
                aria-label={modalTitle}
                onClick={(e) => e.stopPropagation()}
                className="modal-panel max-w-lg overflow-hidden p-0"
              >
                <div className="flex items-center justify-between gap-2 border-b border-bea-border px-5 py-3.5">
                  <div className="flex items-center gap-2">
                    <Save
                      className="size-4 shrink-0 text-solar-red"
                      aria-hidden="true"
                    />
                    <h3 className="text-section-title">{modalTitle}</h3>
                  </div>
                  <button
                    type="button"
                    disabled={promotingCase}
                    onClick={closePromoteModal}
                    aria-label="Close save modal"
                    className="btn btn-sm btn-icon btn-ghost"
                  >
                    <X className="size-4 shrink-0" aria-hidden="true" />
                  </button>
                </div>

                <form
                  onSubmit={(e) => void handlePromoteDraftCase(e)}
                  className="space-y-4 p-5"
                >
                  <div className="space-y-1.5">
                    <label
                      htmlFor="promote-case-id"
                      className="block text-xs font-semibold text-bea-text-strong"
                    >
                      Case ID <span className="text-solar-red">*</span>
                    </label>
                    <input
                      id="promote-case-id"
                      type="text"
                      required
                      value={promoteCaseId}
                      disabled={promotingCase}
                      onChange={(e) => setPromoteCaseId(e.target.value)}
                      placeholder="e.g. PG-001"
                      className="input font-mono text-xs"
                    />
                    <p className="text-[11px] text-bea-text-secondary">
                      Saves all {turnCount}{" "}
                      {turnCount === 1 ? "turn" : "turns"} and their expectations
                      into suite{" "}
                      <span className="font-semibold text-bea-text-strong">
                        {activeSuite?.name || resolvedSuiteId}
                      </span>
                      .
                    </p>
                  </div>

                  <div className="space-y-1.5">
                    <label
                      htmlFor="promote-tags"
                      className="block text-xs font-semibold text-bea-text-strong"
                    >
                      Tags (optional, comma-separated)
                    </label>
                    <input
                      id="promote-tags"
                      type="text"
                      value={promoteTagsInput}
                      disabled={promotingCase}
                      onChange={(e) => setPromoteTagsInput(e.target.value)}
                      placeholder="playground, regression"
                      className="input text-xs"
                    />
                  </div>

                  <label className="flex cursor-pointer items-center gap-2 text-xs text-bea-text-strong select-none">
                    <input
                      type="checkbox"
                      checked={promoteOverwrite}
                      disabled={promotingCase}
                      onChange={(e) => setPromoteOverwrite(e.target.checked)}
                      className="checkbox"
                    />
                    <span>
                      Overwrite if an eval case with this ID already exists
                    </span>
                  </label>

                  {reviewSnapshot && (
                    <div className="alert alert-info py-2 text-xs">
                      <Info
                        className="mt-0.5 size-4 shrink-0 text-bea-blue"
                        aria-hidden="true"
                      />
                      <span>
                        Latest Judge result (
                        <span className="font-mono font-semibold">
                          {reviewSnapshot.status}
                          {typeof reviewSnapshot.score === "number"
                            ? ` · ${reviewSnapshot.score}`
                            : ""}
                        </span>
                        ) will be saved as an initial snapshot alongside the
                        case.
                      </span>
                    </div>
                  )}

                  {promoteError && (
                    <div className="alert alert-danger py-2 text-xs">
                      <AlertTriangle
                        className="mt-0.5 size-4 shrink-0"
                        aria-hidden="true"
                      />
                      <span>{promoteError}</span>
                    </div>
                  )}

                  <div className="flex items-center justify-end gap-2 border-t border-bea-border pt-3">
                    <button
                      type="button"
                      disabled={promotingCase}
                      onClick={closePromoteModal}
                      className="btn btn-sm btn-secondary"
                    >
                      <span>Cancel</span>
                    </button>
                    <button
                      type="submit"
                      disabled={promotingCase || !promoteCaseId.trim()}
                      className="btn btn-sm btn-solar"
                    >
                      {promotingCase ? (
                        <Loader2
                          className="size-3.5 shrink-0 animate-spin"
                          aria-hidden="true"
                        />
                      ) : (
                        <Save
                          className="size-3.5 shrink-0"
                          aria-hidden="true"
                        />
                      )}
                      <span>
                        {promotingCase ? "Saving..." : "Save Eval Case"}
                      </span>
                    </button>
                  </div>
                </form>
              </div>
            </div>
          );
        })()}
    </section>
  );
}
