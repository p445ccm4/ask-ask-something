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
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Database,
  Download,
  FileCode2,
  FileJson,
  FileSpreadsheet,
  FileText,
  FlaskConical,
  GitCommitHorizontal,
  GitCompare,
  History,
  Info,
  Layers,
  ListChecks,
  Loader2,
  PanelLeftClose,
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
  User,
  X,
  XCircle,
} from "lucide-react";
import { ActiveJobsPopover } from "@/components/ActiveJobsPopover";
import { CaseEvalHistoryModal } from "@/components/CaseEvalHistoryModal";
import { CompareRunsPanel } from "@/components/CompareRunsPanel";
import {
  EvalArtifactPreview,
  resolveArtifactWebUrl,
} from "@/components/EvalArtifactPreview";
import {
  EvalTranscriptCanvas,
  TRANSCRIPT_FLOATING_ACTION_BTN_CLASS,
} from "@/components/EvalTranscriptCanvas";
import { ExpectationCommentCard } from "@/components/ExpectationCommentCard";
import { LatestRunSummaryPane } from "@/components/LatestRunSummaryPane";
import { LiveRunBanner } from "@/components/LiveRunBanner";
import { RunResultsDetail } from "@/components/RunResultsDetail";
import { SuiteSwitcher } from "@/components/SuiteSwitcher";
import { TargetAgentComposer } from "@/components/TargetAgentComposer";
import { LinkifiedText } from "@ag-workbench/components/LinkifiedText";
import { apiUrl } from "@/lib/basePath";
import {
  buildCaseExportJson,
  buildCaseTranscriptMarkdown,
  sanitizeFilenamePart,
  triggerTextFileDownload,
} from "@/lib/caseExport";
import {
  formatCaseTotalScoreLabel,
  formatScoreUnit,
} from "@/lib/caseScoreDisplay";
import {
  createDraftCase,
  createDraftFromCase,
  filterDraftCases,
  hasCompletedAgentResponse,
  mergeDraftTurnsForApi,
  removeTurnFromDraft,
  suggestPromoteCaseId,
  type DraftCaseRecord,
} from "@/lib/draftCases";
import { detectEndpointTarget } from "@/lib/endpointTarget";
import { readEvalActorName, writeEvalActorName } from "@/lib/evalActor";
import type { EvalRunStore } from "@/lib/evalRunStore";
import {
  formatRelativeTime,
  formatRunDateTime,
  formatRunTimeLabel,
} from "@/lib/evalFormat";
import {
  getTurnExpectation,
  turnsToChatMessages,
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
  onOpenEditSuite?: (suiteId: string) => void;
  onOpenImportXlsx: () => void;
}

type StatusValue = "FAIL" | "PARTIAL" | "PASS" | "PENDING";
const ALL_STATUSES: StatusValue[] = ["FAIL", "PARTIAL", "PASS", "PENDING"];
const RUN_PRESETS = [1, 3, 5, 10] as const;
type TurnFilter = "ALL" | "MULTI" | "SINGLE";
type SortBy = "ORDER" | "STATUS" | "ID";
const COMMENTS_COLUMN_STORAGE_KEY = "askWorkbench.showCommentsColumn";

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

function getSidebarCardToneClass(
  status: string | undefined,
  isSelected: boolean,
  isLive = false,
  isDraft = false
): string {
  const s = (status || "PENDING").toUpperCase();
  const borderKind = isDraft ? "border-dashed" : "";
  if (isLive) {
    return isSelected
      ? `border-solar-orange ${borderKind} border-l-4 bg-bea-card shadow-xs ring-1 ring-solar-orange/20`
      : `border-solar-orange/60 ${borderKind} bg-bea-card hover:border-solar-orange`;
  }
  if (s === "PASS") {
    return isSelected
      ? `border-bea-emerald ${borderKind} border-l-4 bg-bea-card shadow-xs ring-1 ring-bea-emerald/20`
      : `border-bea-emerald/45 ${borderKind} bg-bea-card hover:border-bea-emerald/80`;
  }
  if (s === "PARTIAL") {
    return isSelected
      ? `border-solar-orange ${borderKind} border-l-4 bg-bea-card shadow-xs ring-1 ring-solar-orange/20`
      : `border-solar-orange/50 ${borderKind} bg-bea-card hover:border-solar-orange`;
  }
  if (s === "FAIL") {
    return isSelected
      ? `border-solar-red ${borderKind} border-l-4 bg-bea-card shadow-xs ring-1 ring-solar-red/20`
      : `border-solar-red/45 ${borderKind} bg-bea-card hover:border-solar-red/80`;
  }
  return isSelected
    ? `border-bea-border-strong ${borderKind} border-l-4 bg-bea-card shadow-xs ring-1 ring-bea-border-strong/25`
    : `border-bea-border ${borderKind} bg-bea-card hover:border-bea-border-strong`;
}

function renderStatusSemanticIcon(status?: string, sizeClass = "size-3.5") {
  const s = (status || "PENDING").toUpperCase();
  if (s === "PASS") {
    return (
      <CheckCircle2
        className={`${sizeClass} shrink-0 text-bea-emerald`}
        aria-hidden="true"
      />
    );
  }
  if (s === "PARTIAL") {
    return (
      <AlertCircle
        className={`${sizeClass} shrink-0 text-solar-orange`}
        aria-hidden="true"
      />
    );
  }
  if (s === "FAIL") {
    return (
      <XCircle
        className={`${sizeClass} shrink-0 text-solar-red`}
        aria-hidden="true"
      />
    );
  }
  return (
    <Clock
      className={`${sizeClass} shrink-0 text-bea-text-secondary`}
      aria-hidden="true"
    />
  );
}

function getStatusScoreTextClass(status?: string): string {
  const s = (status || "PENDING").toUpperCase();
  if (s === "PASS") return "text-bea-teal";
  if (s === "PARTIAL") return "text-solar-orange";
  if (s === "FAIL") return "text-solar-red";
  return "text-bea-text-secondary";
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
  onOpenEditSuite,
  onOpenImportXlsx,
}: EvalDashboardProps) {
  const liveSnapshot = useSyncExternalStore(
    evalRunStore.subscribe,
    evalRunStore.getSnapshot,
    evalRunStore.getSnapshot
  );
  const [viewPriorDuringRun, setViewPriorDuringRun] = useState(false);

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
  // Dropdown & popover open states
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [runMenuOpen, setRunMenuOpen] = useState(false);
  const [sidebarFilterOpen, setSidebarFilterOpen] = useState(false);
  const [detailRunMenuOpen, setDetailRunMenuOpen] = useState(false);
  const [detailExportMenuOpen, setDetailExportMenuOpen] = useState(false);
  const [draftActionMenuOpen, setDraftActionMenuOpen] = useState(false);
  const [showCommentsColumn, setShowCommentsColumn] = useState(true);

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(COMMENTS_COLUMN_STORAGE_KEY);
      if (saved === "false") {
        setShowCommentsColumn(false);
      } else if (saved === "true") {
        setShowCommentsColumn(true);
      }
    } catch {
      // ignore storage errors
    }
  }, []);

  const toggleCommentsColumn = useCallback(() => {
    setShowCommentsColumn((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(
          COMMENTS_COLUMN_STORAGE_KEY,
          next ? "true" : "false"
        );
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }, []);

  // Arbitrary N-run controls (never hardcoded to 5x)
  const [suiteRunCount, setSuiteRunCount] = useState<number>(1);
  const [caseRunCount, setCaseRunCount] = useState<number>(1);

  const exportMenuRef = useRef<HTMLDivElement | null>(null);
  const runMenuRef = useRef<HTMLDivElement | null>(null);
  const sidebarFilterRef = useRef<HTMLDivElement | null>(null);
  const detailRunMenuRef = useRef<HTMLDivElement | null>(null);
  const detailExportMenuRef = useRef<HTMLDivElement | null>(null);
  const draftActionMenuRef = useRef<HTMLDivElement | null>(null);

  // Unsaved client-side Draft Cases (Playground mode)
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

  // AI review expansion state in Cases view
  const [judgeSummaryExpanded, setJudgeSummaryExpanded] = useState(false);

  // Inline Tags editing (Playground draft & Latest Result case)
  const [editingDraftTags, setEditingDraftTags] = useState(false);
  const [draftTagsInput, setDraftTagsInput] = useState("");
  const [editingCaseTags, setEditingCaseTags] = useState(false);
  const [caseTagsInput, setCaseTagsInput] = useState("");
  const [savingCaseTags, setSavingCaseTags] = useState(false);

  // In-place Expected Answer edits on Latest Result cases
  const [caseDraftExpectations, setCaseDraftExpectations] = useState<
    Record<number, string>
  >({});
  const [caseSaveState, setCaseSaveState] = useState<
    Record<number, { saving: boolean; error: string | null }>
  >({});

  // Inline user prompt editing (Playground mode & Latest Result in-place edit)
  const [editingPromptKey, setEditingPromptKey] = useState<string | null>(null);
  const [editingPromptText, setEditingPromptText] = useState("");
  const [savingPrompt, setSavingPrompt] = useState(false);
  const [promptError, setPromptError] = useState<string | null>(null);

  // Save/Promote modal for promoting an unsaved Playground draft to SQLite
  const [promoteModalOpen, setPromoteModalOpen] = useState(false);
  const [promotingDraftId, setPromotingDraftId] = useState<string>("");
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
  const [iterStatusFilter, setIterStatusFilter] = useState<
    "ALL" | "PASS" | "PARTIAL" | "FAIL"
  >("ALL");
  const [showAllPerRun, setShowAllPerRun] = useState(false);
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

  // Run History, Results & Compare modal
  const [logsModalOpen, setLogsModalOpen] = useState(false);
  const [historyTab, setHistoryTab] = useState<"logs" | "compare">("logs");
  const [selectedModalRunId, setSelectedModalRunId] = useState<string>("");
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
  const isLiveBannerVisible = Boolean(
    liveSnapshot.status !== "idle" &&
      (liveSnapshot.status === "running" || !liveSnapshot.bannerDismissed) &&
      (!liveSnapshot.suiteId ||
        !resolvedSuiteId ||
        liveSnapshot.suiteId === resolvedSuiteId)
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
    setDraftActionMenuOpen(false);
  }, []);

  // Outside-click & Escape dismissal for all dropdowns/popovers
  useEffect(() => {
    const anyOpen =
      exportMenuOpen ||
      runMenuOpen ||
      sidebarFilterOpen ||
      detailRunMenuOpen ||
      detailExportMenuOpen ||
      draftActionMenuOpen;
    if (!anyOpen) return;

    const refs = [
      exportMenuRef,
      runMenuRef,
      sidebarFilterRef,
      detailRunMenuRef,
      detailExportMenuRef,
      draftActionMenuRef,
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
    draftActionMenuOpen,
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

  // Reset selection & unsaved draft cases when project/env/suite changes
  useEffect(() => {
    setSelectedCaseId("");
    setCaseDetail(null);
    setLegacyMessage(null);
    for (const ctrl of Object.values(draftAbortRefs.current)) {
      ctrl.abort();
    }
    draftAbortRefs.current = {};
    setDraftCases([]);
    setPromoteModalOpen(false);
    setPromotingDraftId("");
    setEditingDraftTags(false);
    setEditingPromptKey(null);
    setPromptError(null);
    setDraftActionMenuOpen(false);
  }, [projectId, activeEnv, resolvedSuiteId]);

  // Abort all in-flight draft streams on unmount
  useEffect(() => {
    const aborts = draftAbortRefs.current;
    return () => {
      for (const ctrl of Object.values(aborts)) {
        ctrl.abort();
      }
    };
  }, []);

  // Reset inline edit state when selected case, job snapshot, or suite changes
  useEffect(() => {
    setJudgeSummaryExpanded(false);
    setEditingDraftTags(false);
    setEditingCaseTags(false);
    setCaseDraftExpectations({});
    setCaseSaveState({});
    setEditingPromptKey(null);
    setEditingPromptText("");
    setPromptError(null);
    setDraftActionMenuOpen(false);
    setSelectedIterRun(null);
  }, [selectedCaseId, selectedJobId, resolvedSuiteId]);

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
    setIterStatusFilter("ALL");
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

  const openRunHistoryModal = useCallback(
    (tab: "logs" | "compare" = "logs") => {
      setHistoryTab(tab);
      setSelectedLatestInHistory(false);
      if (tab === "logs") {
        const runsList = overview?.runs || [];
        const defaultRun =
          (selectedJobId
            ? runsList.find((r) => r.job_id === selectedJobId)
            : null) ||
          runsList[0] ||
          null;
        setSelectedModalRunId(defaultRun ? defaultRun.job_id : "");
      }
      setLogsModalOpen(true);
    },
    [selectedJobId, overview?.runs]
  );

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
        if (selectedModalRunId === run.job_id) {
          setSelectedModalRunId("");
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

  const activeModalRun = useMemo(() => {
    if (selectedModalRunId) {
      return (
        (overview?.runs || []).find((r) => r.job_id === selectedModalRunId) ||
        null
      );
    }
    return null;
  }, [selectedModalRunId, overview?.runs]);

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

  // Fork current saved/snapshot case into Playground Draft on the same page
  const handleOpenCaseInPlayground = useCallback(() => {
    if (!displayCaseDetail) return;
    closeAllMenus();
    const nextDraft = createDraftFromCase(
      displayCaseDetail,
      visibleTurns,
      draftCasesRef.current,
      cases
    );
    setDraftCases((prev) => [nextDraft, ...prev]);
    setSelectedCaseId(nextDraft.draftId);
    setSidebarCollapsed(false);
  }, [closeAllMenus, displayCaseDetail, visibleTurns, cases]);

  // In-place editing is enabled on Latest Result (non-live, non-snapshot);
  // Legacy Run Snapshots stay strictly read-only.
  const canEditCaseInPlace = Boolean(
    displayCaseDetail && !selectedJobId && !isViewingLiveRun
  );

  // Case Detail MessageList adapter
  const caseTranscript = useMemo(
    () => turnsToChatMessages<EvalTurnResult>(visibleTurns),
    [visibleTurns]
  );

  const isDraftBusy = Boolean(activeDraft?.streaming || activeDraft?.judging);

  const patchActiveCase = useCallback(
    async (
      caseId: string,
      payload: { tags?: string[]; turns?: Array<Record<string, unknown>> }
    ) => {
      if (!projectId || !resolvedSuiteId) return null;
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
      if (
        !projectId ||
        !resolvedSuiteId ||
        !displayCaseDetail ||
        selectedJobId ||
        isViewingLiveRun
      ) {
        return;
      }
      const baseTurns = displayCaseDetail.turns || [];
      if (!baseTurns.some((t) => t.turn === turnNum)) return;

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
      isViewingLiveRun,
      caseDraftExpectations,
      patchActiveCase,
    ]
  );

  const handleSaveCaseTagsList = useCallback(
    async (nextTags: string[]) => {
      if (
        !projectId ||
        !resolvedSuiteId ||
        !displayCaseDetail ||
        selectedJobId ||
        isViewingLiveRun
      ) {
        return;
      }
      setSavingCaseTags(true);
      try {
        await patchActiveCase(displayCaseDetail.id, { tags: nextTags });
        setEditingCaseTags(false);
      } catch (err) {
        setPromptError(err instanceof Error ? err.message : String(err));
      } finally {
        setSavingCaseTags(false);
      }
    },
    [
      projectId,
      resolvedSuiteId,
      displayCaseDetail,
      selectedJobId,
      isViewingLiveRun,
      patchActiveCase,
    ]
  );

  const handleSaveCaseTurnPromptInPlace = useCallback(
    async (turnNum: number) => {
      if (
        !projectId ||
        !resolvedSuiteId ||
        !displayCaseDetail ||
        selectedJobId ||
        isViewingLiveRun
      ) {
        return;
      }
      const trimmed = editingPromptText.trim();
      if (!trimmed) {
        setPromptError("Prompt cannot be empty.");
        return;
      }
      const baseTurns = displayCaseDetail.turns || [];
      const currentQuestion = (
        baseTurns.find((t) => t.turn === turnNum)?.question || ""
      ).trim();
      if (trimmed === currentQuestion) {
        setEditingPromptKey(null);
        setPromptError(null);
        return;
      }
      const updatedTurns = baseTurns.map((t) => ({
        turn: t.turn,
        question: t.turn === turnNum ? trimmed : t.question,
        expected: (
          caseDraftExpectations[t.turn] ?? getTurnExpectation(t)
        ).trim(),
        ...(t.attachments && t.attachments.length > 0
          ? { attachments: t.attachments }
          : {}),
      }));
      const canReplayTurn =
        turnNum > 1 &&
        turnNum === baseTurns.length &&
        Boolean(baseTurns[turnNum - 2]?.raw_response);
      setSavingPrompt(true);
      setPromptError(null);
      try {
        const targetCaseId = displayCaseDetail.id;
        await patchActiveCase(targetCaseId, { turns: updatedTurns });
        setCaseDraftExpectations({});
        setSelectedIterRun(null);
        setEditingPromptKey(null);
        if (overview?.has_config) {
          onStartRun({
            suite_id: resolvedSuiteId,
            case_ids: targetCaseId,
            ...(canReplayTurn ? { turn: turnNum } : {}),
            triggered_by: actorName.trim() || undefined,
          });
        }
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
      isViewingLiveRun,
      editingPromptText,
      caseDraftExpectations,
      patchActiveCase,
      overview?.has_config,
      onStartRun,
      actorName,
    ]
  );

  const handleDeleteCaseTurnInPlace = useCallback(
    async (turnNum: number) => {
      if (
        !projectId ||
        !resolvedSuiteId ||
        !displayCaseDetail ||
        selectedJobId ||
        isViewingLiveRun
      ) {
        return;
      }
      const baseTurns = displayCaseDetail.turns || [];
      if (baseTurns.length <= 1) return;
      const remainingTurns = baseTurns
        .filter((t) => t.turn !== turnNum)
        .map((t) => ({
          turn: t.turn,
          question: t.question,
          expected: (
            caseDraftExpectations[t.turn] ?? getTurnExpectation(t)
          ).trim(),
          ...(t.attachments && t.attachments.length > 0
            ? { attachments: t.attachments }
            : {}),
        }));
      setSavingPrompt(true);
      setPromptError(null);
      try {
        const targetCaseId = displayCaseDetail.id;
        await patchActiveCase(targetCaseId, { turns: remainingTurns });
        setCaseDraftExpectations({});
        setSelectedIterRun(null);
        setEditingPromptKey(null);
        if (overview?.has_config) {
          onStartRun({
            suite_id: resolvedSuiteId,
            case_ids: targetCaseId,
            triggered_by: actorName.trim() || undefined,
          });
        }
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
      isViewingLiveRun,
      caseDraftExpectations,
      patchActiveCase,
      overview?.has_config,
      onStartRun,
      actorName,
    ]
  );

  const renderInlinePromptEditor = useCallback(
    (
      originalText: string,
      onSave: () => void | Promise<void>,
      options?: { saveLabel?: string; busy?: boolean }
    ) => {
      const busy = options?.busy ?? isDraftBusy;
      const saveLabel = options?.saveLabel ?? "Save & Replay";
      const trimmedDraft = editingPromptText.trim();
      const isEmpty = trimmedDraft.length === 0;
      const isDirty = trimmedDraft !== originalText.trim();
      return (
        <div
          onClick={(e) => e.stopPropagation()}
          className="mt-1 space-y-1.5 rounded-lg border border-white/35 bg-bea-card p-2 text-bea-text-strong shadow-xs"
        >
          <textarea
            rows={3}
            autoFocus
            value={editingPromptText}
            disabled={busy}
            onChange={(e) => {
              setEditingPromptText(e.target.value);
              if (promptError) setPromptError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape" && !busy) {
                e.preventDefault();
                setEditingPromptKey(null);
                setPromptError(null);
              } else if (
                e.key === "Enter" &&
                (e.metaKey || e.ctrlKey) &&
                !busy &&
                !isEmpty &&
                isDirty
              ) {
                e.preventDefault();
                void onSave();
              }
            }}
            placeholder="Edit user prompt..."
            className={`textarea min-h-[4.25rem] bg-bea-card px-2 py-1.5 text-xs leading-relaxed ${
              isEmpty ? "border-solar-orange/75 focus:border-solar-orange" : ""
            }`}
          />
          {promptError && (
            <div className="text-[11px] font-medium text-solar-red">
              {promptError}
            </div>
          )}
          <div className="flex items-center justify-end gap-1.5 pt-0.5">
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setEditingPromptKey(null);
                setPromptError(null);
              }}
              className="btn btn-sm btn-ghost h-6 min-h-0 px-2 text-[11px]"
            >
              <X className="size-3.5 shrink-0" aria-hidden="true" />
              <span>Cancel</span>
            </button>
            <button
              type="button"
              disabled={busy || isEmpty || !isDirty}
              onClick={() => void onSave()}
              className="btn btn-sm btn-primary h-6 min-h-0 px-2 text-[11px]"
            >
              {busy ? (
                <Loader2
                  className="size-3.5 shrink-0 animate-spin"
                  aria-hidden="true"
                />
              ) : (
                <Check className="size-3.5 shrink-0" aria-hidden="true" />
              )}
              <span>{busy ? "Saving..." : saveLabel}</span>
            </button>
          </div>
        </div>
      );
    },
    [editingPromptText, isDraftBusy, promptError]
  );

  const renderClickablePromptBody = useCallback(
    (text: string, onStartEdit: () => void) => (
      <div
        role="button"
        tabIndex={0}
        title="Click to edit prompt"
        aria-label="Edit prompt"
        onClick={(e) => {
          if ((e.target as HTMLElement).closest("a")) return;
          onStartEdit();
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onStartEdit();
          }
        }}
        className="group/prompt -mx-1.5 -my-1 cursor-pointer rounded-md border border-transparent px-1.5 py-1 text-left transition-colors hover:border-white/35 hover:bg-white/10 focus-visible:border-white/60 focus-visible:outline-none"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1 whitespace-pre-wrap break-words">
            {text ? (
              <LinkifiedText
                text={text}
                linkClassName="underline decoration-white/80 underline-offset-2 hover:decoration-white break-all"
              />
            ) : (
              <span className="italic text-white/75">Empty prompt</span>
            )}
          </div>
          <Pencil
            className="mt-0.5 size-3 shrink-0 text-white/85 opacity-0 transition-opacity group-hover/prompt:opacity-100 group-focus-visible/prompt:opacity-100"
            aria-hidden="true"
          />
        </div>
      </div>
    ),
    []
  );

  const renderCaseLeftAside = useCallback(
    (_msg: ChatMessage, idx: number) => {
      const meta = caseTranscript.metaByMsgIndex[idx];
      if (!meta || !displayCaseDetail) return null;
      const { turn, turnNumber } = meta;
      const baseTurn =
        (displayCaseDetail.turns || []).find((t) => t.turn === turnNumber) ||
        turn;
      const baseExpected = getTurnExpectation(baseTurn);
      const saveInfo = caseSaveState[turnNumber];
      return (
        <ExpectationCommentCard
          turnNumber={turnNumber}
          expectation={
            canEditCaseInPlace
              ? caseDraftExpectations[turnNumber] ?? baseExpected
              : baseExpected
          }
          originalExpectation={canEditCaseInPlace ? baseExpected : undefined}
          expectationEdited={Boolean(turn.expectation_edited)}
          editable={canEditCaseInPlace}
          onChangeExpectation={
            canEditCaseInPlace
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
            canEditCaseInPlace
              ? () => void handleSaveCaseTurnExpectation(turnNumber)
              : undefined
          }
          saving={Boolean(saveInfo?.saving)}
          saveError={saveInfo?.error ?? null}
          review={turn.eval_review}
        />
      );
    },
    [
      caseTranscript,
      displayCaseDetail,
      canEditCaseInPlace,
      caseDraftExpectations,
      caseSaveState,
      handleSaveCaseTurnExpectation,
    ]
  );

  const renderCaseUserBody = useCallback(
    (_msg: ChatMessage, idx: number) => {
      if (!canEditCaseInPlace || !displayCaseDetail) return undefined;
      const meta = caseTranscript.metaByMsgIndex[idx];
      if (!meta) return undefined;
      const { turn, turnNumber } = meta;
      const promptKey = `case:${displayCaseDetail.id}:${turnNumber}`;
      const isEditing = editingPromptKey === promptKey;
      if (!isEditing) {
        return renderClickablePromptBody(turn.question || "", () => {
          setEditingPromptKey(promptKey);
          setEditingPromptText(turn.question || "");
          setPromptError(null);
        });
      }
      return renderInlinePromptEditor(
        turn.question || "",
        () => void handleSaveCaseTurnPromptInPlace(turnNumber),
        {
          saveLabel: overview?.has_config ? "Save & Rerun" : "Save",
          busy: savingPrompt || Boolean(isStartingRun),
        }
      );
    },
    [
      canEditCaseInPlace,
      displayCaseDetail,
      caseTranscript,
      editingPromptKey,
      overview?.has_config,
      savingPrompt,
      isStartingRun,
      renderClickablePromptBody,
      renderInlinePromptEditor,
      handleSaveCaseTurnPromptInPlace,
    ]
  );

  const renderCaseHeaderStart = useCallback(
    (msg: ChatMessage, idx: number) => {
      const meta = caseTranscript.metaByMsgIndex[idx];
      if (!meta) return null;
      const { turn } = meta;
      if (msg.role === "user") {
        return (
          <>
            <User className="size-3.5 shrink-0" aria-hidden="true" />
            <span>User</span>
          </>
        );
      }
      const trRev = turn.eval_review;
      const isTurnStreaming = "streaming" in turn && Boolean(turn.streaming);
      const rawSt = (trRev?.status || "PENDING").toUpperCase();
      const st = rawSt === "PENDING_REVIEW" ? "PENDING" : rawSt;
      const botToneClass = isTurnStreaming
        ? "animate-pulse text-solar-orange"
        : !showCommentsColumn
        ? st === "PASS"
          ? "text-bea-emerald"
          : st === "PARTIAL"
          ? "text-solar-orange"
          : st === "FAIL"
          ? "text-solar-red"
          : "text-bea-text-secondary"
        : "text-bea-text-secondary";
      return (
        <>
          <Bot
            className={`size-3.5 shrink-0 ${botToneClass}`}
            aria-hidden="true"
          />
          <span className="font-semibold text-bea-text-strong">Assistant</span>
          {isTurnStreaming && (
            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-solar-orange">
              <span className="size-1.5 animate-pulse rounded-full bg-solar-orange" />
              <span>Streaming</span>
            </span>
          )}
        </>
      );
    },
    [caseTranscript, showCommentsColumn]
  );

  const renderCaseHeaderEnd = useCallback(
    (msg: ChatMessage, idx: number) => {
      const meta = caseTranscript.metaByMsgIndex[idx];
      if (!meta) return null;
      const { turn, turnNumber } = meta;
      if (msg.role === "user") {
        return (
          <span className="font-mono text-[11px] font-medium text-white/85 tabular-nums">
            Turn {turnNumber}
          </span>
        );
      }
      if (showCommentsColumn) return null;
      const isTurnStreaming = "streaming" in turn && Boolean(turn.streaming);
      const trRev = turn.eval_review;
      const rawSt = (trRev?.status || "PENDING").toUpperCase();
      const st = rawSt === "PENDING_REVIEW" ? "PENDING" : rawSt;
      if (!st || (isTurnStreaming && st === "PENDING")) return null;
      const hasEvaluatedStatus =
        st === "PASS" || st === "PARTIAL" || st === "FAIL";
      const formattedScore =
        hasEvaluatedStatus && typeof trRev?.score === "number"
          ? formatScoreUnit(trRev.score)
          : "";
      const label = formattedScore || (st === "PENDING" ? "Pending" : st);
      return (
        <span
          title={`${st}${formattedScore ? ` · ${formattedScore}` : ""}`}
          aria-label={`${st}${formattedScore ? ` score ${formattedScore}` : ""}`}
          className={`inline-flex items-center gap-1 text-xs font-bold leading-none tabular-nums ${getStatusScoreTextClass(
            st
          )}`}
        >
          {renderStatusSemanticIcon(st, "size-3.5")}
          <span>{label}</span>
        </span>
      );
    },
    [caseTranscript, showCommentsColumn]
  );

  const renderCaseFloatingActions = useCallback(
    (msg: ChatMessage, idx: number) => {
      if (msg.role !== "user") return null;
      const meta = caseTranscript.metaByMsgIndex[idx];
      if (!meta || !displayCaseDetail) return null;
      const { turnNumber } = meta;
      const canReplayTurn =
        Boolean(overview?.has_config) &&
        !(isViewingLiveRun && liveSnapshot.status === "running");
      const canDeleteTurn = canEditCaseInPlace && visibleTurns.length > 1;
      if (!canReplayTurn && !canDeleteTurn) return null;

      return (
        <>
          {canReplayTurn && (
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
              title={`Rerun from Turn ${turnNumber}`}
              aria-label={`Rerun from Turn ${turnNumber}`}
              className={TRANSCRIPT_FLOATING_ACTION_BTN_CLASS}
            >
              <RotateCcw className="size-3.5 shrink-0" aria-hidden="true" />
            </button>
          )}
          {canDeleteTurn && (
            <button
              type="button"
              disabled={savingPrompt || Boolean(isStartingRun)}
              onClick={() => void handleDeleteCaseTurnInPlace(turnNumber)}
              title={
                overview?.has_config
                  ? `Delete Turn ${turnNumber} & Rerun`
                  : `Delete Turn ${turnNumber}`
              }
              aria-label={
                overview?.has_config
                  ? `Delete Turn ${turnNumber} and Rerun`
                  : `Delete Turn ${turnNumber}`
              }
              className={`${TRANSCRIPT_FLOATING_ACTION_BTN_CLASS} hover:text-solar-red`}
            >
              <Trash2 className="size-3.5 shrink-0" aria-hidden="true" />
            </button>
          )}
        </>
      );
    },
    [
      caseTranscript,
      displayCaseDetail,
      canEditCaseInPlace,
      visibleTurns.length,
      isViewingLiveRun,
      liveSnapshot.status,
      overview?.has_config,
      isStartingRun,
      savingPrompt,
      effectiveJobId,
      actorName,
      onStartRun,
      resolvedSuiteId,
      handleDeleteCaseTurnInPlace,
    ]
  );

  const renderCaseAssistantEmpty = useCallback(
    (_msg: ChatMessage, idx: number) => {
      const meta = caseTranscript.metaByMsgIndex[idx];
      if (!meta || !displayCaseDetail) return null;
      const { turnNumber, turnIndex } = meta;
      const canTriggerRerun =
        Boolean(overview?.has_config) &&
        !(isViewingLiveRun && liveSnapshot.status === "running");
      if (!canTriggerRerun) {
        return <span className="text-muted text-xs">No response</span>;
      }
      const canReplayFromHere =
        turnNumber > 1 &&
        turnNumber === visibleTurns.length &&
        Boolean(visibleTurns[turnIndex - 1]?.raw_response);
      return (
        <div>
          <button
            type="button"
            disabled={Boolean(isStartingRun)}
            onClick={() => {
              onStartRun({
                suite_id: resolvedSuiteId,
                case_ids: displayCaseDetail.id,
                ...(canReplayFromHere ? { turn: turnNumber } : {}),
                source_job_id: effectiveJobId || undefined,
                triggered_by: actorName.trim() || undefined,
              });
            }}
            className="btn btn-sm btn-primary"
          >
            <RotateCcw className="size-3.5 shrink-0" aria-hidden="true" />
            <span>
              {canReplayFromHere
                ? `Rerun from Turn ${turnNumber}`
                : `Rerun ${displayCaseDetail.id}`}
            </span>
          </button>
        </div>
      );
    },
    [
      caseTranscript,
      displayCaseDetail,
      visibleTurns,
      isViewingLiveRun,
      liveSnapshot.status,
      overview?.has_config,
      isStartingRun,
      onStartRun,
      resolvedSuiteId,
      effectiveJobId,
      actorName,
    ]
  );

  const renderCaseFooter = useCallback(
    (msg: ChatMessage, idx: number) => {
      const meta = caseTranscript.metaByMsgIndex[idx];
      if (!meta || !displayCaseDetail) return null;
      const { turn } = meta;
      if (msg.role === "user") {
        return renderUserAttachmentsFooter(turn.attachments);
      }
      return renderAssistantSourcesAndArtifactsFooter(turn.raw_response);
    },
    [caseTranscript, displayCaseDetail]
  );

  const getCaseBubbleClassName = useCallback(
    (msg: ChatMessage, idx: number) => {
      if (msg.role !== "assistant" || showCommentsColumn) return "";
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
    [caseTranscript, visibleTurns.length, showCommentsColumn]
  );

  const filteredDraftCases = useMemo(
    () => filterDraftCases(draftCases, debouncedSearch),
    [draftCases, debouncedSearch]
  );

  const draftHasIncompleteTurn = Boolean(
    activeDraft?.turns.some((t) => !hasCompletedAgentResponse(t))
  );

  const canJudgeActiveDraft = Boolean(
    activeDraft &&
      !activeDraft.streaming &&
      !activeDraft.judging &&
      activeDraft.turns.length > 0 &&
      !draftHasIncompleteTurn
  );

  const canPromoteActiveDraft = Boolean(
    activeDraft &&
      !activeDraft.streaming &&
      !activeDraft.judging &&
      activeDraft.turns.length > 0 &&
      !draftHasIncompleteTurn
  );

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

  const isAdkSessionEndpoint = useMemo(() => {
    const suiteCfgReq = (
      (overview?.config as Record<string, unknown> | undefined)?.request || {}
    ) as Record<string, unknown>;
    const configuredFmt = String(suiteCfgReq.format || "").toLowerCase();
    const detectedFmt = activeSuite?.endpoint
      ? detectEndpointTarget(activeSuite.endpoint).requestFormat
      : "";
    return (
      (configuredFmt === "adk-reasoning-engine" ||
        ((!configuredFmt || configuredFmt === "auto") &&
          detectedFmt === "adk-reasoning-engine")) &&
      suiteCfgReq.create_session !== false
    );
  }, [overview?.config, activeSuite?.endpoint]);

  const replayDraftFromTurnRef = useRef<
    (
      draftId: string,
      startTurnNumber: number,
      overrideTurns?: PlaygroundTurn[]
    ) => Promise<void>
  >(async () => {});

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

      if (isAdkSessionEndpoint && !draft.sessionId && priorTurns.length > 0) {
        await replayDraftFromTurnRef.current(draftId, 1, [
          ...priorTurns,
          newTurn,
        ]);
        return;
      }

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
    [
      projectId,
      resolvedSuiteId,
      activeEnv,
      isAdkSessionEndpoint,
      updateDraftById,
    ]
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

  const replayDraftFromTurn = useCallback(
    async (
      draftId: string,
      startTurnNumber: number,
      overrideTurns?: PlaygroundTurn[]
    ) => {
      const draft = draftCasesRef.current.find((d) => d.draftId === draftId);
      if (!projectId || !resolvedSuiteId || !draft) return;

      const sourceTurns = overrideTurns ?? draft.turns;
      if (sourceTurns.length === 0) return;

      draftAbortRefs.current[draftId]?.abort();
      delete draftAbortRefs.current[draftId];

      const priorSid = draft.sessionId;
      const priorUid = draft.userId;
      if (priorSid) {
        const params = new URLSearchParams({
          session_id: priorSid,
          env: activeEnv,
        });
        if (priorUid) params.set("user_id", priorUid);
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

      const effectiveStart = isAdkSessionEndpoint
        ? 1
        : Math.max(1, Math.min(startTurnNumber, sourceTurns.length));

      const turnsToKeep: PlaygroundTurn[] = sourceTurns
        .filter((t) => t.turn < effectiveStart)
        .map((t) => ({ ...t, streaming: false, eval_review: undefined }));

      const turnsToReplay: PlaygroundTurn[] = sourceTurns
        .filter((t) => t.turn >= effectiveStart)
        .map((t, idx) => ({
          ...t,
          raw_response: { text: "", sources: [], tool_events: [] },
          error: undefined,
          eval_review: undefined,
          streaming: idx === 0,
        }));

      const nextExpanded: Record<number, boolean> = { ...draft.expandedTurns };
      for (const t of turnsToReplay) {
        nextExpanded[t.turn] = true;
      }

      updateDraftById(draftId, (d) => ({
        ...d,
        sessionId: null,
        userId: null,
        streaming: true,
        error: null,
        review: null,
        expandedTurns: nextExpanded,
        turns: [...turnsToKeep, ...turnsToReplay],
      }));

      const ctrl = new AbortController();
      draftAbortRefs.current[draftId] = ctrl;

      const runningHistory: Array<{ question: string; answer: string }> =
        turnsToKeep
          .filter((t) => hasCompletedAgentResponse(t))
          .map((t) => ({
            question: t.question,
            answer: t.raw_response?.text || "",
          }));

      let currentSessionId: string | null = null;
      let currentUserId: string | null = null;

      try {
        for (let i = 0; i < turnsToReplay.length; i += 1) {
          if (ctrl.signal.aborted) break;
          const turnObj = turnsToReplay[i];
          const turnNum = turnObj.turn;

          if (i > 0) {
            updateDraftById(draftId, (d) => ({
              ...d,
              turns: d.turns.map((t) =>
                t.turn === turnNum
                  ? {
                      ...t,
                      streaming: true,
                      error: undefined,
                      raw_response: { text: "", sources: [], tool_events: [] },
                    }
                  : t
              ),
            }));
          }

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
                session_id: currentSessionId,
                user_id: currentUserId,
                question: turnObj.question,
                attachments: turnObj.attachments || [],
                history: runningHistory,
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
          let deltaText = "";
          let turnError: string | undefined;
          let turnFinalText = "";

          const processLine = (rawLine: string) => {
            const line = rawLine.trim();
            if (!line || line.startsWith(":") || !line.startsWith("data:")) {
              return;
            }
            const jsonStr = line.slice(5).trim();
            if (!jsonStr || jsonStr === "[DONE]") return;
            let ev: PlaygroundChatSseEvent;
            try {
              ev = JSON.parse(jsonStr) as PlaygroundChatSseEvent;
            } catch {
              return;
            }

            if (ev.type === "session") {
              if (ev.session_id) currentSessionId = ev.session_id;
              if (ev.user_id) currentUserId = ev.user_id;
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
              deltaText += ev.text;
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
              if (ev.session_id) currentSessionId = ev.session_id;
              if (ev.user_id) currentUserId = ev.user_id;
              turnFinalText = ev.raw_response?.text ?? deltaText;
              if (ev.error || ev.raw_response?.error) {
                turnError = ev.error || ev.raw_response?.error;
              }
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
              turnError = ev.detail || "Agent stream error";
              updateDraftById(draftId, (d) => ({
                ...d,
                turns: d.turns.map((t) =>
                  t.turn === turnNum
                    ? {
                        ...t,
                        streaming: false,
                        error: turnError,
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

          if (turnError || ctrl.signal.aborted) {
            break;
          }

          runningHistory.push({
            question: turnObj.question,
            answer: turnFinalText || deltaText,
          });
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
          updateDraftById(draftId, (d) => ({
            ...d,
            turns: d.turns.map((t) =>
              t.streaming ? { ...t, streaming: false } : t
            ),
          }));
        } else {
          const msg = err instanceof Error ? err.message : String(err);
          updateDraftById(draftId, (d) => ({
            ...d,
            error: msg,
            turns: d.turns.map((t) =>
              t.streaming ? { ...t, streaming: false, error: msg } : t
            ),
          }));
        }
      } finally {
        delete draftAbortRefs.current[draftId];
        updateDraftById(draftId, (d) => ({
          ...d,
          streaming: false,
          turns: d.turns.map((t) =>
            t.streaming ? { ...t, streaming: false } : t
          ),
        }));
      }
    },
    [
      projectId,
      resolvedSuiteId,
      activeEnv,
      isAdkSessionEndpoint,
      updateDraftById,
    ]
  );

  useEffect(() => {
    replayDraftFromTurnRef.current = replayDraftFromTurn;
  }, [replayDraftFromTurn]);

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
        draft.turns.some((t) => !hasCompletedAgentResponse(t))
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
          throw new Error(data.detail || "AI Review evaluation failed");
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
                  expected: jt.expected ?? t.expected,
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
      setPromotingDraftId(draftId);
      setPromoteCaseId(
        targetDraft?.sourceCaseId
          ? targetDraft.sourceCaseId
          : suggestPromoteCaseId(cases)
      );
      setPromoteTagsInput(
        targetDraft && targetDraft.tags.length > 0
          ? targetDraft.tags.join(", ")
          : "playground"
      );
      setPromoteOverwrite(Boolean(targetDraft?.sourceCaseId));
      setPromoteError(null);
      setPromoteModalOpen(true);
    },
    [cases]
  );

  const promotingDraft = useMemo(
    () => draftCases.find((d) => d.draftId === promotingDraftId) || null,
    [draftCases, promotingDraftId]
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

      const draft = draftCasesRef.current.find(
        (d) => d.draftId === promotingDraftId
      );
      if (
        !draft ||
        draft.streaming ||
        draft.judging ||
        draft.turns.length === 0 ||
        draft.turns.some((t) => !hasCompletedAgentResponse(t))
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
              triggered_by: actorName.trim() || "",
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
      projectId,
      resolvedSuiteId,
      promoteCaseId,
      promoteTagsInput,
      promoteOverwrite,
      activeEnv,
      actorName,
      selectedJobId,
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
      if (!meta) {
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
          onChangeExpectation={(val) =>
            updateDraftById(draftId, (d) => ({
              ...d,
              review: null,
              draftExpectations: {
                ...d.draftExpectations,
                [turnNumber]: val,
              },
              turns: d.turns.map((t) =>
                t.eval_review ? { ...t, eval_review: undefined } : t
              ),
            }))
          }
          review={turn.eval_review}
        />
      );
    },
    [activeDraft, activeDraftTranscript, updateDraftById]
  );

  const renderDraftHeaderStart = useCallback(
    (msg: ChatMessage, idx: number) => {
      const meta = activeDraftTranscript.metaByMsgIndex[idx];
      if (!meta) return null;
      const { turn } = meta;
      if (msg.role === "user") {
        return (
          <>
            <User className="size-3.5 shrink-0" aria-hidden="true" />
            <span>User</span>
          </>
        );
      }
      const trRev = turn.eval_review;
      const st = (trRev?.status || "").toUpperCase();
      const botToneClass = !showCommentsColumn
        ? st === "PASS"
          ? "text-bea-emerald"
          : st === "PARTIAL"
          ? "text-solar-orange"
          : st === "FAIL"
          ? "text-solar-red"
          : "text-bea-text-secondary"
        : "text-bea-text-secondary";
      return (
        <>
          <Bot
            className={`size-3.5 shrink-0 ${botToneClass}`}
            aria-hidden="true"
          />
          <span className="font-semibold text-bea-text-strong">Assistant</span>
        </>
      );
    },
    [activeDraftTranscript, showCommentsColumn]
  );

  const renderDraftHeaderEnd = useCallback(
    (msg: ChatMessage, idx: number) => {
      const meta = activeDraftTranscript.metaByMsgIndex[idx];
      if (!meta) return null;
      const { turn, turnNumber } = meta;
      if (msg.role === "user") {
        return (
          <span className="font-mono text-[11px] font-medium text-white/85 tabular-nums">
            Turn {turnNumber}
          </span>
        );
      }
      if (showCommentsColumn) return null;
      const trRev = turn.eval_review;
      const st = (trRev?.status || "").toUpperCase();
      const hasEvalStatus =
        st === "PASS" || st === "PARTIAL" || st === "FAIL";
      if (!hasEvalStatus) return null;
      const formattedScore =
        typeof trRev?.score === "number" ? formatScoreUnit(trRev.score) : "";
      return (
        <span
          title={`${st}${formattedScore ? ` · ${formattedScore}` : ""}`}
          aria-label={`${st}${formattedScore ? ` score ${formattedScore}` : ""}`}
          className={`inline-flex items-center gap-1 text-xs font-bold leading-none tabular-nums ${getStatusScoreTextClass(
            st
          )}`}
        >
          {renderStatusSemanticIcon(st, "size-3.5")}
          <span>{formattedScore || st}</span>
        </span>
      );
    },
    [activeDraftTranscript, showCommentsColumn]
  );

  const renderDraftFloatingActions = useCallback(
    (msg: ChatMessage, idx: number) => {
      if (msg.role !== "user" || !activeDraft) return null;
      const meta = activeDraftTranscript.metaByMsgIndex[idx];
      if (!meta) return null;
      const { turnNumber } = meta;
      const draftId = activeDraft.draftId;
      const promptKey = `draft:${draftId}:${turnNumber}`;
      return (
        <button
          type="button"
          disabled={activeDraft.streaming || activeDraft.judging}
          onClick={() => {
            if (editingPromptKey === promptKey) {
              setEditingPromptKey(null);
              setPromptError(null);
            }
            if (activeDraft.turns.length <= 1) {
              handleResetDraftSession(draftId);
              return;
            }
            if (turnNumber < activeDraft.turns.length) {
              const compacted = removeTurnFromDraft(activeDraft, turnNumber, 1);
              updateDraftById(draftId, () => compacted);
              void replayDraftFromTurn(draftId, turnNumber, compacted.turns);
              return;
            }
            if (activeDraft.sessionId && projectId && resolvedSuiteId) {
              const params = new URLSearchParams({
                session_id: activeDraft.sessionId,
                env: activeEnv,
              });
              if (activeDraft.userId) params.set("user_id", activeDraft.userId);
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
            updateDraftById(draftId, (d) => {
              const compacted = removeTurnFromDraft(d, turnNumber, 1);
              return {
                ...compacted,
                sessionId: null,
                userId: null,
                turns: compacted.turns.map((t) => ({
                  ...t,
                  eval_review: undefined,
                })),
              };
            });
          }}
          title={`Delete Turn ${turnNumber}`}
          aria-label={`Delete Turn ${turnNumber}`}
          className={`${TRANSCRIPT_FLOATING_ACTION_BTN_CLASS} hover:text-solar-red`}
        >
          <Trash2 className="size-3.5 shrink-0" aria-hidden="true" />
        </button>
      );
    },
    [
      activeDraft,
      activeDraftTranscript,
      editingPromptKey,
      projectId,
      resolvedSuiteId,
      activeEnv,
      handleResetDraftSession,
      replayDraftFromTurn,
      updateDraftById,
    ]
  );

  const renderDraftUserBody = useCallback(
    (_msg: ChatMessage, idx: number) => {
      if (!activeDraft) return undefined;
      const meta = activeDraftTranscript.metaByMsgIndex[idx];
      if (!meta) return undefined;
      if (activeDraft.streaming || activeDraft.judging) return undefined;
      const { turn, turnNumber } = meta;
      const draftId = activeDraft.draftId;
      const promptKey = `draft:${draftId}:${turnNumber}`;
      const isEditing = editingPromptKey === promptKey;
      if (!isEditing) {
        return renderClickablePromptBody(turn.question || "", () => {
          setEditingPromptKey(promptKey);
          setEditingPromptText(turn.question || "");
          setPromptError(null);
        });
      }
      return renderInlinePromptEditor(turn.question || "", () => {
        const nextQ = editingPromptText.trim();
        if (!nextQ) {
          setPromptError("Prompt cannot be empty.");
          return;
        }
        setEditingPromptKey(null);
        setPromptError(null);
        if (nextQ === (turn.question || "").trim()) {
          return;
        }
        const nextTurns = activeDraft.turns.map((t) =>
          t.turn === turnNumber
            ? { ...t, question: nextQ, eval_review: undefined }
            : t
        );
        void replayDraftFromTurn(draftId, turnNumber, nextTurns);
      });
    },
    [
      activeDraft,
      activeDraftTranscript,
      editingPromptKey,
      editingPromptText,
      renderClickablePromptBody,
      renderInlinePromptEditor,
      replayDraftFromTurn,
    ]
  );

  const renderDraftFooter = useCallback(
    (msg: ChatMessage, idx: number) => {
      if (!activeDraft) return null;
      const meta = activeDraftTranscript.metaByMsgIndex[idx];
      if (!meta) return null;
      const { turn, turnNumber } = meta;
      if (msg.role === "user") {
        return renderUserAttachmentsFooter(turn.attachments);
      }
      const artifactsNode = renderAssistantSourcesAndArtifactsFooter(
        turn.raw_response
      );
      const showRetry =
        !turn.streaming &&
        !activeDraft.streaming &&
        !hasCompletedAgentResponse(turn);
      if (!showRetry) return artifactsNode;
      return (
        <>
          {artifactsNode}
          <div className="mt-2 flex items-center gap-2">
            <button
              type="button"
              disabled={activeDraft.judging}
              onClick={() =>
                void replayDraftFromTurn(activeDraft.draftId, turnNumber)
              }
              className="btn btn-sm btn-secondary"
            >
              <RotateCcw className="size-3.5 shrink-0" aria-hidden="true" />
              <span>Retry from Turn {turnNumber}</span>
            </button>
          </div>
        </>
      );
    },
    [activeDraft, activeDraftTranscript, replayDraftFromTurn]
  );

  const getDraftBubbleClassName = useCallback(
    (msg: ChatMessage, idx: number) => {
      if (msg.role !== "assistant" || showCommentsColumn) return "";
      const meta = activeDraftTranscript.metaByMsgIndex[idx];
      if (!meta) return "";
      const st = (meta.turn.eval_review?.status || "").toUpperCase();
      if (st === "PASS" || st === "PARTIAL" || st === "FAIL") {
        return getBubbleToneClass(st);
      }
      return "";
    },
    [activeDraftTranscript, showCommentsColumn]
  );

  const renderDraftEmptyState = useCallback(
    () => (
      <div className="flex h-full flex-col items-center justify-center p-4 text-center">
        <div className="card max-w-lg space-y-3 border-dashed p-6">
          <div className="ag-white-on-solar mx-auto flex size-11 items-center justify-center rounded-xl shadow-xs">
            <Bot className="size-5 shrink-0" aria-hidden="true" />
          </div>
          <h3 className="text-section-title">
            {activeDraft?.draftId || "New Draft"} · Playground Session
          </h3>
          <p className="text-muted text-xs leading-relaxed">
            Chat live with{" "}
            <span className="font-semibold text-bea-text-strong">
              {activeSuite?.name || "this Test Set"}
            </span>{" "}
            ({activeEnv.toUpperCase()}). Optionally write Expected Answers in
            the left margin cards, run{" "}
            <span className="font-semibold text-bea-text-strong">
              AI Review
            </span>
            , or click{" "}
            <span className="font-semibold text-bea-text-strong">Save</span>{" "}
            to create a Latest Result.
          </p>
        </div>
      </div>
    ),
    [activeDraft?.draftId, activeSuite?.name, activeEnv]
  );

  const rawCaseStatus = (
    displayCaseDetail?.eval_review?.status ||
    activeCaseSummary?.status ||
    "PENDING"
  ).toUpperCase();
  const caseStatus =
    rawCaseStatus === "PENDING_REVIEW" ? "PENDING" : rawCaseStatus;
  const isCaseEvaluated =
    caseStatus === "PASS" || caseStatus === "PARTIAL" || caseStatus === "FAIL";
  const caseScoreRaw = !isCaseEvaluated
    ? undefined
    : typeof displayCaseDetail?.eval_review?.score === "number"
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
  const caseTotalScoreLabel = useMemo(
    () =>
      formatCaseTotalScoreLabel({
        normalizedScore: caseScoreRaw,
        turnCount: caseTurnCount,
        turnScores: visibleTurns.map((t) => t.eval_review?.score),
        isMultiRunMean: caseRunsCount > 1,
      }),
    [caseScoreRaw, caseTurnCount, visibleTurns, caseRunsCount]
  );
  const draftTotalScoreLabel = useMemo(
    () =>
      formatCaseTotalScoreLabel({
        normalizedScore: activeDraft?.review?.score,
        turnCount: activeDraft?.turns.length ?? 0,
        turnScores: activeDraft?.turns.map((t) => t.eval_review?.score),
        isMultiRunMean: false,
      }),
    [activeDraft]
  );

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
      {/* LIVE EVAL RUN BANNER */}
      <LiveRunBanner
        evalRunStore={evalRunStore}
        resolvedSuiteId={resolvedSuiteId}
        selectedJobId={selectedJobId}
        viewPriorDuringRun={viewPriorDuringRun}
        onToggleViewPrior={() => setViewPriorDuringRun((prev) => !prev)}
        onReturnToLatest={() => onSelectJobId?.("")}
        onCancelRun={(jid) => onCancelRun?.(jid)}
        onOpenHistoryModal={() => openRunHistoryModal("logs")}
      />

      {/* RUN SNAPSHOT BANNER (shown for completed or archived ?job= views; hidden when LiveRunBanner or Playground draft is showing) */}
      {!activeDraft &&
        selectedJobId &&
        !(isLiveBannerVisible && liveSnapshot.jobId === selectedJobId) &&
        !(isViewingLiveRun && liveSnapshot.status === "running") && (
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
              {/* Morphed Draft Hero Left: <- Suite + Draft Score + Draft ID + Unsaved + From Source + Inline Tags */}
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-3 sm:flex-nowrap">
                <button
                  type="button"
                  onClick={() => {
                    closeAllMenus();
                    setSelectedCaseId("");
                  }}
                  title="Return to Suite Triage Overview"
                  aria-label="Back to Suite Overview"
                  className="btn btn-sm btn-secondary shrink-0"
                >
                  <ArrowLeft className="size-3.5 shrink-0" aria-hidden="true" />
                  <span>Suite</span>
                </button>

                {/* Draft Score Hero */}
                <div className="shrink-0">
                  <div className="flex items-center gap-1.5 text-[10px] font-semibold tracking-wide text-bea-text-secondary uppercase">
                    {activeDraft.streaming ? (
                      <Loader2
                        className="size-3.5 shrink-0 animate-spin text-solar-red"
                        aria-hidden="true"
                      />
                    ) : (
                      renderStatusSemanticIcon(activeDraft.review?.status, "size-3.5")
                    )}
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
                    {draftTotalScoreLabel && (
                      <span className="font-mono text-xs font-medium text-bea-text-secondary tabular-nums">
                        ({draftTotalScoreLabel})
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

                {/* Draft ID, Unsaved Badge, Source Case Tag, Inline Draft Tags & Env/Turn Metadata */}
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="font-mono text-sm font-bold text-bea-text-strong">
                      {activeDraft.draftId}
                    </span>
                    <span className="text-[11px] font-medium text-solar-orange">
                      Unsaved
                    </span>
                    {activeDraft.sourceCaseId && (
                      <span className="tag tag-neutral py-0 text-[10px]">
                        From {activeDraft.sourceCaseId}
                      </span>
                    )}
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
                          className="size-3.5 shrink-0 text-bea-text-secondary"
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
                          <Check className="size-3.5 shrink-0" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingDraftTags(false)}
                          title="Cancel editing draft tags"
                          aria-label="Cancel editing draft tags"
                          className="btn btn-sm btn-icon btn-ghost size-6 min-h-0"
                        >
                          <X className="size-3.5 shrink-0" aria-hidden="true" />
                        </button>
                      </form>
                    ) : (
                      <>
                        {activeDraft.tags.map((tag) => (
                          <span
                            key={tag}
                            className="group/tag tag tag-neutral gap-1 py-0 pr-1 text-[10px] font-normal"
                          >
                            <span>{tag}</span>
                            <button
                              type="button"
                              disabled={isDraftBusy}
                              onClick={() =>
                                updateDraftById(activeDraft.draftId, (d) => ({
                                  ...d,
                                  tags: d.tags.filter((item) => item !== tag),
                                }))
                              }
                              title={`Remove tag "${tag}"`}
                              aria-label={`Remove tag ${tag}`}
                              className="inline-flex size-3.5 shrink-0 items-center justify-center rounded text-bea-text-secondary opacity-0 transition-opacity hover:bg-bea-canvas hover:text-solar-red group-hover/tag:opacity-100 group-focus-within/tag:opacity-100 [@media(hover:none)]:opacity-100 disabled:pointer-events-none"
                            >
                              <X className="size-2.5 shrink-0" aria-hidden="true" />
                            </button>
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
                          className="btn btn-sm btn-ghost h-6 min-h-0 px-1.5 text-[11px] font-medium text-bea-text-secondary"
                        >
                          <Tag className="size-3.5 shrink-0" aria-hidden="true" />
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

              {/* Morphed Draft Hero Right: Dynamic Continuous White-on-Solar Split CTA (AI Review / Save) + Discard */}
              <div className="flex shrink-0 flex-wrap items-center gap-1.5 lg:flex-nowrap">
                {(() => {
                  const isDraftReviewed = Boolean(activeDraft.review);
                  const isPrimaryDisabled = isDraftReviewed
                    ? !canPromoteActiveDraft
                    : !canJudgeActiveDraft;
                  const isDropdownDisabled =
                    activeDraft.streaming ||
                    activeDraft.judging ||
                    (!canJudgeActiveDraft && !canPromoteActiveDraft);
                  return (
                    <div
                      className="relative inline-flex items-center"
                      ref={draftActionMenuRef}
                    >
                      <div
                        className={`inline-flex items-center overflow-hidden rounded-[var(--radius-control)] white-on-solar transition-opacity ${
                          isPrimaryDisabled && isDropdownDisabled
                            ? "opacity-50"
                            : ""
                        }`}
                      >
                        {!isDraftReviewed ? (
                          <button
                            type="button"
                            disabled={isPrimaryDisabled}
                            onClick={() =>
                              void handleRunDraftJudge(activeDraft.draftId)
                            }
                            title={
                              activeDraft.turns.length === 0
                                ? "Send at least one message before running AI Review"
                                : draftHasIncompleteTurn
                                ? "Wait for or retry incomplete agent turns before running AI Review"
                                : "Evaluate draft turns using AI Review"
                            }
                            aria-label="AI Review"
                            className={`inline-flex min-h-[var(--control-height-sm)] items-center justify-center gap-1.5 bg-transparent px-2.5 text-xs font-semibold leading-none whitespace-nowrap text-white transition hover:bg-black/10 active:translate-y-px disabled:cursor-not-allowed ${
                              isPrimaryDisabled && !isDropdownDisabled
                                ? "opacity-55"
                                : ""
                            }`}
                          >
                            {activeDraft.judging ? (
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
                              {activeDraft.judging
                                ? "Reviewing..."
                                : "AI Review"}
                            </span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={isPrimaryDisabled}
                            onClick={() =>
                              openPromoteModalForDraft(activeDraft.draftId)
                            }
                            title={`Save ${activeDraft.draftId} and create a Latest Result record`}
                            aria-label={`Save ${activeDraft.draftId}`}
                            className={`inline-flex min-h-[var(--control-height-sm)] items-center justify-center gap-1.5 bg-transparent px-2.5 text-xs font-semibold leading-none whitespace-nowrap text-white transition hover:bg-black/10 active:translate-y-px disabled:cursor-not-allowed ${
                              isPrimaryDisabled && !isDropdownDisabled
                                ? "opacity-55"
                                : ""
                            }`}
                          >
                            <Save
                              className="size-3.5 shrink-0"
                              aria-hidden="true"
                            />
                            <span>Save</span>
                          </button>
                        )}

                        <button
                          type="button"
                          disabled={isDropdownDisabled}
                          aria-haspopup="menu"
                          aria-expanded={draftActionMenuOpen}
                          aria-label="More draft actions"
                          onClick={() => {
                            const next = !draftActionMenuOpen;
                            closeAllMenus();
                            setDraftActionMenuOpen(next);
                          }}
                          className="inline-flex min-h-[var(--control-height-sm)] items-center justify-center border-l border-white/25 bg-transparent px-1.5 text-white transition hover:bg-black/10 active:translate-y-px disabled:cursor-not-allowed"
                        >
                          <ChevronDown
                            className={`size-3.5 shrink-0 transition-transform ${
                              draftActionMenuOpen ? "rotate-180" : ""
                            }`}
                            aria-hidden="true"
                          />
                        </button>
                      </div>

                      {draftActionMenuOpen && (
                        <div className="dropdown-menu absolute top-full right-0 z-30 mt-1.5 w-60 p-1.5">
                          {!isDraftReviewed ? (
                            <button
                              type="button"
                              disabled={!canPromoteActiveDraft}
                              onClick={() => {
                                setDraftActionMenuOpen(false);
                                openPromoteModalForDraft(activeDraft.draftId);
                              }}
                              className="dropdown-item text-xs disabled:cursor-not-allowed disabled:opacity-45"
                            >
                              <span className="inline-flex items-center gap-2">
                                <Save
                                  className="size-3.5 shrink-0 text-bea-text-secondary"
                                  aria-hidden="true"
                                />
                                <span>Save without AI Review...</span>
                              </span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={!canJudgeActiveDraft}
                              onClick={() => {
                                setDraftActionMenuOpen(false);
                                void handleRunDraftJudge(activeDraft.draftId);
                              }}
                              className="dropdown-item text-xs disabled:cursor-not-allowed disabled:opacity-45"
                            >
                              <span className="inline-flex items-center gap-2">
                                {activeDraft.judging ? (
                                  <Loader2
                                    className="size-3.5 shrink-0 animate-spin"
                                    aria-hidden="true"
                                  />
                                ) : (
                                  <Scale
                                    className="size-3.5 shrink-0 text-bea-text-secondary"
                                    aria-hidden="true"
                                  />
                                )}
                                <span>
                                  {activeDraft.judging
                                    ? "Reviewing..."
                                    : "Re-run AI Review"}
                                </span>
                              </span>
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })()}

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
                {/* Overall Score Hero */}
                <div className="shrink-0">
                  <div className="flex items-center gap-1.5 text-[10px] font-semibold tracking-wide text-bea-text-secondary uppercase">
                    <span>
                      {isMultiRunSummary
                        ? `Mean Score (${runsRequested}x)`
                        : "Overall Score"}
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

                {/* Combined Stats (PASS/PARTIAL/FAIL) & Test Set/Endpoint Metadata Column */}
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
                          ? `${evaluatedCases} tested out of ${totalCases} total test cases (${pendingCount} pending)`
                          : `${evaluatedCases} of ${totalCases} test cases tested`
                      }
                      className="font-mono text-xs text-bea-text-secondary tabular-nums"
                    >
                      · {evaluatedCases}/{totalCases} tested
                    </span>
                  </div>

                  {/* Test Set Switcher, Timing & Endpoint Metadata (single compact line) */}
                  <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-bea-text-secondary">
                    <SuiteSwitcher
                      suites={overview?.suites || []}
                      activeSuite={activeSuite ?? null}
                      activeSuiteId={resolvedSuiteId}
                      disabled={isEvalRunning}
                      onSelectSuite={onSelectSuite}
                      onOpenCreateSuite={onOpenCreateSuite}
                      onOpenImportXlsx={onOpenImportXlsx}
                      onOpenEditSuite={onOpenEditSuite}
                    />
                    <span className="shrink-0">
                      ·{" "}
                      {isViewingLiveRun
                        ? "Running tests..."
                        : `Last run ${formatRelativeTime(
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

              {/* Right: Test Set Toolbar (Active Jobs + Refresh + History + Export/Import + Run/Rerun Tests + Ask) */}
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
                  title="Refresh overview & git status"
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
                  onClick={() => openRunHistoryModal("logs")}
                  title="View Run History, Results & Compare Runs"
                  aria-label="Run History"
                  className="btn btn-sm btn-icon btn-secondary"
                >
                  <History
                    className="size-3.5 shrink-0 text-bea-text-secondary"
                    aria-hidden="true"
                  />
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
                    <span>Export</span>
                    <ChevronDown
                      className={`size-3.5 shrink-0 transition-transform ${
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

                {/* Consolidated Run / Rerun Test Dropdown */}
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
                        ? "Starting test run..."
                        : isEvalRunning
                          ? "Tests running — start another run or inspect active runs"
                          : evaluatedCases > 0
                            ? "Rerun Tests (1x, 5x, 10x, or custom N)"
                            : "Run Tests (1x, 5x, 10x, or custom N)"
                    }
                    aria-label={evaluatedCases > 0 ? "Rerun Tests" : "Run Tests"}
                    className="btn btn-sm btn-primary"
                  >
                    {isStartingRun ? (
                      <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden="true" />
                    ) : evaluatedCases > 0 ? (
                      <RotateCcw className="size-3.5 shrink-0" aria-hidden="true" />
                    ) : (
                      <Play className="size-3.5 shrink-0" aria-hidden="true" />
                    )}
                    <span>{evaluatedCases > 0 ? "Rerun" : "Run"}</span>
                    {(suiteActiveJobs.length > 0 || isEvalRunning) && !isStartingRun && (
                      <span
                        aria-hidden="true"
                        className="size-1.5 shrink-0 animate-pulse rounded-full bg-white"
                      />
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
                          {evaluatedCases > 0 ? (
                            <RotateCcw className="size-3.5 shrink-0 text-solar-red" />
                          ) : (
                            <Play className="size-3.5 shrink-0 text-solar-red" />
                          )}
                          <span>
                            {evaluatedCases > 0 ? "Rerun All Tests" : "Run All Tests"}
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
                            {evaluatedCases > 0
                              ? "Rerun Failing Tests"
                              : "Run Failing Tests"}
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
                              <span>Cancel Active Test Run</span>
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
                      ? `Add @suite:${resolvedSuiteId} to AI Assistant chat`
                      : "Open AI Assistant chat"
                  }
                  aria-label={`Ask AI Assistant about test set ${activeSuite?.name || resolvedSuiteId}`}
                  className="btn btn-sm btn-secondary"
                >
                  <Sparkles
                    className="size-3.5 shrink-0 text-solar-red"
                    aria-hidden="true"
                  />
                  <span>Ask</span>
                </button>
              </div>
            </>
          ) : (
            <>
              {/* Morphed Case Hero Left: <- Test Set + Case Score + Case ID & Read-Only Metadata */}
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-3 sm:flex-nowrap">
                <button
                  type="button"
                  onClick={() => {
                    closeAllMenus();
                    setSelectedCaseId("");
                  }}
                  title="Return to Test Set Overview"
                  aria-label="Back to Test Set Overview"
                  className="btn btn-sm btn-secondary shrink-0"
                >
                  <ArrowLeft className="size-3.5 shrink-0" aria-hidden="true" />
                  <span>Test Set</span>
                </button>

                {/* Case Score Hero */}
                <div className="shrink-0">
                  <div className="flex items-center gap-1.5 text-[10px] font-semibold tracking-wide text-bea-text-secondary uppercase">
                    {renderStatusSemanticIcon(caseStatus, "size-3.5")}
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
                    {caseTotalScoreLabel && (
                      <span className="font-mono text-xs font-medium text-bea-text-secondary tabular-nums">
                        ({caseTotalScoreLabel})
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

                {/* Case ID, Read-Only Tags, Multi-run Info & Test Set/Env Metadata */}
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="font-mono text-sm font-bold text-bea-text-strong">
                      {selectedCaseId}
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
                    {canEditCaseInPlace && editingCaseTags ? (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          const nextTags = Array.from(
                            new Set(
                              caseTagsInput
                                .split(",")
                                .map((s) => s.trim())
                                .filter(Boolean)
                            )
                          );
                          void handleSaveCaseTagsList(nextTags);
                        }}
                        className="inline-flex items-center gap-1"
                      >
                        <Tag
                          className="size-3.5 shrink-0 text-bea-text-secondary"
                          aria-hidden="true"
                        />
                        <input
                          type="text"
                          autoFocus
                          value={caseTagsInput}
                          disabled={savingCaseTags}
                          onChange={(e) => setCaseTagsInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Escape" && !savingCaseTags) {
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
                          title="Save case tags"
                          aria-label="Save case tags"
                          className="btn btn-sm btn-icon btn-primary size-6 min-h-0"
                        >
                          {savingCaseTags ? (
                            <Loader2
                              className="size-3.5 shrink-0 animate-spin"
                              aria-hidden="true"
                            />
                          ) : (
                            <Check className="size-3.5 shrink-0" aria-hidden="true" />
                          )}
                        </button>
                        <button
                          type="button"
                          disabled={savingCaseTags}
                          onClick={() => setEditingCaseTags(false)}
                          title="Cancel editing case tags"
                          aria-label="Cancel editing case tags"
                          className="btn btn-sm btn-icon btn-ghost size-6 min-h-0"
                        >
                          <X className="size-3.5 shrink-0" aria-hidden="true" />
                        </button>
                      </form>
                    ) : (
                      <>
                        {(displayCaseDetail?.tags || []).map((tag) =>
                          canEditCaseInPlace ? (
                            <span
                              key={tag}
                              className="group/tag tag tag-neutral gap-1 py-0 pr-1 text-[10px] font-normal"
                            >
                              <span>{tag}</span>
                              <button
                                type="button"
                                disabled={savingCaseTags}
                                onClick={() =>
                                  void handleSaveCaseTagsList(
                                    (displayCaseDetail?.tags || []).filter(
                                      (item) => item !== tag
                                    )
                                  )
                                }
                                title={`Remove tag "${tag}"`}
                                aria-label={`Remove tag ${tag}`}
                                className="inline-flex size-3.5 shrink-0 items-center justify-center rounded text-bea-text-secondary opacity-0 transition-opacity hover:bg-bea-canvas hover:text-solar-red group-hover/tag:opacity-100 group-focus-within/tag:opacity-100 [@media(hover:none)]:opacity-100 disabled:pointer-events-none"
                              >
                                <X className="size-2.5 shrink-0" aria-hidden="true" />
                              </button>
                            </span>
                          ) : (
                            <span
                              key={tag}
                              className="tag tag-neutral py-0 text-[10px] font-normal"
                            >
                              {tag}
                            </span>
                          )
                        )}
                        {canEditCaseInPlace && (
                          <button
                            type="button"
                            disabled={savingCaseTags}
                            onClick={() => {
                              setCaseTagsInput(
                                (displayCaseDetail?.tags || []).join(", ")
                              );
                              setEditingCaseTags(true);
                            }}
                            title="Edit case tags"
                            aria-label="Edit case tags"
                            className="btn btn-sm btn-ghost h-6 min-h-0 px-1.5 text-[11px] font-medium text-bea-text-secondary"
                          >
                            <Tag className="size-3.5 shrink-0" aria-hidden="true" />
                            <span>
                              {(displayCaseDetail?.tags || []).length > 0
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

              {/* Morphed Case Hero Right: Refresh + History + Actions (Copy to Playground & Export) + Rerun + Ask */}
              <div className="flex shrink-0 flex-wrap items-center gap-1.5 lg:flex-nowrap">
                <button
                  type="button"
                  onClick={onRefresh}
                  disabled={loading}
                  title="Refresh overview & git status"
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
                  onClick={() => {
                    closeAllMenus();
                    setCaseHistoryModalOpen(true);
                  }}
                  title={`Run History for ${selectedCaseId}`}
                  aria-label="Case Run History"
                  className="btn btn-sm btn-icon btn-secondary"
                >
                  <History
                    className="size-3.5 shrink-0 text-bea-text-secondary"
                    aria-hidden="true"
                  />
                </button>

                {/* Case Actions Dropdown (Copy to Playground + Export CSV/Markdown/JSON) */}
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
                    title={`Actions for ${selectedCaseId} (Copy to Playground & Export)`}
                    aria-label="Case Actions"
                    className={`btn btn-sm ${
                      detailExportMenuOpen ? "btn-primary" : "btn-secondary"
                    }`}
                  >
                    <SlidersHorizontal
                      className={`size-3.5 shrink-0 ${
                        detailExportMenuOpen ? "" : "text-bea-text-secondary"
                      }`}
                      aria-hidden="true"
                    />
                    <span>Actions</span>
                    <ChevronDown
                      className={`size-3.5 shrink-0 transition-transform ${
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
                        onClick={handleOpenCaseInPlayground}
                        className="dropdown-item text-xs"
                      >
                        <span className="inline-flex items-center gap-2">
                          <Copy
                            className="size-3.5 shrink-0 text-solar-red"
                            aria-hidden="true"
                          />
                          <span>Copy to Playground</span>
                        </span>
                      </button>

                      <div className="my-1 border-t border-bea-border" />

                      <button
                        type="button"
                        onClick={() => {
                          setDetailExportMenuOpen(false);
                          triggerCaseExport("csv");
                        }}
                        className="dropdown-item text-xs"
                      >
                        <span className="inline-flex items-center gap-2">
                          <FileSpreadsheet
                            className="size-3.5 shrink-0 text-bea-teal"
                            aria-hidden="true"
                          />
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
                          <FileCode2
                            className="size-3.5 shrink-0 text-bea-blue"
                            aria-hidden="true"
                          />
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
                          <FileJson
                            className="size-3.5 shrink-0 text-solar-orange"
                            aria-hidden="true"
                          />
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

                {/* Rerun Case Dropdown (creates new job/result & redirects) */}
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
                          ? "Starting eval rerun..."
                          : `Rerun ${selectedCaseId} (creates a new run result)`
                      }
                      aria-label={`Rerun ${selectedCaseId}`}
                      className="btn btn-sm btn-primary"
                    >
                      {isStartingRun ? (
                        <Loader2
                          className="size-3.5 shrink-0 animate-spin"
                          aria-hidden="true"
                        />
                      ) : (
                        <RotateCcw
                          className="size-3.5 shrink-0"
                          aria-hidden="true"
                        />
                      )}
                      <span>Rerun</span>
                      {(suiteActiveJobs.length > 0 || isEvalRunning) &&
                        !isStartingRun && (
                          <span
                            aria-hidden="true"
                            className="size-1.5 shrink-0 animate-pulse rounded-full bg-white"
                          />
                        )}
                      <ChevronDown
                        className={`size-3.5 shrink-0 transition-transform ${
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
                              source_job_id: effectiveJobId || undefined,
                              triggered_by: actorName.trim() || undefined,
                            });
                          }}
                          className="dropdown-item text-xs disabled:cursor-not-allowed disabled:opacity-45"
                        >
                          <span className="inline-flex items-center gap-2">
                            <RotateCcw className="size-3.5 shrink-0 text-solar-red" />
                            <span>
                              Rerun {displayCaseDetail.id}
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
                  title={`Add @case:${displayCaseDetail?.id || selectedCaseId} to AI Assistant chat`}
                  aria-label={`Ask AI Assistant about ${displayCaseDetail?.id || selectedCaseId}`}
                  className="btn btn-sm btn-secondary"
                >
                  <Sparkles
                    className="size-3.5 shrink-0 text-solar-red"
                    aria-hidden="true"
                  />
                  <span>Ask</span>
                </button>
              </div>
            </>
          )}
        </div>

        {/* Morphed Draft Hero Row 2: Errors / AI Review Summary */}
        {activeDraft &&
          (activeDraft.error ||
            (promptError && !editingPromptKey) ||
            activeDraft.review) && (
            <div className="mt-2 space-y-1.5 border-t border-bea-border/70 pt-2">
              {promptError && !editingPromptKey && (
                <div className="alert alert-danger items-start gap-3 py-1.5 text-xs">
                  <AlertTriangle
                    className="mt-0.5 size-4 shrink-0"
                    aria-hidden="true"
                  />
                  <span className="min-w-0 flex-1">{promptError}</span>
                  <button
                    type="button"
                    onClick={() => setPromptError(null)}
                    title="Dismiss error"
                    aria-label="Dismiss error"
                    className="btn btn-sm btn-icon btn-ghost size-6 min-h-0 shrink-0"
                  >
                    <X className="size-3.5 shrink-0" aria-hidden="true" />
                  </button>
                </div>
              )}

              {activeDraft.error && (
                <div className="alert alert-danger items-start gap-3 py-1.5 text-xs">
                  <AlertTriangle
                    className="mt-0.5 size-4 shrink-0"
                    aria-hidden="true"
                  />
                  <span className="min-w-0 flex-1">{activeDraft.error}</span>
                  <button
                    type="button"
                    onClick={() =>
                      updateDraftById(activeDraft.draftId, (d) => ({
                        ...d,
                        error: null,
                      }))
                    }
                    title="Dismiss draft error"
                    aria-label="Dismiss draft error"
                    className="btn btn-sm btn-icon btn-ghost size-6 min-h-0 shrink-0"
                  >
                    <X className="size-3.5 shrink-0" aria-hidden="true" />
                  </button>
                </div>
              )}

              {activeDraft.review && (
                <div className="flex flex-wrap items-center gap-1.5 text-xs leading-snug text-bea-text-primary">
                  {renderStatusSemanticIcon(activeDraft.review.status, "size-3.5")}
                  <span className="font-semibold text-bea-text-strong">
                    AI Review{activeDraft.review.notes ? ":" : ""}
                  </span>
                  {activeDraft.review.notes ? (
                    <span className="min-w-0 text-bea-text-primary">
                      {activeDraft.review.notes}
                    </span>
                  ) : (
                    <span className="font-medium text-bea-text-secondary">
                      {activeDraft.review.status || "PENDING"}
                    </span>
                  )}
                </div>
              )}
            </div>
          )}

        {/* Morphed Case Hero Row 2: Errors, Iteration Tabs (R1/R2/...) & Clamped AI Review */}
        {isCaseHeroActive &&
          displayCaseDetail &&
          ((promptError && !editingPromptKey) ||
            activeIterations.length > 1 ||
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
                {promptError && !editingPromptKey && (
                  <div className="alert alert-danger items-start gap-3 py-1.5 text-xs">
                    <AlertTriangle
                      className="mt-0.5 size-4 shrink-0"
                      aria-hidden="true"
                    />
                    <span className="min-w-0 flex-1">{promptError}</span>
                    <button
                      type="button"
                      onClick={() => setPromptError(null)}
                      title="Dismiss error"
                      aria-label="Dismiss error"
                      className="btn btn-sm btn-icon btn-ghost size-6 min-h-0 shrink-0"
                    >
                      <X className="size-3.5 shrink-0" aria-hidden="true" />
                    </button>
                  </div>
                )}

                {activeIterations.length > 1 &&
                  (() => {
                    const totalIters = activeIterations.length;
                    const passIters = activeIterations.filter(
                      (it) =>
                        (it.eval_review?.status || "").toUpperCase() === "PASS"
                    );
                    const partialIters = activeIterations.filter(
                      (it) =>
                        (it.eval_review?.status || "").toUpperCase() ===
                        "PARTIAL"
                    );
                    const failIters = activeIterations.filter(
                      (it) =>
                        (it.eval_review?.status || "").toUpperCase() === "FAIL"
                    );
                    const filteredIterations =
                      iterStatusFilter === "ALL"
                        ? activeIterations
                        : activeIterations.filter(
                            (it) =>
                              (it.eval_review?.status || "").toUpperCase() ===
                              iterStatusFilter
                          );
                    const visibleIterations =
                      filteredIterations.length > 0
                        ? filteredIterations
                        : activeIterations;
                    const applyIterFilter = (
                      nextFilter: "ALL" | "PASS" | "PARTIAL" | "FAIL"
                    ) => {
                      setIterStatusFilter(nextFilter);
                      if (nextFilter !== "ALL") {
                        const firstMatch = activeIterations.find(
                          (it) =>
                            (it.eval_review?.status || "").toUpperCase() ===
                            nextFilter
                        );
                        if (firstMatch) {
                          setSelectedIterRun(firstMatch.run_index);
                        }
                      }
                    };
                    return (
                      <div className="space-y-1.5">
                        {totalIters > 12 && (
                          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                            <div className="flex flex-wrap items-center gap-1">
                              <button
                                type="button"
                                onClick={() => applyIterFilter("ALL")}
                                className={`btn btn-sm h-6 min-h-0 px-2 font-mono text-[10px] ${
                                  iterStatusFilter === "ALL"
                                    ? "btn-primary"
                                    : "btn-secondary"
                                }`}
                              >
                                All ({totalIters})
                              </button>
                              {passIters.length > 0 && (
                                <button
                                  type="button"
                                  onClick={() => applyIterFilter("PASS")}
                                  className={`btn btn-sm h-6 min-h-0 px-2 font-mono text-[10px] ${
                                    iterStatusFilter === "PASS"
                                      ? "btn-primary"
                                      : "btn-secondary"
                                  }`}
                                >
                                  PASS ({passIters.length} ·{" "}
                                  {Math.round(
                                    (passIters.length / totalIters) * 100
                                  )}
                                  %)
                                </button>
                              )}
                              {partialIters.length > 0 && (
                                <button
                                  type="button"
                                  onClick={() => applyIterFilter("PARTIAL")}
                                  className={`btn btn-sm h-6 min-h-0 px-2 font-mono text-[10px] ${
                                    iterStatusFilter === "PARTIAL"
                                      ? "btn-primary"
                                      : "btn-secondary"
                                  }`}
                                >
                                  PARTIAL ({partialIters.length} ·{" "}
                                  {Math.round(
                                    (partialIters.length / totalIters) * 100
                                  )}
                                  %)
                                </button>
                              )}
                              {failIters.length > 0 && (
                                <button
                                  type="button"
                                  onClick={() => applyIterFilter("FAIL")}
                                  className={`btn btn-sm h-6 min-h-0 px-2 font-mono text-[10px] ${
                                    iterStatusFilter === "FAIL"
                                      ? "btn-primary"
                                      : "btn-secondary"
                                  }`}
                                >
                                  FAIL ({failIters.length} ·{" "}
                                  {Math.round(
                                    (failIters.length / totalIters) * 100
                                  )}
                                  %)
                                </button>
                              )}
                            </div>
                            <label className="inline-flex items-center gap-1.5 font-mono text-[10px] text-bea-text-secondary">
                              <span>Jump:</span>
                              <select
                                aria-label="Jump to iteration"
                                value={activeIteration?.run_index ?? 1}
                                onChange={(e) =>
                                  setSelectedIterRun(Number(e.target.value))
                                }
                                className="input input-sm h-6 min-h-0 w-auto py-0 pr-6 pl-2 font-mono text-[11px]"
                              >
                                {activeIterations.map((it) => {
                                  const st = (
                                    it.eval_review?.status || "PENDING"
                                  ).toUpperCase();
                                  return (
                                    <option
                                      key={it.run_index}
                                      value={it.run_index}
                                    >
                                      R{it.run_index} · {st}
                                      {typeof it.eval_review?.score === "number"
                                        ? ` (${it.eval_review.score})`
                                        : ""}
                                    </option>
                                  );
                                })}
                              </select>
                            </label>
                          </div>
                        )}
                        <div
                          role="tablist"
                          aria-label="Case iterations"
                          className="tabs-list max-w-full flex-nowrap gap-1 overflow-x-auto pb-1"
                        >
                          {visibleIterations.map((it) => {
                            const itStatus = (
                              it.eval_review?.status || "PENDING"
                            ).toUpperCase();
                            const isLiveIter =
                              Boolean(it.live_stage) && itStatus === "PENDING";
                            const isCurrent =
                              (activeIteration?.run_index ?? 1) ===
                              it.run_index;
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
                                title={`Run #${it.run_index}: ${
                                  isLiveIter ? iterBadge : itStatus
                                }${
                                  !isLiveIter &&
                                  typeof it.eval_review?.score === "number"
                                    ? ` (${it.eval_review.score})`
                                    : ""
                                }`}
                                className="tab-item shrink-0 px-2.5 py-1 font-mono text-xs"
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
                    );
                  })()}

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
                                Run #{activeIteration.run_index} AI Review (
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
                                  Overall AI Review:{" "}
                                </span>
                                {overallNotes}
                              </p>
                            )}
                        </>
                      ) : (
                        overallNotes && (
                          <p>
                            <span className="font-semibold text-bea-text-strong">
                              AI Review:{" "}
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

      {/* MAIN BODY: Unified Sidebar (Unsaved Drafts + Saved Cases) & Test Set Overview / Live Draft / Case Detail Pane */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {sidebarCollapsed && (
          <div className="pointer-events-none absolute top-3 left-0 z-30">
            <button
              type="button"
              onClick={() => setSidebarCollapsed(false)}
              title="Show Test Cases sidebar"
              aria-label="Show Test Cases sidebar"
              className="widget-shadow pointer-events-auto flex cursor-pointer flex-col items-center gap-2 rounded-r-xl rounded-l-none border border-l-0 border-[var(--bea-border-strong)] bg-bea-card py-3 pr-2 pl-2 text-xs font-bold text-bea-text-strong transition-[padding,border-color,background-color] hover:border-solar-red hover:bg-bea-surface-subtle hover:pr-2.5"
            >
              <ListChecks
                className="size-3.5 shrink-0 text-solar-red"
                aria-hidden="true"
              />
              <span className="block max-h-44 overflow-hidden leading-snug whitespace-nowrap text-ellipsis [writing-mode:vertical-rl]">
                Test Cases
              </span>
            </button>
          </div>
        )}

        {/* Left Collapsible Sidebar */}
        <aside
          inert={sidebarCollapsed}
          aria-hidden={sidebarCollapsed || undefined}
          className={`flex shrink-0 flex-col overflow-hidden bg-bea-surface-subtle transition-[width,opacity,border-color] duration-200 ease-out motion-reduce:transition-none ${
            sidebarCollapsed
              ? "pointer-events-none w-0 border-r-0 opacity-0"
              : "w-[330px] border-r border-bea-border opacity-100"
          }`}
        >
          <div className="flex min-h-0 w-[330px] flex-1 flex-col">
            <div className="flex items-center justify-between border-b border-bea-border px-3 py-2.5">
              <div className="flex items-center gap-2">
                <span className="text-xs font-bold text-bea-text-strong">
                  Test Cases
                </span>
                <span className="font-mono text-xs font-semibold text-bea-text-secondary tabular-nums">
                  ({casesTotal + draftCases.length})
                </span>
              </div>
              <div className="flex items-center gap-1">
                {resolvedSuiteId && (
                  <button
                    type="button"
                    onClick={handleCreateDraftCase}
                    title="New Test Case Draft (chat live with target agent)"
                    aria-label="Add Test Case"
                    className="btn btn-sm btn-icon btn-secondary"
                  >
                    <Plus
                      className="size-3.5 shrink-0 text-solar-red"
                      aria-hidden="true"
                    />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setSidebarCollapsed(true)}
                  title="Collapse Test Cases sidebar"
                  aria-label="Collapse Test Cases sidebar"
                  className="btn btn-sm btn-icon btn-ghost"
                >
                  <PanelLeftClose className="size-4 shrink-0" aria-hidden="true" />
                </button>
              </div>
            </div>

            <div className="flex min-h-0 flex-1 flex-col">
              {/* Sidebar Search + Single Icon Filter Button */}
              <div className="flex items-center gap-2 border-b border-bea-border p-3">
                <div className="relative min-w-0 flex-1">
                  <Search
                    className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-bea-text-secondary"
                    aria-hidden="true"
                  />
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
                      title="Clear search"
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
                      aria-hidden="true"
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
                          className={`flex w-full cursor-pointer flex-col gap-1.5 rounded-xl border p-3 text-left transition ${getSidebarCardToneClass(
                            d.review?.status,
                            isSelected,
                            d.streaming || d.judging,
                            true
                          )}`}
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
                              <span className="shrink-0 text-[11px] font-medium text-solar-orange">
                                Unsaved
                              </span>
                              {d.sourceCaseId && (
                                <span className="tag tag-neutral py-0 text-[10px]">
                                  From {d.sourceCaseId}
                                </span>
                              )}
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
                                ? "AI Reviewing..."
                                : d.review?.notes || "Playground draft"}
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
                          className={`flex w-full cursor-pointer flex-col gap-1.5 rounded-xl border p-3 text-left transition ${getSidebarCardToneClass(
                            c.status,
                            isSelected,
                            Boolean(liveProg),
                            false
                          )}`}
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
          </div>
        </aside>

        {/* Right Case Detail / Live Draft Pane */}
        <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-bea-canvas/45">
          {!resolvedSuiteId ||
          (!activeDraft &&
            !overview?.has_questions &&
            !casesLoading &&
            casesTotal === 0) ? (
            <div
              className={`flex-1 overflow-y-auto p-5 transition-[padding] duration-200 ease-out motion-reduce:transition-none ${
                sidebarCollapsed ? "pl-12" : ""
              }`}
            >
              <div className="card mx-auto mt-10 max-w-xl space-y-4 border-dashed p-8 text-center">
                <div className="text-section-title">
                  {resolvedSuiteId
                    ? `Test Set "${activeSuite?.name}" has no test cases yet`
                    : `No Test Sets configured for ${projectName} (${activeEnv.toUpperCase()})`}
                </div>
                <p className="text-muted text-xs">
                  All Test Sets, Test Cases, Grading Rules, and Results are stored in SQLite DB (never polluting target repositories).
                </p>
                <div className="flex flex-wrap justify-center gap-2">
                  {resolvedSuiteId && (
                    <button
                      type="button"
                      onClick={handleCreateDraftCase}
                      className="btn btn-sm btn-solar"
                    >
                      <Plus className="size-3.5 shrink-0" aria-hidden="true" />
                      <span>Add Test Case</span>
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
                    <span>Create Empty Test Set</span>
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
              {/* Live Draft Transcript + Left Margin Expectations */}
              <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                <EvalTranscriptCanvas
                  conversationKey={`draft:${projectId}:${resolvedSuiteId}:${activeDraft.draftId}`}
                  messages={activeDraftTranscript.messages}
                  streaming={activeDraft.streaming}
                  initialScrollPosition="bottom"
                  hideLeftMargin={!showCommentsColumn}
                  onToggleLeftMargin={toggleCommentsColumn}
                  hasOuterLeftTab={sidebarCollapsed}
                  renderLeftMargin={renderDraftLeftAside}
                  renderHeaderStart={renderDraftHeaderStart}
                  renderHeaderEnd={renderDraftHeaderEnd}
                  renderFloatingActions={renderDraftFloatingActions}
                  renderUserBody={renderDraftUserBody}
                  renderFooter={renderDraftFooter}
                  getAssistantBubbleClassName={getDraftBubbleClassName}
                  renderEmptyState={renderDraftEmptyState}
                />
              </div>

              {/* Live Target Agent Composer with file/image upload */}
              <TargetAgentComposer
                projectId={projectId}
                suiteId={resolvedSuiteId}
                streaming={activeDraft.streaming}
                hasEndpoint={Boolean(overview?.has_config)}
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
            <div
              className={`flex-1 overflow-y-auto p-6 pb-16 transition-[padding] duration-200 ease-out motion-reduce:transition-none ${
                sidebarCollapsed ? "pl-12" : ""
              }`}
            >
              <div className="mx-auto max-w-4xl space-y-5">
                {/* Triage Header & Quick Actions */}
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-section-title">
                        {activeSuite?.name || "Test Set Overview"}
                      </h2>
                      <span className="tag tag-neutral py-0 font-mono text-[10px] uppercase">
                        <span>{activeEnv}</span>
                      </span>
                      {isViewingLiveRun && (
                        <span className="tag tag-info py-0 text-[10px]">
                          <span className="size-1.5 animate-pulse rounded-full bg-bea-blue" />
                          <span>Live Run</span>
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
                            totalCases === 1 ? "test case" : "test cases"
                          } in test set · ${evaluatedCases} tested · Last run ${formatRelativeTime(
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
                            Rerun Failing ({failingIds.length})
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
                          {evaluatedCases > 0 ? (
                            <RotateCcw
                              className="size-3.5 shrink-0"
                              aria-hidden="true"
                            />
                          ) : (
                            <Play
                              className="size-3.5 shrink-0"
                              aria-hidden="true"
                            />
                          )}
                          <span>
                            {evaluatedCases > 0 ? "Rerun All" : "Run All Tests"}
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
                      <span>Add Test Case</span>
                    </button>

                    {completedRunsCount >= 2 && (
                      <button
                        type="button"
                        onClick={() => openRunHistoryModal("compare")}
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
                        title={`Add @suite:${resolvedSuiteId} to AI Assistant chat`}
                        aria-label={`Ask AI Assistant about test set ${activeSuite?.name || resolvedSuiteId}`}
                        className="btn btn-sm btn-secondary"
                      >
                        <Sparkles
                          className="size-3.5 shrink-0 text-solar-red"
                          aria-hidden="true"
                        />
                        <span>AI Assistant</span>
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
                        {(showAllPerRun
                          ? summary.per_run
                          : summary.per_run.slice(0, 20)
                        ).map((r) => (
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
                        {summary.per_run.length > 20 && (
                          <button
                            type="button"
                            onClick={() => setShowAllPerRun((prev) => !prev)}
                            className="btn btn-sm btn-secondary h-6 min-h-0 px-2 font-mono text-[10px]"
                          >
                            {showAllPerRun
                              ? "Collapse"
                              : `+${summary.per_run.length - 20} more runs`}
                          </button>
                        )}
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
                          ? "Tests are running — waiting for live results..."
                          : "No test results recorded yet for this test set. Run tests to view scores and identify failing cases."}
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
                              <span>Run Tests</span>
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
                          All {evaluatedCases} tested cases are passing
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
                      in this test set. Clear sidebar filters or use the sidebar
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
            <div
              className={`flex-1 overflow-y-auto p-5 transition-[padding] duration-200 ease-out motion-reduce:transition-none ${
                sidebarCollapsed ? "pl-12" : ""
              }`}
            >
              <div className="alert alert-danger mx-auto max-w-2xl text-xs">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <span>{detailError}</span>
              </div>
            </div>
          ) : !displayCaseDetail ? (
            <div
              className={`flex-1 overflow-y-auto p-5 transition-[padding] duration-200 ease-out motion-reduce:transition-none ${
                sidebarCollapsed ? "pl-12" : ""
              }`}
            >
              <div className="py-16 text-center text-xs text-bea-text-secondary">
                Unable to load case detail for {selectedCaseId}.
              </div>
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <EvalTranscriptCanvas
                conversationKey={`case:${displayCaseDetail.id}:${activeIteration?.run_index ?? "latest"}`}
                messages={caseTranscript.messages}
                streaming={Boolean(
                  isViewingLiveRun && liveSnapshot.status === "running"
                )}
                initialScrollPosition="top"
                hideLeftMargin={!showCommentsColumn}
                onToggleLeftMargin={toggleCommentsColumn}
                hasOuterLeftTab={sidebarCollapsed}
                renderLeftMargin={renderCaseLeftAside}
                renderHeaderStart={renderCaseHeaderStart}
                renderHeaderEnd={renderCaseHeaderEnd}
                renderUserBody={renderCaseUserBody}
                renderFloatingActions={renderCaseFloatingActions}
                renderAssistantEmpty={renderCaseAssistantEmpty}
                renderFooter={renderCaseFooter}
                getAssistantBubbleClassName={getCaseBubbleClassName}
              />
            </div>
          )}
        </main>
      </div>

      {/* Run History, Results & Compare Modal */}
      {logsModalOpen && (
        <div
          onClick={() => setLogsModalOpen(false)}
          className="modal-backdrop"
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`Run History — ${activeSuite?.name || projectName}`}
            onClick={(e) => e.stopPropagation()}
            className="modal-panel flex max-h-[85vh] max-w-5xl flex-col overflow-hidden p-0"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-bea-border px-5 py-3.5">
              <div className="flex items-center gap-2.5">
                <FileText className="size-4 shrink-0 text-bea-blue" />
                <h3 className="text-section-title">
                  Run History — {activeSuite?.name || projectName} (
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
                  aria-label="Run history views"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={historyTab === "logs"}
                    onClick={() => {
                      setHistoryTab("logs");
                      if (!activeModalRun) {
                        const runsList = overview?.runs || [];
                        const defaultRun =
                          (selectedJobId
                            ? runsList.find((r) => r.job_id === selectedJobId)
                            : null) ||
                          runsList[0] ||
                          null;
                        if (defaultRun) {
                          setSelectedModalRunId(defaultRun.job_id);
                        }
                      }
                    }}
                    className="tab-item px-3 py-1.5 text-xs"
                  >
                    <FileText className="size-3.5 shrink-0" />
                    <span>Run Results</span>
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
                  title="Close run history modal"
                  aria-label="Close run history modal"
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
                      setSelectedModalRunId("");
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
                  {(overview?.runs || []).map((r) => {
                    const isViewingSnapshot = selectedJobId === r.job_id;
                    const isViewingLogs =
                      !selectedLatestInHistory &&
                      activeModalRun?.job_id === r.job_id;
                    const isMutating = mutatingRunId === r.job_id;
                    const isConfirmingDelete = confirmDeleteJobId === r.job_id;
                    const runSummary = r.summary;
                    const runScore = runSummary?.score_pct;
                    const runEvaluated = runSummary?.evaluated_cases ?? 0;
                    return (
                      <div
                        key={r.job_id}
                        onClick={() => {
                          setSelectedLatestInHistory(false);
                          setSelectedModalRunId(r.job_id);
                        }}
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
                            setSelectedLatestInHistory(false);
                            setSelectedModalRunId(r.job_id);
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
                                  title="Delete past run"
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
                                  ? "Viewing this run in dashboard (click to return to latest)"
                                  : r.status === "running"
                                    ? `View live run ${r.job_id} in dashboard`
                                    : `Open run ${r.job_id} in dashboard`
                              }
                              aria-label={
                                isViewingSnapshot
                                  ? `Return from run ${r.job_id}`
                                  : r.status === "running"
                                    ? `View live run ${r.job_id}`
                                    : `Open run ${r.job_id}`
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

                {/* Right Pane: Merged Latest Summary OR Run Summary & Per-Case Breakdown */}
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
                  <RunResultsDetail
                    projectId={projectId}
                    suiteId={resolvedSuiteId}
                    activeEnv={activeEnv}
                    selectedRun={activeModalRun}
                    isEvalRunning={isEvalRunning}
                    selectedJobId={selectedJobId}
                    onLoadInDashboard={(r) => {
                      const isViewingSnapshot = selectedJobId === r.job_id;
                      if (r.status === "running" && r.job_id === runningJobId) {
                        setViewPriorDuringRun(false);
                        onSelectJobId?.("");
                      } else {
                        onSelectJobId?.(isViewingSnapshot ? "" : r.job_id);
                      }
                      setLogsModalOpen(false);
                    }}
                    onJumpToCaseSnapshot={jumpToCaseSnapshot}
                  />
                )}
              </div>
            ) : (
              /* Compare Runs Tab */
              <CompareRunsPanel
                projectId={projectId}
                suiteId={resolvedSuiteId}
                activeEnv={activeEnv}
                runs={overview?.runs || []}
                compareBaseJobId={compareBaseJobId}
                compareTargetJobId={compareTargetJobId}
                onChangeBaseJobId={setCompareBaseJobId}
                onChangeTargetJobId={setCompareTargetJobId}
                compareResult={compareResult}
                compareLoading={compareLoading}
                compareError={compareError}
                hasConfig={Boolean(overview?.has_config)}
                isEvalRunning={isEvalRunning}
                onJumpToCaseSnapshot={jumpToCaseSnapshot}
                onRunCases={(caseIdsCsv) => {
                  setLogsModalOpen(false);
                  onStartRun({
                    suite_id: resolvedSuiteId,
                    case_ids: caseIdsCsv,
                    runs: suiteRunCount,
                    triggered_by: actorName.trim() || undefined,
                  });
                }}
                onAskReference={(token) => {
                  setLogsModalOpen(false);
                  onAskReference(token);
                }}
              />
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
      {/* Save Draft Case to Test Set Modal */}
      {promoteModalOpen && promotingDraft && (() => {
        const modalTitle = `Save ${promotingDraft.draftId || "Draft"} to Test Cases`;
        const turnCount = promotingDraft.turns.length;
        const reviewSnapshot = promotingDraft.review;
        const normalizedTargetId = promoteCaseId.trim().toLowerCase();
        const existingCaseMatch = Boolean(
          normalizedTargetId &&
            cases.some((c) => c.id.toLowerCase() === normalizedTargetId)
        );
        const isUpdatingExisting = existingCaseMatch && promoteOverwrite;
        const closePromoteModal = () => {
          setPromoteModalOpen(false);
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
                  title="Close save modal"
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
                    {isUpdatingExisting ? (
                      <>
                        Updates existing case{" "}
                        <span className="font-mono font-semibold text-bea-text-strong">
                          {promoteCaseId.trim()}
                        </span>{" "}
                        ({turnCount} {turnCount === 1 ? "turn" : "turns"}) and
                        creates a new Latest Result record in{" "}
                        <span className="font-semibold text-bea-text-strong">
                          {activeSuite?.name || resolvedSuiteId}
                        </span>
                        .
                      </>
                    ) : (
                      <>
                        Saves all {turnCount}{" "}
                        {turnCount === 1 ? "turn" : "turns"} as a new case and
                        creates a Latest Result record in{" "}
                        <span className="font-semibold text-bea-text-strong">
                          {activeSuite?.name || resolvedSuiteId}
                        </span>
                        .
                      </>
                    )}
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
                    Overwrite if a test case with this ID already exists
                  </span>
                </label>

                {reviewSnapshot && (
                  <div className="alert alert-info py-2 text-xs">
                    <Info
                      className="mt-0.5 size-4 shrink-0 text-bea-blue"
                      aria-hidden="true"
                    />
                    <span>
                      Latest AI Review result (
                      <span className="font-mono font-semibold">
                        {reviewSnapshot.status}
                        {typeof reviewSnapshot.score === "number"
                          ? ` · ${reviewSnapshot.score}`
                          : ""}
                      </span>
                      ) will be saved alongside the test case.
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
                      {promotingCase
                        ? "Saving..."
                        : isUpdatingExisting
                        ? "Update Case & Create Result"
                        : "Create Case & Result"}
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
