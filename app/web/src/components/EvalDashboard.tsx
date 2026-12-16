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
  Archive,
  ArchiveRestore,
  ArrowLeft,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clock,
  Download,
  Eye,
  FileCode2,
  FileJson,
  FileSpreadsheet,
  FileText,
  FlaskConical,
  GitCompare,
  History,
  Info,
  Layers,
  ListChecks,
  Loader2,
  MoreVertical,
  Paperclip,
  Pencil,
  Pin,
  PinOff,
  Play,
  Plus,
  RotateCcw,
  Save,
  Scale,
  Search,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  User,
  X,
  XCircle,
} from "lucide-react";
import { CaseEvalHistoryModal } from "@/components/CaseEvalHistoryModal";
import { CompareRunsPanel } from "@/components/CompareRunsPanel";
import {
  EvalArtifactPreview,
  resolveArtifactWebUrl,
} from "@/components/EvalArtifactPreview";
import { EvalMarkdown } from "@/components/EvalMarkdown";
import {
  EvalTranscriptCanvas,
  TRANSCRIPT_FLOATING_ACTION_BTN_CLASS,
} from "@/components/EvalTranscriptCanvas";
import { ExpectationCommentCard } from "@/components/ExpectationCommentCard";
import { LatestRunSummaryPane } from "@/components/LatestRunSummaryPane";
import { LiveCaseStageStepper } from "@/components/LiveCaseStageStepper";
import { LiveElapsedTimer } from "@/components/LiveElapsedTimer";
import { LiveRunBanner } from "@/components/LiveRunBanner";
import { RepeatedRunsTabBar } from "@/components/RepeatedRunsTabBar";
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
  dedupeCaseIds,
  formatCaseIdsFilterDisplay,
  getVisibleSelectionState,
  orderSelectedCaseIds,
  pruneSelectionToKnownIds,
  toggleCaseSelection,
  toggleSelectAllVisible,
} from "@/lib/caseSelection";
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
import {
  RECESSED_BUBBLE_EMPTY_TEXT_CLASS,
  RECESSED_BUBBLE_INLINE_EDIT_TRIGGER_CLASS,
} from "@/lib/evalBubbleStyles";
import { detectEndpointTarget } from "@/lib/endpointTarget";
import {
  getEvalDashboardStorageKey,
  readEvalDashboardState,
  writeEvalDashboardState,
} from "@/lib/evalDashboardStorage";
import type { EvalRunStore } from "@/lib/evalRunStore";
import {
  formatRelativeTime,
  formatRunDateTime,
  formatRunDisplayName,
  formatRunTimeLabel,
} from "@/lib/evalFormat";
import {
  getTurnExpectation,
  turnsToChatMessages,
} from "@/lib/evalTranscriptAdapter";
import {
  applySelectedCaseFallbackProgress,
  deriveLiveProgressFromDetail,
  formatCaseProgressBadge,
  getLiveCaseActivityInfo,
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
  EvalCasesArchiveResponse,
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

export interface EvalStartRunRequest {
  suite_id?: string;
  case_ids?: string | string[];
  turn?: number;
  runs?: number;
  source_job_id?: string;
  name?: string;
}

interface EvalDashboardProps {
  projectId: string;
  projectName: string;
  activeEnv: EnvName;
  activeRepoPath?: string;
  activeBranch?: string | null;
  activeSuiteId: string;
  selectedJobId?: string;
  activeJobId?: string | null;
  urlCaseId?: string;
  urlRunIndex?: number | null;
  overview: EvalOverview | null;
  overviewVersion: number;
  evalRunStore: EvalRunStore;
  isEvalRunning: boolean;
  isStartingRun?: boolean;
  onSelectSuite: (suiteId: string) => void;
  onSelectJobId?: (jobId: string) => void;
  onUrlCaseChange?: (
    caseId: string,
    runIndex: number | null,
    suiteIdOverride?: string
  ) => void;
  onRefresh: () => void;
  onStartRun: (req: EvalStartRunRequest) => void;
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
    return "border-bea-border border-l-4 border-l-bea-emerald bg-bea-card";
  }
  if (s === "PARTIAL") {
    return "border-bea-border border-l-4 border-l-solar-orange bg-bea-card";
  }
  if (s === "FAIL") {
    return "border-bea-border border-l-4 border-l-solar-red bg-bea-card";
  }
  return "border-bea-border bg-bea-card";
}

function getReviewBannerStripeClass(status?: string): string {
  const s = (status || "PENDING").toUpperCase();
  if (s === "PASS") return "border-l-bea-emerald";
  if (s === "PARTIAL") return "border-l-solar-orange";
  if (s === "FAIL") return "border-l-solar-red";
  return "border-l-bea-border-strong";
}

function getCaseHeroBannerClass(status?: string): string {
  const s = (status || "PENDING").toUpperCase();
  if (s === "PASS") {
    return "border-l-[5px] border-l-bea-emerald border-b-2 border-b-bea-emerald/40 bg-gradient-to-r from-bea-emerald/[0.08] via-bea-card to-bea-card";
  }
  if (s === "PARTIAL") {
    return "border-l-[5px] border-l-solar-orange border-b-2 border-b-solar-orange/45 bg-gradient-to-r from-solar-orange/[0.09] via-bea-card to-bea-card";
  }
  if (s === "FAIL") {
    return "border-l-[5px] border-l-solar-red border-b-2 border-b-solar-red/40 bg-gradient-to-r from-solar-red/[0.08] via-bea-card to-bea-card";
  }
  return "border-l-[5px] border-l-bea-border-strong border-b border-bea-border bg-bea-card";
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
      ? `border-solar-orange ${borderKind} border-l-4 bg-solar-orange/[0.08] shadow-xs ring-1 ring-solar-orange/25`
      : `border-solar-orange/60 ${borderKind} bg-bea-card hover:border-solar-orange`;
  }
  if (!isSelected) {
    return `border-bea-border ${borderKind} bg-bea-card hover:border-bea-border-strong`;
  }
  if (s === "PASS") {
    return `border-bea-emerald ${borderKind} border-l-4 bg-bea-emerald/[0.06] shadow-xs ring-1 ring-bea-emerald/25`;
  }
  if (s === "PARTIAL") {
    return `border-solar-orange ${borderKind} border-l-4 bg-solar-orange/[0.07] shadow-xs ring-1 ring-solar-orange/25`;
  }
  if (s === "FAIL") {
    return `border-solar-red ${borderKind} border-l-4 bg-solar-red/[0.06] shadow-xs ring-1 ring-solar-red/25`;
  }
  return `border-bea-border-strong ${borderKind} border-l-4 bg-bea-card shadow-xs ring-1 ring-bea-border-strong/25`;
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
    <div className="mt-2.5 flex flex-wrap gap-2 border-t border-bea-border pt-2">
      {atts.map((att, ai) => {
        const attUrl = resolveArtifactWebUrl(
          att.url ||
            (att.fixture_id ? `/api/eval/fixtures/${att.fixture_id}` : "")
        );
        const isImg = isImageEvalAttachment(att);
        return (
          <div
            key={`${att.fixture_id || att.name}-${ai}`}
            className="flex items-center gap-2 rounded border border-bea-border bg-bea-card px-2 py-1 text-xs text-bea-text-strong"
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
              <Paperclip
                className="size-3.5 shrink-0 text-bea-text-secondary"
                aria-hidden="true"
              />
            )}
            {attUrl ? (
              <a
                href={attUrl}
                target="_blank"
                rel="noopener noreferrer"
                title={att.gcs_uri || att.name}
                className="max-w-[220px] truncate font-mono text-xs underline decoration-bea-text-secondary/60 underline-offset-2 hover:decoration-bea-text-strong"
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
  const hasMultimodalPreview = Boolean(rawResp?.artifacts?.length);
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
  urlCaseId = "",
  urlRunIndex = null,
  overview,
  overviewVersion,
  evalRunStore,
  isEvalRunning,
  isStartingRun = false,
  onSelectSuite,
  onSelectJobId,
  onUrlCaseChange,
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

  useEffect(() => {
    setViewPriorDuringRun(false);
  }, [activeJobId]);
  const [selectedLatestInHistory, setSelectedLatestInHistory] = useState(false);
  // Dropdown & popover open states
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [runMenuOpen, setRunMenuOpen] = useState(false);
  const [batchRunMenuOpen, setBatchRunMenuOpen] = useState(false);
  const [batchOverflowMenuOpen, setBatchOverflowMenuOpen] = useState(false);
  const [sidebarFilterOpen, setSidebarFilterOpen] = useState(false);
  const [detailRunMenuOpen, setDetailRunMenuOpen] = useState(false);
  const [detailExportMenuOpen, setDetailExportMenuOpen] = useState(false);
  const [draftActionMenuOpen, setDraftActionMenuOpen] = useState(false);
  const [draftOverflowMenuOpen, setDraftOverflowMenuOpen] = useState(false);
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
  const batchRunMenuRef = useRef<HTMLDivElement | null>(null);
  const batchOverflowMenuRef = useRef<HTMLDivElement | null>(null);
  const sidebarFilterRef = useRef<HTMLDivElement | null>(null);
  const detailRunMenuRef = useRef<HTMLDivElement | null>(null);
  const detailExportMenuRef = useRef<HTMLDivElement | null>(null);
  const draftActionMenuRef = useRef<HTMLDivElement | null>(null);
  const draftOverflowMenuRef = useRef<HTMLDivElement | null>(null);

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
  const [caseViewMode, setCaseViewMode] = useState<"active" | "archived">(
    "active"
  );
  const [statusFilters, setStatusFilters] = useState<StatusValue[]>([]);
  const [turnFilter, setTurnFilter] = useState<TurnFilter>("ALL");
  const [sortBy, setSortBy] = useState<SortBy>("ORDER");
  const [caseSearch, setCaseSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");

  // Sidebar multi-select checkboxes & archive/restore mutations
  const [checkedCaseIds, setCheckedCaseIds] = useState<Set<string>>(
    () => new Set()
  );
  const [archiveConfirmIds, setArchiveConfirmIds] = useState<string[] | null>(
    null
  );
  const [mutatingArchive, setMutatingArchive] = useState(false);
  const [archiveError, setArchiveError] = useState<string | null>(null);
  const [actionToast, setActionToast] = useState<{
    id: number;
    tone: "success" | "info" | "error";
    message: string;
    undoCaseIds?: string[];
  } | null>(null);
  const selectAllCheckboxRef = useRef<HTMLInputElement | null>(null);

  // AI review expansion state in Cases view
  const [judgeSummaryExpanded, setJudgeSummaryExpanded] = useState(false);

  // Inline user prompt editing (Playground mode only)
  const [editingPromptKey, setEditingPromptKey] = useState<string | null>(null);
  const [editingPromptText, setEditingPromptText] = useState("");
  const [promptError, setPromptError] = useState<string | null>(null);

  // Save/Promote modal for promoting an unsaved Playground draft to SQLite
  const [promoteModalOpen, setPromoteModalOpen] = useState(false);
  const [promotingDraftId, setPromotingDraftId] = useState<string>("");
  const [promoteCaseId, setPromoteCaseId] = useState("");
  const [promoteOverwrite, setPromoteOverwrite] = useState(false);
  const [promotingCase, setPromotingCase] = useState(false);
  const [promoteError, setPromoteError] = useState<string | null>(null);

  // Cases list & pagination
  const [cases, setCases] = useState<EvalCaseSummary[]>([]);
  const [casesTotal, setCasesTotal] = useState(0);
  const [casesHasMore, setCasesHasMore] = useState(false);
  const [casesLoading, setCasesLoading] = useState(false);

  // Selected case detail & active iteration index (for multi-run inspection)
  const [selectedCaseId, setSelectedCaseId] = useState<string>(urlCaseId);
  const selectedCaseIdRef = useRef<string>(selectedCaseId);
  selectedCaseIdRef.current = selectedCaseId;
  const [caseDetail, setCaseDetail] = useState<EvalCaseDetail | null>(null);
  const [selectedIterRun, setSelectedIterRun] = useState<number | null>(
    urlRunIndex
  );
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

  const activeSuite = overview?.active_suite || null;
  const resolvedSuiteId = activeSuite?.id || activeSuiteId || "";
  const resolvedSuiteIdRef = useRef<string>(resolvedSuiteId);
  resolvedSuiteIdRef.current = resolvedSuiteId;

  const urlCaseIdRef = useRef<string>(urlCaseId);
  urlCaseIdRef.current = urlCaseId;
  const urlRunIndexRef = useRef<number | null>(urlRunIndex);
  urlRunIndexRef.current = urlRunIndex;
  const pendingUrlCaseRef = useRef<string | undefined>(undefined);
  const pendingUrlRunRef = useRef<number | null | undefined>(undefined);

  const selectCase = useCallback(
    (
      nextCaseId: string,
      nextRunIndex: number | null = null,
      opts?: { syncUrl?: boolean }
    ) => {
      const cleanCase = nextCaseId.trim();
      const cleanRun = cleanCase ? nextRunIndex : null;
      selectedCaseIdRef.current = cleanCase;
      setSelectedCaseId(cleanCase);
      setSelectedIterRun(cleanRun);
      if (opts?.syncUrl !== false) {
        if (cleanCase !== urlCaseIdRef.current) {
          pendingUrlCaseRef.current = cleanCase;
        }
        if (cleanRun !== urlRunIndexRef.current) {
          pendingUrlRunRef.current = cleanRun;
        }
        onUrlCaseChange?.(cleanCase, cleanRun, resolvedSuiteIdRef.current);
      }
    },
    [onUrlCaseChange]
  );

  const selectIterRun = useCallback(
    (nextRunIndex: number | null, opts?: { syncUrl?: boolean }) => {
      setSelectedIterRun(nextRunIndex);
      const currCase = selectedCaseIdRef.current;
      if (opts?.syncUrl !== false && currCase) {
        if (currCase !== urlCaseIdRef.current) {
          pendingUrlCaseRef.current = currCase;
        }
        if (nextRunIndex !== urlRunIndexRef.current) {
          pendingUrlRunRef.current = nextRunIndex;
        }
        onUrlCaseChange?.(currCase, nextRunIndex, resolvedSuiteIdRef.current);
      }
    },
    [onUrlCaseChange]
  );

  useEffect(() => {
    if (pendingUrlCaseRef.current !== undefined) {
      if (urlCaseId === pendingUrlCaseRef.current) {
        pendingUrlCaseRef.current = undefined;
      }
      return;
    }
    setSelectedCaseId((curr) => (curr === urlCaseId ? curr : urlCaseId));
  }, [urlCaseId]);

  useEffect(() => {
    if (pendingUrlRunRef.current !== undefined) {
      if (urlRunIndex === pendingUrlRunRef.current) {
        pendingUrlRunRef.current = undefined;
      }
      return;
    }
    setSelectedIterRun((curr) => (curr === urlRunIndex ? curr : urlRunIndex));
  }, [urlRunIndex]);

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
    setDraftOverflowMenuOpen(false);
    setBatchRunMenuOpen(false);
    setBatchOverflowMenuOpen(false);
  }, []);

  // Outside-click & Escape dismissal for all dropdowns/popovers
  useEffect(() => {
    const anyOpen =
      exportMenuOpen ||
      runMenuOpen ||
      sidebarFilterOpen ||
      detailRunMenuOpen ||
      detailExportMenuOpen ||
      draftActionMenuOpen ||
      draftOverflowMenuOpen ||
      batchRunMenuOpen ||
      batchOverflowMenuOpen;
    if (!anyOpen) return;

    const refs = [
      exportMenuRef,
      runMenuRef,
      sidebarFilterRef,
      detailRunMenuRef,
      detailExportMenuRef,
      draftActionMenuRef,
      draftOverflowMenuRef,
      batchRunMenuRef,
      batchOverflowMenuRef,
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
    draftOverflowMenuOpen,
    batchRunMenuOpen,
    batchOverflowMenuOpen,
    closeAllMenus,
  ]);

  const [pendingRunModal, setPendingRunModal] = useState<{
    req: Omit<EvalStartRunRequest, "name">;
    scopeLabel: string;
  } | null>(null);
  const [runNameDraft, setRunNameDraft] = useState("");
  const runNameInputRef = useRef<HTMLInputElement | null>(null);

  const requestStartRun = useCallback(
    (req: Omit<EvalStartRunRequest, "name">, scopeLabel: string) => {
      closeAllMenus();
      const suggested = `Run ${activeSuite?.next_run_number ?? 1}`;
      setRunNameDraft(suggested);
      setPendingRunModal({ req, scopeLabel });
    },
    [activeSuite?.next_run_number, closeAllMenus]
  );

  const confirmStartRun = useCallback(
    (e?: React.FormEvent) => {
      e?.preventDefault();
      if (!pendingRunModal || isStartingRun) return;
      const suggested = `Run ${activeSuite?.next_run_number ?? 1}`;
      const finalName = runNameDraft.trim() || suggested;
      const reqPayload: EvalStartRunRequest = {
        ...pendingRunModal.req,
        name: finalName,
      };
      setPendingRunModal(null);
      onStartRun(reqPayload);
    },
    [
      pendingRunModal,
      isStartingRun,
      activeSuite?.next_run_number,
      runNameDraft,
      onStartRun,
    ]
  );

  useEffect(() => {
    if (!pendingRunModal) return;
    const rafId = window.requestAnimationFrame(() => {
      const input = runNameInputRef.current;
      if (input) {
        input.focus();
        input.select();
      }
    });
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !isStartingRun) {
        setPendingRunModal(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [pendingRunModal, isStartingRun]);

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

  useEffect(() => {
    if (!archiveConfirmIds) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !mutatingArchive) {
        setArchiveConfirmIds(null);
        setArchiveError(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [archiveConfirmIds, mutatingArchive]);

  useEffect(() => {
    if (!actionToast) return;
    const timer = window.setTimeout(() => {
      setActionToast((curr) =>
        curr && curr.id === actionToast.id ? null : curr
      );
    }, 5500);
    return () => window.clearTimeout(timer);
  }, [actionToast]);

  // Clear cases when overview clears
  useEffect(() => {
    if (!overview) {
      setCases([]);
      setCasesTotal(0);
      setCasesHasMore(false);
    }
  }, [overview]);

  const storageKey = useMemo(
    () => getEvalDashboardStorageKey(projectId, activeEnv, resolvedSuiteId),
    [projectId, activeEnv, resolvedSuiteId]
  );
  const [hydratedStorageKey, setHydratedStorageKey] = useState("");

  // Hydrate unsaved draft cases & dashboard UI/filter state per (project, env, suite) tab session
  useEffect(() => {
    setCaseViewMode("active");
    setCheckedCaseIds(new Set());
    setArchiveConfirmIds(null);
    setArchiveError(null);
    for (const ctrl of Object.values(draftAbortRefs.current)) {
      ctrl.abort();
    }
    draftAbortRefs.current = {};
    setCaseDetail(null);
    setPromoteModalOpen(false);
    setPromotingDraftId("");
    setEditingPromptKey(null);
    setEditingPromptText("");
    setPromptError(null);
    setDraftActionMenuOpen(false);
    pendingUrlCaseRef.current = undefined;
    pendingUrlRunRef.current = undefined;

    if (!storageKey) {
      draftCasesRef.current = [];
      setDraftCases([]);
      setStatusFilters([]);
      setTurnFilter("ALL");
      setSortBy("ORDER");
      setCaseSearch("");
      setDebouncedSearch("");
      setSidebarCollapsed(false);
      setSuiteRunCount(1);
      setCaseRunCount(1);
      setJudgeSummaryExpanded(false);
      setHydratedStorageKey("");
      return;
    }

    const saved = readEvalDashboardState(storageKey);
    draftCasesRef.current = saved.draftCases;
    setDraftCases(saved.draftCases);
    setStatusFilters(saved.statusFilters);
    setTurnFilter(saved.turnFilter);
    setSortBy(saved.sortBy);
    setCaseSearch(saved.caseSearch);
    setDebouncedSearch(saved.caseSearch.trim());
    setSidebarCollapsed(saved.sidebarCollapsed);
    setSuiteRunCount(saved.suiteRunCount);
    setCaseRunCount(saved.caseRunCount);
    setJudgeSummaryExpanded(saved.judgeSummaryExpanded);
    setHydratedStorageKey(storageKey);
  }, [storageKey]);

  // Persist unsaved draft cases & dashboard UI/filter state to sessionStorage
  useEffect(() => {
    if (!storageKey || hydratedStorageKey !== storageKey) return;
    writeEvalDashboardState(storageKey, {
      draftCases,
      statusFilters,
      turnFilter,
      sortBy,
      caseSearch,
      sidebarCollapsed,
      suiteRunCount,
      caseRunCount,
      iterStatusFilter: "ALL",
      judgeSummaryExpanded,
    });
  }, [
    storageKey,
    hydratedStorageKey,
    draftCases,
    statusFilters,
    turnFilter,
    sortBy,
    caseSearch,
    sidebarCollapsed,
    suiteRunCount,
    caseRunCount,
    judgeSummaryExpanded,
  ]);

  // Clear batch selection when view mode or snapshot job changes
  useEffect(() => {
    setCheckedCaseIds(new Set());
    setArchiveConfirmIds(null);
    setArchiveError(null);
    setBatchRunMenuOpen(false);
  }, [caseViewMode, effectiveJobId]);

  useEffect(() => {
    if (checkedCaseIds.size === 0) {
      setBatchRunMenuOpen(false);
    }
  }, [checkedCaseIds.size]);

  // Abort all in-flight draft streams on unmount
  useEffect(() => {
    const aborts = draftAbortRefs.current;
    return () => {
      for (const ctrl of Object.values(aborts)) {
        ctrl.abort();
      }
    };
  }, []);

  // Reset inline edit & view-only expansion state when navigating between cases or jobs
  const prevNavRef = useRef({ selectedCaseId, selectedJobId });
  useEffect(() => {
    setEditingPromptKey(null);
    setEditingPromptText("");
    setPromptError(null);
    setDraftActionMenuOpen(false);
    if (
      prevNavRef.current.selectedCaseId !== selectedCaseId ||
      prevNavRef.current.selectedJobId !== selectedJobId
    ) {
      prevNavRef.current = { selectedCaseId, selectedJobId };
      setJudgeSummaryExpanded(false);
    }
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
        const archivedParam = effectiveJobId ? "all" : caseViewMode;
        const params = new URLSearchParams({
          env: activeEnv,
          status: statusParam,
          turn_filter: turnFilter,
          sort_by: sortBy,
          archived: archivedParam,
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
          const incomingIds = incoming.map((c) => c.id);
          setCheckedCaseIds((curr) => pruneSelectionToKnownIds(curr, incomingIds));
          const pendingCase = pendingJumpCaseIdRef.current;
          if (pendingCase) {
            pendingJumpCaseIdRef.current = null;
            selectCase(pendingCase, null);
          } else {
            const curr = selectedCaseIdRef.current;
            const keepDraft =
              Boolean(curr) &&
              draftCasesRef.current.some((d) => d.draftId === curr);
            const keepSaved =
              Boolean(curr) && incoming.some((c) => c.id === curr);
            if (curr && !keepDraft && !keepSaved) {
              selectCase("", null);
            }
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
      caseViewMode,
      statusFilters,
      turnFilter,
      sortBy,
      debouncedSearch,
      selectCase,
    ]
  );

  useEffect(() => {
    if (storageKey && hydratedStorageKey !== storageKey) return;
    void fetchCasesPage(0, false);
  }, [
    fetchCasesPage,
    overviewVersion,
    caseDetailVersion,
    storageKey,
    hydratedStorageKey,
  ]);

  useEffect(() => {
    onCasesLoaded?.(cases);
  }, [cases, onCasesLoaded]);

  const isDraftSelected = Boolean(activeDraft);

  // Fetch full case detail (skip for client-side unsaved drafts)
  useEffect(() => {
    if (storageKey && hydratedStorageKey !== storageKey) return;
    if (!selectedCaseId || isDraftSelected) {
      setCaseDetail(null);
      setSelectedIterRun(null);
      setDetailError(null);
      setDetailLoading(false);
      return;
    }
    if (!projectId || !resolvedSuiteId) {
      setCaseDetail(null);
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
    storageKey,
    hydratedStorageKey,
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

  const [recentlyCompletedCase, setRecentlyCompletedCase] = useState<{
    caseId: string;
    status: string;
  } | null>(null);

  useEffect(() => {
    if (!isViewingLiveRun || !liveSnapshot.lastCompletedCase) return;
    const { caseId } = liveSnapshot.lastCompletedCase;
    const status =
      liveSnapshot.caseResultsById[caseId]?.case_summary?.status || "PASS";
    setRecentlyCompletedCase({ caseId, status });
    const t = window.setTimeout(() => {
      setRecentlyCompletedCase((prev) =>
        prev?.caseId === caseId ? null : prev
      );
    }, 900);
    return () => window.clearTimeout(t);
  }, [
    isViewingLiveRun,
    liveSnapshot.lastCompletedCase,
    liveSnapshot.caseResultsById,
  ]);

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
      if (!targetJobId) {
        setCaseViewMode("active");
      }
      if (targetJobId !== selectedJobId) {
        onSelectJobId?.(targetJobId);
      }
      selectCase(targetCaseId, null);
      setLogsModalOpen(false);
      setCaseHistoryModalOpen(false);
    },
    [onSelectJobId, selectedJobId, selectCase]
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

  const failCount = summary?.fail_count ?? 0;
  const partialCount = summary?.partial_count ?? 0;
  const passCount = summary?.pass_count ?? 0;
  const totalCases = summary?.total_cases ?? 0;
  const archivedCasesCount =
    overview?.summary?.archived_cases ??
    summary?.archived_cases ??
    (caseViewMode === "archived" && !effectiveJobId ? casesTotal : 0);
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
    (caseViewMode === "archived" ? 1 : 0) +
    (statusFilters.length > 0 ? 1 : 0) +
    (turnFilter !== "ALL" ? 1 : 0) +
    (sortBy !== "ORDER" ? 1 : 0);

  const rawDisplayCaseDetail = useMemo(
    () =>
      selectedCaseId && caseDetail?.id === selectedCaseId ? caseDetail : null,
    [selectedCaseId, caseDetail]
  );

  const displayCaseDetail = useMemo(
    () => mergeLiveCaseDetail(rawDisplayCaseDetail, liveSnapshot, isViewingLiveRun),
    [rawDisplayCaseDetail, liveSnapshot, isViewingLiveRun]
  );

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

  const selectedCaseFallbackProgress = useMemo(
    () =>
      isViewingLiveRun
        ? deriveLiveProgressFromDetail(
            displayCaseDetail,
            selectedIterRun,
            liveSnapshot.status,
            summary?.total_cases || liveSnapshot.totalCases || cases.length,
            liveSnapshot.runsRequested || 1
          )
        : null,
    [
      isViewingLiveRun,
      displayCaseDetail,
      selectedIterRun,
      liveSnapshot.status,
      liveSnapshot.totalCases,
      liveSnapshot.runsRequested,
      summary?.total_cases,
      cases.length,
    ]
  );

  const displayCases = useMemo(() => {
    const merged = mergeLiveCases(cases, liveSnapshot, isViewingLiveRun);
    return applySelectedCaseFallbackProgress(
      merged,
      selectedCaseId,
      selectedCaseFallbackProgress,
      isViewingLiveRun
    );
  }, [cases, liveSnapshot, isViewingLiveRun, selectedCaseId, selectedCaseFallbackProgress]);

  const visibleCaseIds = useMemo(
    () => displayCases.map((c) => c.id),
    [displayCases]
  );

  const selectionState = useMemo(
    () => getVisibleSelectionState(visibleCaseIds, checkedCaseIds),
    [visibleCaseIds, checkedCaseIds]
  );

  const selectedOrderedIds = useMemo(
    () => orderSelectedCaseIds(checkedCaseIds, displayCases),
    [checkedCaseIds, displayCases]
  );

  const selectedHasEvaluated = useMemo(() => {
    if (selectedOrderedIds.length === 0) return false;
    const selectedSet = new Set(selectedOrderedIds);
    return displayCases.some(
      (c) =>
        selectedSet.has(c.id) &&
        ((c.status || "PENDING").toUpperCase() !== "PENDING" ||
          (c.runs_count || 0) > 0 ||
          typeof c.score === "number")
    );
  }, [selectedOrderedIds, displayCases]);

  useEffect(() => {
    const el = selectAllCheckboxRef.current;
    if (!el) return;
    el.indeterminate = selectionState.someVisibleSelected;
  }, [selectionState.someVisibleSelected]);

  const showActionToast = useCallback(
    (
      tone: "success" | "info" | "error",
      message: string,
      undoCaseIds?: string[]
    ) => {
      setActionToast({
        id: Date.now() + Math.floor(Math.random() * 1000),
        tone,
        message,
        undoCaseIds,
      });
    },
    []
  );

  const openArchiveConfirm = useCallback((caseIds: string[]) => {
    const unique = Array.from(
      new Set(caseIds.map((id) => id.trim()).filter(Boolean))
    );
    if (unique.length === 0) return;
    setArchiveError(null);
    setArchiveConfirmIds(unique);
  }, []);

  const handleRestoreCases = useCallback(
    async (
      caseIds: string[],
      opts?: { switchToWorking?: boolean }
    ) => {
      const unique = Array.from(
        new Set(caseIds.map((id) => id.trim()).filter(Boolean))
      );
      if (!projectId || !resolvedSuiteId || unique.length === 0) return;
      setMutatingArchive(true);
      setArchiveError(null);
      try {
        const res = await fetch(
          apiUrl(
            `/api/projects/${encodeURIComponent(
              projectId
            )}/eval/suites/${encodeURIComponent(resolvedSuiteId)}/cases/restore`
          ),
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ case_ids: unique, env: activeEnv }),
          }
        );
        const data = (await res.json()) as EvalCasesArchiveResponse & {
          detail?: string;
        };
        if (!res.ok) {
          throw new Error(data.detail || "Failed to restore test cases");
        }
        const restoredList =
          data.case_ids && data.case_ids.length > 0 ? data.case_ids : unique;
        const restoredLower = new Set(restoredList.map((id) => id.toLowerCase()));
        setCheckedCaseIds((prev) => {
          const next = new Set(prev);
          for (const id of prev) {
            if (restoredLower.has(id.toLowerCase())) next.delete(id);
          }
          return next;
        });
        if (opts?.switchToWorking) {
          pendingJumpCaseIdRef.current = restoredList[0] || null;
          setCaseViewMode("active");
        } else if (
          caseViewMode === "archived" &&
          selectedCaseId &&
          restoredLower.has(selectedCaseId.toLowerCase())
        ) {
          selectCase("", null);
        }
        setCaseDetailVersion((v) => v + 1);
        onRefresh();
        showActionToast(
          "success",
          `Restored ${restoredList.length} ${
            restoredList.length === 1 ? "test case" : "test cases"
          } to Working Cases.`
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        showActionToast("error", msg);
      } finally {
        setMutatingArchive(false);
      }
    },
    [
      projectId,
      resolvedSuiteId,
      activeEnv,
      caseViewMode,
      selectedCaseId,
      selectCase,
      onRefresh,
      showActionToast,
    ]
  );

  const handleArchiveCases = useCallback(
    async (caseIds: string[]) => {
      const unique = Array.from(
        new Set(caseIds.map((id) => id.trim()).filter(Boolean))
      );
      if (!projectId || !resolvedSuiteId || unique.length === 0) return;
      setMutatingArchive(true);
      setArchiveError(null);
      try {
        const res = await fetch(
          apiUrl(
            `/api/projects/${encodeURIComponent(
              projectId
            )}/eval/suites/${encodeURIComponent(resolvedSuiteId)}/cases/archive`
          ),
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ case_ids: unique, env: activeEnv }),
          }
        );
        const data = (await res.json()) as EvalCasesArchiveResponse & {
          detail?: string;
        };
        if (!res.ok) {
          throw new Error(data.detail || "Failed to archive test cases");
        }
        const archivedList =
          data.case_ids && data.case_ids.length > 0 ? data.case_ids : unique;
        const archivedLower = new Set(archivedList.map((id) => id.toLowerCase()));
        setArchiveConfirmIds(null);
        setCheckedCaseIds((prev) => {
          const next = new Set(prev);
          for (const id of prev) {
            if (archivedLower.has(id.toLowerCase())) next.delete(id);
          }
          return next;
        });
        if (
          caseViewMode === "active" &&
          selectedCaseId &&
          archivedLower.has(selectedCaseId.toLowerCase())
        ) {
          selectCase("", null);
        }
        setCaseDetailVersion((v) => v + 1);
        onRefresh();
        showActionToast(
          "success",
          `Archived ${archivedList.length} ${
            archivedList.length === 1 ? "test case" : "test cases"
          }. Past run history remains intact.`,
          archivedList
        );
      } catch (err) {
        setArchiveError(err instanceof Error ? err.message : String(err));
      } finally {
        setMutatingArchive(false);
      }
    },
    [
      projectId,
      resolvedSuiteId,
      activeEnv,
      caseViewMode,
      selectedCaseId,
      selectCase,
      onRefresh,
      showActionToast,
    ]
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

  const effectiveActiveCaseProgress =
    isViewingLiveRun
      ? activeCaseSummary?.liveProgress ?? selectedCaseFallbackProgress ?? null
      : null;

  const isCaseHeroActive = Boolean(selectedCaseId) && !activeDraft;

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
    selectCase(nextDraft.draftId, null);
    setSidebarCollapsed(false);
  }, [closeAllMenus, displayCaseDetail, visibleTurns, cases, selectCase]);

  // Case Detail MessageList adapter
  const caseTranscript = useMemo(
    () => turnsToChatMessages<EvalTurnResult>(visibleTurns),
    [visibleTurns]
  );

  const isDraftBusy = Boolean(activeDraft?.streaming || activeDraft?.judging);

  const renderInlinePromptEditor = useCallback(
    (originalText: string, onSave: () => void | Promise<void>) => {
      const trimmedDraft = editingPromptText.trim();
      const isEmpty = trimmedDraft.length === 0;
      const isDirty = trimmedDraft !== originalText.trim();
      return (
        <div
          onClick={(e) => e.stopPropagation()}
          className="space-y-1.5"
        >
          <textarea
            rows={3}
            autoFocus
            value={editingPromptText}
            disabled={isDraftBusy}
            onChange={(e) => {
              setEditingPromptText(e.target.value);
              if (promptError) setPromptError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape" && !isDraftBusy) {
                e.preventDefault();
                setEditingPromptKey(null);
                setPromptError(null);
              } else if (
                e.key === "Enter" &&
                (e.metaKey || e.ctrlKey) &&
                !isDraftBusy &&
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
            <div className="alert alert-danger items-start gap-2 px-2.5 py-1.5 text-[11px] leading-snug">
              <AlertTriangle
                className="mt-0.5 size-3.5 shrink-0"
                aria-hidden="true"
              />
              <span>{promptError}</span>
            </div>
          )}
          <div className="flex items-center justify-end gap-1.5 pt-0.5">
            <button
              type="button"
              disabled={isDraftBusy}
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
              disabled={isDraftBusy || isEmpty || !isDirty}
              onClick={() => void onSave()}
              className="btn btn-sm btn-primary h-6 min-h-0 px-2 text-[11px]"
            >
              {isDraftBusy ? (
                <Loader2
                  className="size-3.5 shrink-0 animate-spin"
                  aria-hidden="true"
                />
              ) : (
                <Check className="size-3.5 shrink-0" aria-hidden="true" />
              )}
              <span>{isDraftBusy ? "Replaying..." : "Save & Replay"}</span>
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
          if ((e.target as HTMLElement).closest("a, button")) return;
          onStartEdit();
        }}
        onKeyDown={(e) => {
          if ((e.target as HTMLElement).closest("a, button")) return;
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onStartEdit();
          }
        }}
        className={RECESSED_BUBBLE_INLINE_EDIT_TRIGGER_CLASS}
      >
        <div className="flex items-start justify-between gap-1.5">
          <div className="min-w-0 flex-1 whitespace-pre-wrap break-words">
            {text ? (
              <LinkifiedText
                text={text}
                linkClassName="underline decoration-bea-text-secondary/60 underline-offset-2 hover:text-bea-text-strong break-all"
              />
            ) : (
              <span className={RECESSED_BUBBLE_EMPTY_TEXT_CLASS}>
                Empty prompt
              </span>
            )}
          </div>
          <Pencil
            className="mt-0.5 size-3.5 shrink-0 text-bea-text-secondary opacity-0 transition-opacity group-hover/editable:opacity-100 group-focus-visible/editable:opacity-100"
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
      return (
        <ExpectationCommentCard
          turnNumber={turnNumber}
          expectation={baseExpected}
          expectationEdited={Boolean(turn.expectation_edited)}
          editable={false}
          review={turn.eval_review}
          reviewing={Boolean(turn.reviewing)}
        />
      );
    },
    [caseTranscript, displayCaseDetail]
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
            <span className="truncate">User</span>
          </>
        );
      }
      const trRev = turn.eval_review;
      const isTurnStreaming = "streaming" in turn && Boolean(turn.streaming);
      const rawSt = (trRev?.status || "PENDING").toUpperCase();
      const st = rawSt === "PENDING_REVIEW" ? "PENDING" : rawSt;
      const hasEvaluatedStatus =
        st === "PASS" || st === "PARTIAL" || st === "FAIL";
      const isTurnReviewing =
        !isTurnStreaming && Boolean(turn.reviewing) && !hasEvaluatedStatus;
      const botToneClass = isTurnStreaming || isTurnReviewing
        ? "text-solar-orange"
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
          <span className="font-bold text-bea-text-strong">Agent Result</span>
          {isTurnStreaming ? (
            <span className="inline-flex items-center gap-1.5 text-[11px] leading-none font-medium text-solar-orange">
              <Loader2
                className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
                aria-hidden="true"
              />
              <span>Streaming</span>
            </span>
          ) : isTurnReviewing ? (
            <span className="inline-flex items-center gap-1.5 text-[11px] leading-none font-medium text-solar-orange">
              <Loader2
                className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
                aria-hidden="true"
              />
              <span>AI Reviewing...</span>
            </span>
          ) : null}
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
          <span className="font-mono text-[11px] font-medium text-bea-text-secondary tabular-nums">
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
      if (!isTurnStreaming && Boolean(turn.reviewing) && st === "PENDING") {
        return (
          <span className="inline-flex items-center gap-1 text-xs leading-none font-medium text-solar-orange">
            <Loader2
              className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
              aria-hidden="true"
            />
            <span>AI Reviewing...</span>
          </span>
        );
      }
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
      if (!canReplayTurn) return null;

      return (
        <button
          type="button"
          disabled={Boolean(isStartingRun)}
          onClick={() => {
            requestStartRun(
              {
                suite_id: resolvedSuiteId,
                case_ids: [displayCaseDetail.id],
                turn: turnNumber,
                source_job_id: effectiveJobId || undefined,
              },
              `${displayCaseDetail.id} · from Turn ${turnNumber}`
            );
          }}
          title={`Rerun from Turn ${turnNumber}`}
          aria-label={`Rerun from Turn ${turnNumber}`}
          className={TRANSCRIPT_FLOATING_ACTION_BTN_CLASS}
        >
          <RotateCcw className="size-3.5 shrink-0" aria-hidden="true" />
        </button>
      );
    },
    [
      caseTranscript,
      displayCaseDetail,
      isViewingLiveRun,
      liveSnapshot.status,
      overview?.has_config,
      isStartingRun,
      effectiveJobId,
      requestStartRun,
      resolvedSuiteId,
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
              requestStartRun(
                {
                  suite_id: resolvedSuiteId,
                  case_ids: [displayCaseDetail.id],
                  ...(canReplayFromHere ? { turn: turnNumber } : {}),
                  source_job_id: effectiveJobId || undefined,
                },
                canReplayFromHere
                  ? `${displayCaseDetail.id} · from Turn ${turnNumber}`
                  : displayCaseDetail.id
              );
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
      requestStartRun,
      resolvedSuiteId,
      effectiveJobId,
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
    selectCase(nextDraft.draftId, null);
    setSidebarCollapsed(false);
  }, [closeAllMenus, resolvedSuiteId, cases, selectCase]);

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
        selectCase(remaining[0]?.draftId || cases[0]?.id || "", null);
      }
    },
    [
      projectId,
      resolvedSuiteId,
      activeEnv,
      promotingDraftId,
      selectedCaseId,
      cases,
      selectCase,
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
        setCaseViewMode("active");
        if (selectedJobId) {
          onSelectJobId?.("");
        }
        selectCase(saved.case.id, null);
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
      promoteOverwrite,
      activeEnv,
      selectedJobId,
      onSelectJobId,
      selectCase,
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
            <span className="truncate">User</span>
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
          <span className="font-bold text-bea-text-strong">Agent Result</span>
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
          <span className="font-mono text-[11px] font-medium text-bea-text-secondary tabular-nums">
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

  const isEditingDraftPrompt = useCallback(
    (_msg: ChatMessage, idx: number) => {
      if (!activeDraft || activeDraft.streaming || activeDraft.judging) {
        return false;
      }
      const meta = activeDraftTranscript.metaByMsgIndex[idx];
      if (!meta) return false;
      return (
        editingPromptKey === `draft:${activeDraft.draftId}:${meta.turnNumber}`
      );
    },
    [activeDraft, activeDraftTranscript, editingPromptKey]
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

  const renderActiveJobsDropdownSection = (onCloseMenu: () => void) => {
    if (suiteActiveJobs.length === 0) return null;
    return (
      <div className="mb-2 border-b border-bea-border pb-2">
        <div className="mb-1.5 flex items-center justify-between px-1 text-[11px] font-bold tracking-wide text-bea-text-secondary uppercase">
          <span>Active Runs ({suiteActiveJobs.length})</span>
          <span>Live SSE</span>
        </div>
        <div className="max-h-56 space-y-1.5 overflow-y-auto">
          {suiteActiveJobs.map((job) => {
            const isWatching = selectedJobId === job.job_id;
            const total = Math.max(0, job.total_iterations || 0);
            const done = Math.min(
              total > 0 ? total : Number.MAX_SAFE_INTEGER,
              job.completed_iterations || 0
            );
            const pct =
              total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;

            return (
              <div
                key={job.job_id}
                className={`rounded-lg border p-2 text-xs ${
                  isWatching
                    ? "border-solar-red/60 bg-bea-surface-subtle"
                    : "border-bea-border bg-bea-card"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-solar-orange" />
                    <span className="truncate text-[11px] font-bold text-bea-text-strong">
                      {formatRunDisplayName(job)}
                    </span>
                    {isWatching && (
                      <span className="tag tag-brand">
                        <span>Watching</span>
                      </span>
                    )}
                  </div>
                  <span className="shrink-0 font-mono text-[11px] font-semibold text-bea-text-secondary tabular-nums">
                    {total > 0 ? `${done}/${total} (${pct}%)` : "Starting..."}
                  </span>
                </div>

                {(job.runs_requested > 1 ||
                  Boolean(job.case_ids_filter) ||
                  Boolean(job.started_at)) && (
                  <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-bea-text-secondary">
                    {job.runs_requested > 1 && (
                      <span className="font-mono">{job.runs_requested}x</span>
                    )}
                    {job.case_ids_filter &&
                      (() => {
                        const filterLabel = formatCaseIdsFilterDisplay(
                          job.case_ids_filter
                        );
                        return filterLabel ? (
                          <span
                            title={filterLabel}
                            className="max-w-[140px] truncate font-mono"
                          >
                            [{filterLabel}]
                          </span>
                        ) : null;
                      })()}
                    {job.started_at && (
                      <span>{formatRelativeTime(job.started_at)}</span>
                    )}
                  </div>
                )}

                <div className="mt-2 flex items-center justify-end gap-1.5">
                  {!isWatching && (
                    <button
                      type="button"
                      onClick={() => {
                        onCloseMenu();
                        onSelectJobId?.(job.job_id);
                      }}
                      className="btn btn-sm btn-secondary"
                    >
                      <Eye className="size-3.5 shrink-0" aria-hidden="true" />
                      <span>Watch</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onCancelRun?.(job.job_id)}
                    className="btn btn-sm btn-secondary text-solar-red hover:border-solar-red/50"
                  >
                    <Square className="size-3.5 shrink-0" aria-hidden="true" />
                    <span>Cancel</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>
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
              Viewing snapshot{" "}
              <span className="font-bold">
                {formatRunDisplayName(selectedRunRecord)}
              </span>
            </span>
            {selectedRunRecord?.runs_requested &&
              selectedRunRecord.runs_requested > 1 && (
                <span className="font-mono text-bea-text-secondary">
                  · {selectedRunRecord.runs_requested}x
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
      <div
        className={`min-h-[88px] shrink-0 px-5 py-4 transition-colors ${
          activeDraft
            ? getCaseHeroBannerClass(activeDraft.review?.status)
            : isCaseHeroActive
            ? getCaseHeroBannerClass(caseStatus)
            : "border-b border-bea-border bg-bea-card"
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-4 lg:flex-nowrap">
          {activeDraft ? (
            <>
              {/* Morphed Draft Hero Left: Back icon + Draft Score + Draft ID/Metadata */}
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-3.5 sm:flex-nowrap">
                <button
                  type="button"
                  onClick={() => {
                    closeAllMenus();
                    selectCase("", null);
                  }}
                  title="Return to Test Set Overview"
                  aria-label="Back to Test Set Overview"
                  className="btn btn-sm btn-icon btn-ghost shrink-0 text-bea-text-secondary hover:text-bea-text-strong"
                >
                  <ArrowLeft className="size-4 shrink-0" aria-hidden="true" />
                </button>

                {/* Draft Score Hero */}
                <div className="shrink-0 sm:w-[136px]">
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
                  <div className="mt-1 flex items-baseline gap-1.5">
                    <span
                      className={`text-[26px] leading-none font-extrabold tabular-nums ${getCaseScoreToneClass(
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
                    <div className="mt-1.5 h-1.5 w-28 overflow-hidden rounded bg-bea-border">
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

                <div className="hidden h-10 w-px shrink-0 bg-bea-border sm:block" />

                {/* Draft ID, Unsaved Text, Source Case Badge & Env/Turn Metadata */}
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="inline-flex items-center font-mono text-[17px] leading-none font-bold text-bea-text-strong">
                      {activeDraft.draftId}
                    </span>
                    <span className="inline-flex items-center text-[11px] leading-none font-medium text-bea-text-secondary">
                      Unsaved
                    </span>
                    {activeDraft.sourceCaseId && (
                      <span className="tag tag-neutral font-normal">
                        <span>From {activeDraft.sourceCaseId}</span>
                      </span>
                    )}
                  </div>

                  <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-bea-text-secondary">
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

              {/* Morphed Draft Hero Right: Dynamic Split CTA (AI Review / Save) + Far-Right Overflow (⋮) */}
              <div className="flex shrink-0 flex-wrap items-center gap-2 lg:flex-nowrap">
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
                            className={`inline-flex min-h-[var(--control-height-sm)] items-center justify-center gap-1.5 bg-transparent px-3 text-xs font-semibold leading-none whitespace-nowrap text-white transition hover:bg-black/10 active:translate-y-px disabled:cursor-not-allowed ${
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
                            className={`inline-flex min-h-[var(--control-height-sm)] items-center justify-center gap-1.5 bg-transparent px-3 text-xs font-semibold leading-none whitespace-nowrap text-white transition hover:bg-black/10 active:translate-y-px disabled:cursor-not-allowed ${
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
                          className="inline-flex min-h-[var(--control-height-sm)] items-center justify-center border-l border-white/25 bg-transparent px-2 text-white transition hover:bg-black/10 active:translate-y-px disabled:cursor-not-allowed"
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

                {/* Far-right Draft Overflow Menu (⋮ Discard Draft) */}
                <div className="relative" ref={draftOverflowMenuRef}>
                  <button
                    type="button"
                    aria-haspopup="menu"
                    aria-expanded={draftOverflowMenuOpen}
                    onClick={() => {
                      const next = !draftOverflowMenuOpen;
                      closeAllMenus();
                      setDraftOverflowMenuOpen(next);
                    }}
                    title={`More actions for ${activeDraft.draftId}`}
                    aria-label={`More actions for ${activeDraft.draftId}`}
                    className={`btn btn-sm btn-icon ${
                      draftOverflowMenuOpen
                        ? "border-solar-red/60 bg-bea-surface-subtle text-solar-red"
                        : "btn-secondary"
                    }`}
                  >
                    <MoreVertical
                      className={`size-3.5 shrink-0 ${
                        draftOverflowMenuOpen ? "" : "text-bea-text-secondary"
                      }`}
                      aria-hidden="true"
                    />
                  </button>

                  {draftOverflowMenuOpen && (
                    <div className="dropdown-menu absolute right-0 z-30 mt-1.5 w-52 p-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setDraftOverflowMenuOpen(false);
                          handleDiscardDraftCase(activeDraft.draftId);
                        }}
                        className="dropdown-item text-xs text-solar-red"
                      >
                        <span className="inline-flex items-center gap-2">
                          <Trash2 className="size-3.5 shrink-0" aria-hidden="true" />
                          <span>Discard Draft...</span>
                        </span>
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </>
          ) : !isCaseHeroActive ? (
            <>
              {/* Left: Suite Mean/Overall Score + Combined Stats & Metadata Column */}
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-3.5 sm:flex-nowrap">
                {/* Overall Score Hero */}
                <div className="shrink-0 sm:w-[136px]">
                  <div className="flex items-center gap-1.5 text-[10px] font-semibold tracking-wide text-bea-text-secondary uppercase">
                    <span>
                      {isMultiRunSummary
                        ? `Mean Score (${runsRequested}x)`
                        : "Overall Score"}
                    </span>
                  </div>
                  <div className="mt-1 flex items-baseline gap-2">
                    <span
                      className={`text-[26px] leading-none font-extrabold tabular-nums ${getScoreToneClass(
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
                    <div className="mt-1.5 h-1.5 w-28 overflow-hidden rounded bg-bea-border">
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

                <div className="hidden h-10 w-px shrink-0 bg-bea-border sm:block" />

                {/* Combined Stats (PASS/PARTIAL/FAIL) & Test Set/Endpoint Metadata Column */}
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
                          ? `${evaluatedCases} tested out of ${totalCases} total test cases (${pendingCount} pending)`
                          : `${evaluatedCases} of ${totalCases} test cases tested`
                      }
                      className="font-mono text-xs text-bea-text-secondary tabular-nums"
                    >
                      · {evaluatedCases}/{totalCases} tested
                    </span>
                  </div>

                  {/* Test Set Name & Timing (SuiteSwitcher lives in Sidebar header) */}
                  <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-bea-text-secondary">
                    {activeSuite?.name && (
                      <span
                        title={activeSuite.name}
                        className="max-w-[240px] truncate font-semibold text-bea-text-primary"
                      >
                        {activeSuite.name}
                      </span>
                    )}
                    <span className="font-mono uppercase">
                      {activeSuite?.name ? `· ${activeEnv}` : activeEnv}
                    </span>
                    <span className="shrink-0">
                      ·{" "}
                      {isViewingLiveRun
                        ? "Running tests..."
                        : `Last run ${formatRelativeTime(
                            overview?.results_updated_at
                          )}`}
                    </span>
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

              {/* Right: Test Set Toolbar (Run/Rerun Tests + Ask + Overflow Menu ⋮) */}
              <div className="flex shrink-0 flex-wrap items-center gap-2 lg:flex-nowrap">
                {/* Consolidated Run / Rerun Test Dropdown (includes Active Runs) */}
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
                        : suiteActiveJobs.length > 0
                          ? `${suiteActiveJobs.length} active ${
                              suiteActiveJobs.length === 1 ? "run" : "runs"
                            } — inspect live SSE or start another run`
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
                    {!isStartingRun && suiteActiveJobs.length > 0 ? (
                      <span
                        aria-label={`${suiteActiveJobs.length} running`}
                        className="inline-flex items-center gap-1 rounded bg-white/20 px-1.5 py-0.5 font-mono text-[11px] leading-none font-bold tabular-nums"
                      >
                        <span
                          aria-hidden="true"
                          className="size-1.5 shrink-0 animate-pulse rounded-full bg-white"
                        />
                        <span>{suiteActiveJobs.length}</span>
                      </span>
                    ) : (
                      isEvalRunning &&
                      !isStartingRun && (
                        <span
                          aria-hidden="true"
                          className="size-1.5 shrink-0 animate-pulse rounded-full bg-white"
                        />
                      )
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
                      className="dropdown-menu absolute right-0 z-30 mt-1.5 w-80 max-w-[92vw] p-2"
                    >
                      {renderActiveJobsDropdownSection(() =>
                        setRunMenuOpen(false)
                      )}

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
                                  ? "border-solar-red/60 bg-bea-surface-subtle text-solar-red"
                                  : "btn-secondary"
                              }`}
                            >
                              <span>{n}x</span>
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

                      <button
                        type="button"
                        disabled={
                          Boolean(isStartingRun) ||
                          !overview?.has_config ||
                          totalCases === 0
                        }
                        onClick={() => {
                          setRunMenuOpen(false);
                          requestStartRun(
                            {
                              suite_id: resolvedSuiteId,
                              runs: suiteRunCount,
                            },
                            `${totalCases} ${totalCases === 1 ? "case" : "cases"}${
                              suiteRunCount > 1 ? ` · ${suiteRunCount}x` : ""
                            }`
                          );
                        }}
                        className="dropdown-item text-xs disabled:cursor-not-allowed disabled:opacity-45"
                      >
                        <span className="inline-flex items-center gap-2">
                          {evaluatedCases > 0 ? (
                            <RotateCcw
                              className="size-3.5 shrink-0 text-solar-red"
                              aria-hidden="true"
                            />
                          ) : (
                            <Play
                              className="size-3.5 shrink-0 text-solar-red"
                              aria-hidden="true"
                            />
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
                          requestStartRun(
                            {
                              suite_id: resolvedSuiteId,
                              case_ids: failingIds,
                              runs: suiteRunCount,
                            },
                            `${failingIds.length} failing ${
                              failingIds.length === 1 ? "case" : "cases"
                            }${suiteRunCount > 1 ? ` · ${suiteRunCount}x` : ""}`
                          );
                        }}
                        className="dropdown-item text-xs disabled:cursor-not-allowed disabled:opacity-45"
                      >
                        <span className="inline-flex items-center gap-2">
                          <RotateCcw
                            className="size-3.5 shrink-0 text-solar-orange"
                            aria-hidden="true"
                          />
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

                      {isViewingLiveRun &&
                        activeJobId &&
                        suiteActiveJobs.length === 0 && (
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
                                <Square className="size-3.5 shrink-0" aria-hidden="true" />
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

                {/* Consolidated Overflow Menu (History + Export + Import) */}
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
                    title="History, Export & Import"
                    aria-label="More test set actions"
                    className={`btn btn-sm btn-icon ${
                      exportMenuOpen
                        ? "border-solar-red/60 bg-bea-surface-subtle text-solar-red"
                        : "btn-secondary"
                    }`}
                  >
                    <MoreVertical
                      className={`size-3.5 shrink-0 ${
                        exportMenuOpen ? "" : "text-bea-text-secondary"
                      }`}
                      aria-hidden="true"
                    />
                  </button>

                  {exportMenuOpen && (
                    <div className="dropdown-menu absolute right-0 z-30 mt-1.5 w-64 p-1.5">
                      <button
                        type="button"
                        disabled={!projectId}
                        onClick={() => {
                          setExportMenuOpen(false);
                          openRunHistoryModal("logs");
                        }}
                        className="dropdown-item text-xs disabled:cursor-not-allowed disabled:opacity-45"
                      >
                        <span className="inline-flex items-center gap-2">
                          <History
                            className="size-3.5 shrink-0 text-bea-blue"
                            aria-hidden="true"
                          />
                          <span>Run History &amp; Compare...</span>
                        </span>
                      </button>
                      <div className="my-1 border-t border-bea-border" />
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
                          <FileSpreadsheet
                            className="size-3.5 shrink-0 text-bea-teal"
                            aria-hidden="true"
                          />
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
                          <Download
                            className="size-3.5 shrink-0 text-bea-text-secondary"
                            aria-hidden="true"
                          />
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
                          <FileSpreadsheet
                            className="size-3.5 shrink-0 text-bea-emerald"
                            aria-hidden="true"
                          />
                          <span>Import Excel (.xlsx)...</span>
                        </span>
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </>
          ) : (
            <>
              {/* Morphed Case Hero Left: Back icon + Case Score + Case ID & Read-Only Metadata */}
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-3.5 sm:flex-nowrap">
                <button
                  type="button"
                  onClick={() => {
                    closeAllMenus();
                    selectCase("", null);
                  }}
                  title="Return to Test Set Overview"
                  aria-label="Back to Test Set Overview"
                  className="btn btn-sm btn-icon btn-ghost shrink-0 text-bea-text-secondary hover:text-bea-text-strong"
                >
                  <ArrowLeft className="size-4 shrink-0" aria-hidden="true" />
                </button>

                {/* Case Score Hero */}
                <div className="shrink-0 sm:w-[136px]">
                  <div className="flex items-center gap-1.5 text-[10px] font-semibold tracking-wide text-bea-text-secondary uppercase">
                    {renderStatusSemanticIcon(caseStatus, "size-3.5")}
                    <span>
                      {caseRunsCount > 1
                        ? `Case Mean (${caseRunsCount}x)`
                        : "Case Score"}
                    </span>
                  </div>
                  <div className="mt-1 flex items-baseline gap-1.5">
                    <span
                      className={`text-[26px] leading-none font-extrabold tabular-nums ${getCaseScoreToneClass(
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
                    <div className="mt-1.5 h-1.5 w-28 overflow-hidden rounded bg-bea-border">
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

                <div className="hidden h-10 w-px shrink-0 bg-bea-border sm:block" />

                {/* Case ID, Read-Only Tags, Multi-run Info & Test Set/Env Metadata */}
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="font-mono text-[17px] leading-none font-bold text-bea-text-strong">
                      {selectedCaseId}
                    </span>
                    {caseRunsCount > 1 && (
                      <span className="font-mono text-xs font-semibold text-bea-text-secondary tabular-nums">
                        {caseRunPassCount}/{caseRunsCount} pass
                      </span>
                    )}
                    {caseIsFlaky && (
                      <span className="tag tag-neutral font-normal">
                        <span>Flaky</span>
                      </span>
                    )}
                    {(displayCaseDetail?.archived || activeCaseSummary?.archived) && (
                      <span className="tag tag-warning">
                        <span>Archived</span>
                      </span>
                    )}
                    {isViewingLiveRun && effectiveActiveCaseProgress && (
                      <span className="inline-flex items-center gap-1.5 font-mono text-[11px] leading-none font-semibold text-solar-orange">
                        <Loader2
                          aria-hidden="true"
                          className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
                        />
                        <span>
                          {formatCaseProgressBadge(effectiveActiveCaseProgress)}
                        </span>
                      </span>
                    )}
                    {selectedJobId && !(isViewingLiveRun && liveSnapshot.status === "running") && (
                      <span className="tag tag-neutral font-normal">
                        <span>Run snapshot</span>
                      </span>
                    )}
                  </div>

                  <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-bea-text-secondary">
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
                      (displayCaseDetail?.job_id || activeCaseSummary?.job_id) && (() => {
                        const sourceRunLabel = formatRunDisplayName({
                          name:
                            displayCaseDetail?.run_name ??
                            activeCaseSummary?.run_name,
                          run_number:
                            displayCaseDetail?.run_number ??
                            activeCaseSummary?.run_number,
                        });
                        return (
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
                            title={`Open snapshot ${sourceRunLabel}`}
                            className="cursor-pointer font-medium text-bea-blue hover:underline"
                          >
                            · from {sourceRunLabel}
                          </button>
                        );
                      })()}
                  </div>
                </div>
              </div>

              {/* Morphed Case Hero Right: Rerun/Restore + Ask + Overflow Menu (⋮ History, Edit, Export, Archive) */}
              <div className="flex shrink-0 flex-wrap items-center gap-2 lg:flex-nowrap">
                {/* Restore Case CTA (Archived view) OR Rerun Case Dropdown (Working view) */}
                {!effectiveJobId &&
                !isViewingLiveRun &&
                displayCaseDetail?.archived ? (
                  <button
                    type="button"
                    disabled={mutatingArchive}
                    onClick={() =>
                      void handleRestoreCases([displayCaseDetail.id], {
                        switchToWorking: true,
                      })
                    }
                    title={`Restore ${displayCaseDetail.id} to Working Cases`}
                    aria-label={`Restore ${displayCaseDetail.id}`}
                    className="btn btn-sm btn-primary"
                  >
                    {mutatingArchive ? (
                      <Loader2
                        className="size-3.5 shrink-0 animate-spin"
                        aria-hidden="true"
                      />
                    ) : (
                      <ArchiveRestore
                        className="size-3.5 shrink-0"
                        aria-hidden="true"
                      />
                    )}
                    <span>Restore</span>
                  </button>
                ) : (
                  overview?.has_config &&
                  !displayCaseDetail?.archived && (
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
                            : suiteActiveJobs.length > 0
                              ? `${suiteActiveJobs.length} active ${
                                  suiteActiveJobs.length === 1 ? "run" : "runs"
                                } — rerun ${selectedCaseId} or inspect live SSE`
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
                        {!isStartingRun && suiteActiveJobs.length > 0 ? (
                          <span
                            aria-label={`${suiteActiveJobs.length} running`}
                            className="inline-flex items-center gap-1 rounded bg-white/20 px-1.5 py-0.5 font-mono text-[11px] leading-none font-bold tabular-nums"
                          >
                            <span
                              aria-hidden="true"
                              className="size-1.5 shrink-0 animate-pulse rounded-full bg-white"
                            />
                            <span>{suiteActiveJobs.length}</span>
                          </span>
                        ) : (
                          isEvalRunning &&
                          !isStartingRun && (
                            <span
                              aria-hidden="true"
                              className="size-1.5 shrink-0 animate-pulse rounded-full bg-white"
                            />
                          )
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
                          className="dropdown-menu absolute right-0 z-30 mt-1.5 w-80 max-w-[92vw] p-2"
                        >
                          {renderActiveJobsDropdownSection(() =>
                            setDetailRunMenuOpen(false)
                          )}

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
                                      ? "border-solar-red/60 bg-bea-surface-subtle text-solar-red"
                                      : "btn-secondary"
                                  }`}
                                >
                                  <span>{n}x</span>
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
                            disabled={Boolean(isStartingRun)}
                            onClick={() => {
                              setDetailRunMenuOpen(false);
                              requestStartRun(
                                {
                                  suite_id: resolvedSuiteId,
                                  case_ids: [displayCaseDetail.id],
                                  runs: caseRunCount,
                                  source_job_id: effectiveJobId || undefined,
                                },
                                `${displayCaseDetail.id}${
                                  caseRunCount > 1 ? ` · ${caseRunCount}x` : ""
                                }`
                              );
                            }}
                            className="dropdown-item text-xs disabled:cursor-not-allowed disabled:opacity-45"
                          >
                            <span className="inline-flex items-center gap-2">
                              <RotateCcw
                                className="size-3.5 shrink-0 text-solar-red"
                                aria-hidden="true"
                              />
                              <span>
                                Rerun {displayCaseDetail.id}
                                {caseRunCount > 1 ? ` (${caseRunCount}x)` : ""}
                              </span>
                            </span>
                          </button>
                        </div>
                      )}
                    </div>
                  )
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

                {/* Consolidated Overflow Menu (Case Run History + Copy to Playground + Case Exports + Archive) */}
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
                    title={`More actions for ${selectedCaseId}`}
                    aria-label={`More actions for ${selectedCaseId}`}
                    className={`btn btn-sm btn-icon ${
                      detailExportMenuOpen
                        ? "border-solar-red/60 bg-bea-surface-subtle text-solar-red"
                        : "btn-secondary"
                    }`}
                  >
                    <MoreVertical
                      className={`size-3.5 shrink-0 ${
                        detailExportMenuOpen ? "" : "text-bea-text-secondary"
                      }`}
                      aria-hidden="true"
                    />
                  </button>

                  {detailExportMenuOpen && displayCaseDetail && (
                    <div className="dropdown-menu absolute right-0 z-30 mt-1.5 w-64 p-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setDetailExportMenuOpen(false);
                          setCaseHistoryModalOpen(true);
                        }}
                        className="dropdown-item text-xs"
                      >
                        <span className="inline-flex items-center gap-2">
                          <History
                            className="size-3.5 shrink-0 text-bea-blue"
                            aria-hidden="true"
                          />
                          <span>Case Run History...</span>
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setDetailExportMenuOpen(false);
                          handleOpenCaseInPlayground();
                        }}
                        className="dropdown-item text-xs"
                      >
                        <span className="inline-flex items-center gap-2">
                          <Pencil
                            className="size-3.5 shrink-0 text-bea-text-secondary"
                            aria-hidden="true"
                          />
                          <span>Copy to Playground to Edit...</span>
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
                      {!effectiveJobId &&
                        !isViewingLiveRun &&
                        !displayCaseDetail.archived && (
                          <>
                            <div className="my-1 border-t border-bea-border" />
                            <button
                              type="button"
                              disabled={mutatingArchive}
                              onClick={() => {
                                setDetailExportMenuOpen(false);
                                openArchiveConfirm([displayCaseDetail.id]);
                              }}
                              className="dropdown-item text-xs text-solar-red disabled:cursor-not-allowed disabled:opacity-45"
                            >
                              <span className="inline-flex items-center gap-2">
                                <Archive
                                  className="size-3.5 shrink-0"
                                  aria-hidden="true"
                                />
                                <span>Archive Case...</span>
                              </span>
                            </button>
                          </>
                        )}
                    </div>
                  )}
                </div>
              </div>
            </>
          )}
        </div>

        {/* Morphed Draft Hero Row 2: Errors */}
        {activeDraft &&
          (activeDraft.error || (promptError && !editingPromptKey)) && (
            <div className="mt-2.5 space-y-1.5 border-t border-bea-border/70 pt-2.5">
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
            </div>
          )}
      </div>

      {/* MAIN BODY: Unified Sidebar (Unsaved Drafts + Saved Cases) & Test Set Overview / Live Draft / Case Detail Pane */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {/* Persistent Sliding Edge Tab (same direction open/collapsed, arrow-only icon + vertical text) */}
        <div
          className={`pointer-events-none absolute top-3 z-30 transition-[left] duration-200 ease-out motion-reduce:transition-none ${
            sidebarCollapsed ? "left-0" : "left-[330px]"
          }`}
        >
          <button
            type="button"
            onClick={() => setSidebarCollapsed((prev) => !prev)}
            title={
              sidebarCollapsed
                ? "Expand Test Cases sidebar"
                : "Collapse Test Cases sidebar"
            }
            aria-label={
              sidebarCollapsed
                ? "Expand Test Cases sidebar"
                : "Collapse Test Cases sidebar"
            }
            aria-expanded={!sidebarCollapsed}
            className="widget-shadow pointer-events-auto flex cursor-pointer flex-col items-center gap-1.5 rounded-r-xl rounded-l-none border border-l-0 border-[var(--bea-border-strong)] bg-bea-card py-3 pr-2 pl-1.5 text-xs font-bold text-bea-text-strong transition-[padding,border-color,background-color] hover:border-solar-red hover:bg-bea-surface-subtle hover:pr-2.5"
          >
            {sidebarCollapsed ? (
              <ChevronRight
                className="size-3.5 shrink-0 text-solar-red"
                aria-hidden="true"
              />
            ) : (
              <ChevronLeft
                className="size-3.5 shrink-0 text-bea-text-secondary"
                aria-hidden="true"
              />
            )}
            <span className="block max-h-44 overflow-hidden leading-snug whitespace-nowrap text-ellipsis [writing-mode:vertical-rl]">
              Test Cases
            </span>
          </button>
        </div>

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
            <div className="border-b border-bea-border bg-bea-card px-3 py-2.5">
              <SuiteSwitcher
                className="w-full"
                suites={overview?.suites || []}
                activeSuite={activeSuite ?? null}
                activeSuiteId={resolvedSuiteId}
                disabled={isEvalRunning}
                onSelectSuite={onSelectSuite}
                onOpenCreateSuite={onOpenCreateSuite}
                onOpenImportXlsx={onOpenImportXlsx}
                onOpenEditSuite={onOpenEditSuite}
              />
            </div>

            {!effectiveJobId &&
              (archivedCasesCount > 0 || caseViewMode === "archived") && (
                <div
                  className="tabs-list gap-1 border-b border-bea-border bg-bea-card px-3"
                  role="tablist"
                  aria-label="Test case visibility"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={caseViewMode === "active"}
                    onClick={() => setCaseViewMode("active")}
                    className="tab-item px-2.5 py-2 text-xs"
                  >
                    <ListChecks className="size-3.5 shrink-0" aria-hidden="true" />
                    <span>Working</span>
                    <span className="font-mono text-[11px] tabular-nums opacity-80">
                      ({totalCases})
                    </span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={caseViewMode === "archived"}
                    onClick={() => setCaseViewMode("archived")}
                    className="tab-item px-2.5 py-2 text-xs"
                  >
                    <Archive className="size-3.5 shrink-0" aria-hidden="true" />
                    <span>Archived</span>
                    <span className="font-mono text-[11px] tabular-nums opacity-80">
                      ({archivedCasesCount})
                    </span>
                  </button>
                </div>
              )}

            <div className="flex min-h-0 flex-1 flex-col">
              {/* Sidebar Case Count + Search + Single Icon Filter Button */}
              <div className="space-y-2 border-b border-bea-border p-3">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-bold tracking-wide text-bea-text-secondary uppercase">
                    {caseViewMode === "archived"
                      ? "Archived Cases"
                      : "Test Cases"}
                  </span>
                  <span className="font-mono font-semibold text-bea-text-secondary tabular-nums">
                    {casesTotal + (caseViewMode === "active" ? draftCases.length : 0)}{" "}
                    total
                  </span>
                </div>
                <div className="flex items-center gap-2">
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
                        ? `Filters active (${caseViewMode === "archived" ? "Archived · " : ""}${
                            statusFilters.length > 0
                              ? statusFilters.join(", ")
                              : "ALL"
                          } · ${turnFilter} · ${sortBy})`
                        : "Filter & sort cases"
                    }
                    aria-label="Filter and sort cases"
                    className={`btn btn-sm btn-icon ${
                      activeFilterCount > 0
                        ? "border-solar-red/60 bg-bea-surface-subtle text-solar-red"
                        : "btn-secondary"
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
                      {!effectiveJobId &&
                        (archivedCasesCount > 0 || caseViewMode === "archived") && (
                          <div className="border-b border-bea-border pb-2">
                            <div className="mb-1.5 text-[11px] font-bold tracking-wide text-bea-text-secondary uppercase">
                              View
                            </div>
                            <div className="space-y-0.5">
                              <button
                                type="button"
                                role="option"
                                aria-selected={caseViewMode === "active"}
                                onClick={() => setCaseViewMode("active")}
                                className="dropdown-item text-xs"
                              >
                                <span>Working ({totalCases})</span>
                                {caseViewMode === "active" && (
                                  <Check className="size-3.5 shrink-0" aria-hidden="true" />
                                )}
                              </button>
                              <button
                                type="button"
                                role="option"
                                aria-selected={caseViewMode === "archived"}
                                onClick={() => setCaseViewMode("archived")}
                                className="dropdown-item text-xs"
                              >
                                <span>Archived ({archivedCasesCount})</span>
                                {caseViewMode === "archived" && (
                                  <Check className="size-3.5 shrink-0" aria-hidden="true" />
                                )}
                              </button>
                            </div>
                          </div>
                        )}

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
                            <span>
                              All ({caseViewMode === "archived" ? archivedCasesCount : totalCases})
                            </span>
                            {statusFilters.length === 0 && (
                              <Check className="size-3.5 shrink-0" aria-hidden="true" />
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
                                    aria-hidden="true"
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
                                    <Check className="size-2.5 shrink-0 stroke-[3]" aria-hidden="true" />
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
                                <Check className="size-3.5 shrink-0" aria-hidden="true" />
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
                                <Check className="size-3.5 shrink-0" aria-hidden="true" />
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
                              setCaseViewMode("active");
                              setStatusFilters([]);
                              setTurnFilter("ALL");
                              setSortBy("ORDER");
                              setSidebarFilterOpen(false);
                            }}
                            className="btn btn-sm btn-ghost w-full text-xs"
                          >
                            <span>Reset All</span>
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                  {resolvedSuiteId && caseViewMode === "active" && (
                    <button
                      type="button"
                      onClick={handleCreateDraftCase}
                      title="New Test Case Draft (chat live with target agent)"
                      aria-label="New Test Case Draft"
                      className="btn btn-sm btn-primary shrink-0"
                    >
                      <Plus className="size-3.5 shrink-0" aria-hidden="true" />
                      <span>New</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Compact 1-Row Contextual Batch Selection Dock (visible once >=1 case is checked) */}
              {!effectiveJobId &&
                !isViewingLiveRun &&
                displayCases.length > 0 &&
                checkedCaseIds.size > 0 && (
                  <div className="flex items-center gap-1.5 border-b border-bea-border bg-bea-card/75 px-3 py-2">
                    {/* Selection Chip [☑ N selected ×] */}
                    <div className="inline-flex h-[var(--control-height-sm)] shrink-0 items-center overflow-hidden rounded-[var(--radius-control)] border border-bea-border bg-bea-surface-subtle text-xs text-bea-text-primary">
                      <label
                        title={
                          selectionState.allVisibleSelected
                            ? "Deselect all visible test cases"
                            : `Select all ${visibleCaseIds.length} visible test cases`
                        }
                        className="inline-flex h-full cursor-pointer items-center gap-1.5 px-2 select-none hover:bg-bea-card"
                      >
                        <input
                          ref={selectAllCheckboxRef}
                          type="checkbox"
                          checked={selectionState.allVisibleSelected}
                          onChange={() =>
                            setCheckedCaseIds((prev) =>
                              toggleSelectAllVisible(visibleCaseIds, prev)
                            )
                          }
                          aria-label="Select all visible test cases"
                          className="checkbox"
                        />
                        <span className="font-mono text-[11px] font-semibold tabular-nums">
                          {checkedCaseIds.size}
                        </span>
                        <span className="text-[11px] text-bea-text-secondary">
                          selected
                        </span>
                      </label>
                      <button
                        type="button"
                        onClick={() => setCheckedCaseIds(new Set())}
                        title="Clear selection"
                        aria-label="Clear selection"
                        className="inline-flex h-full w-6 items-center justify-center border-l border-bea-border text-bea-text-secondary transition hover:bg-bea-card hover:text-bea-text-strong"
                      >
                        <X className="size-3 shrink-0" aria-hidden="true" />
                      </button>
                    </div>

                    {/* Primary Batch CTA */}
                    {caseViewMode === "active" ? (
                      <div
                        className="relative min-w-0 flex-1"
                        ref={batchRunMenuRef}
                      >
                        <button
                          type="button"
                          disabled={
                            Boolean(isStartingRun) ||
                            !overview?.has_config ||
                            selectedOrderedIds.length === 0
                          }
                          aria-haspopup="menu"
                          aria-expanded={batchRunMenuOpen}
                          onClick={() => {
                            const next = !batchRunMenuOpen;
                            closeAllMenus();
                            setBatchRunMenuOpen(next);
                          }}
                          title={
                            isStartingRun
                              ? "Starting test run..."
                              : selectedHasEvaluated
                                ? "Rerun selected cases (1x, 5x, 10x, or custom N)"
                                : "Run selected cases (1x, 5x, 10x, or custom N)"
                          }
                          aria-label={
                            selectedHasEvaluated
                              ? `Rerun ${selectedOrderedIds.length} selected cases`
                              : `Run ${selectedOrderedIds.length} selected cases`
                          }
                          className="btn btn-sm btn-primary w-full px-2"
                        >
                          {isStartingRun ? (
                            <Loader2
                              className="size-3.5 shrink-0 animate-spin"
                              aria-hidden="true"
                            />
                          ) : selectedHasEvaluated ? (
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
                          <span className="truncate">
                            {selectedHasEvaluated ? "Rerun" : "Run"} (
                            {selectedOrderedIds.length})
                          </span>
                          <ChevronDown
                            className={`size-3.5 shrink-0 transition-transform ${
                              batchRunMenuOpen ? "rotate-180" : ""
                            }`}
                            aria-hidden="true"
                          />
                        </button>

                        {batchRunMenuOpen && (
                          <div
                            onClick={(e) => e.stopPropagation()}
                            className="dropdown-menu absolute right-0 z-30 mt-1.5 w-[268px] p-2"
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
                                        ? "border-solar-red/60 bg-bea-surface-subtle text-solar-red"
                                        : "btn-secondary"
                                    }`}
                                  >
                                    <span>{n}x</span>
                                  </button>
                                ))}
                                <input
                                  type="number"
                                  min={1}
                                  max={1000}
                                  value={suiteRunCount}
                                  aria-label="Custom batch run count"
                                  onChange={(e) => {
                                    const v = parseInt(e.target.value, 10);
                                    setSuiteRunCount(
                                      Number.isNaN(v) ? 1 : clampRunCount(v)
                                    );
                                  }}
                                  className="input input-sm w-14 px-1.5 py-0.5 text-center font-mono text-[11px]"
                                />
                              </div>
                            </div>

                            <button
                              type="button"
                              disabled={
                                Boolean(isStartingRun) ||
                                !overview?.has_config ||
                                selectedOrderedIds.length === 0
                              }
                              onClick={() => {
                                setBatchRunMenuOpen(false);
                                requestStartRun(
                                  {
                                    suite_id: resolvedSuiteId,
                                    case_ids: dedupeCaseIds(selectedOrderedIds),
                                    runs: suiteRunCount,
                                  },
                                  `${selectedOrderedIds.length} selected ${
                                    selectedOrderedIds.length === 1
                                      ? "case"
                                      : "cases"
                                  }${
                                    suiteRunCount > 1
                                      ? ` · ${suiteRunCount}x`
                                      : ""
                                  }`
                                );
                              }}
                              className="dropdown-item text-xs disabled:cursor-not-allowed disabled:opacity-45"
                            >
                              <span className="inline-flex items-center gap-2">
                                {selectedHasEvaluated ? (
                                  <RotateCcw
                                    className="size-3.5 shrink-0 text-solar-red"
                                    aria-hidden="true"
                                  />
                                ) : (
                                  <Play
                                    className="size-3.5 shrink-0 text-solar-red"
                                    aria-hidden="true"
                                  />
                                )}
                                <span>
                                  {selectedHasEvaluated
                                    ? "Rerun Selected Cases"
                                    : "Run Selected Cases"}
                                  {suiteRunCount > 1
                                    ? ` (${suiteRunCount}x)`
                                    : ""}
                                </span>
                              </span>
                              <span className="font-mono text-[11px] text-bea-text-secondary tabular-nums">
                                {selectedOrderedIds.length * suiteRunCount}
                              </span>
                            </button>
                          </div>
                        )}
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={
                          mutatingArchive || selectedOrderedIds.length === 0
                        }
                        onClick={() =>
                          void handleRestoreCases(selectedOrderedIds)
                        }
                        className="btn btn-sm btn-primary min-w-0 flex-1 px-2"
                      >
                        {mutatingArchive ? (
                          <Loader2
                            className="size-3.5 shrink-0 animate-spin"
                            aria-hidden="true"
                          />
                        ) : (
                          <ArchiveRestore
                            className="size-3.5 shrink-0"
                            aria-hidden="true"
                          />
                        )}
                        <span className="truncate">
                          Restore ({selectedOrderedIds.length})
                        </span>
                      </button>
                    )}

                    {/* Far-Right Batch Overflow Menu (⋮ Select all visible + Archive Selected) */}
                    <div className="relative shrink-0" ref={batchOverflowMenuRef}>
                      <button
                        type="button"
                        aria-haspopup="menu"
                        aria-expanded={batchOverflowMenuOpen}
                        onClick={() => {
                          const next = !batchOverflowMenuOpen;
                          closeAllMenus();
                          setBatchOverflowMenuOpen(next);
                        }}
                        title="More selection actions"
                        aria-label="More selection actions"
                        className={`btn btn-sm btn-icon ${
                          batchOverflowMenuOpen
                            ? "border-solar-red/60 bg-bea-surface-subtle text-solar-red"
                            : "btn-secondary"
                        }`}
                      >
                        <MoreVertical
                          className={`size-3.5 shrink-0 ${
                            batchOverflowMenuOpen ? "" : "text-bea-text-secondary"
                          }`}
                          aria-hidden="true"
                        />
                      </button>

                      {batchOverflowMenuOpen && (
                        <div className="dropdown-menu absolute right-0 z-30 mt-1.5 w-56 p-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setBatchOverflowMenuOpen(false);
                              setCheckedCaseIds((prev) =>
                                toggleSelectAllVisible(visibleCaseIds, prev)
                              );
                            }}
                            className="dropdown-item text-xs"
                          >
                            <span className="inline-flex items-center gap-2">
                              <Check
                                className="size-3.5 shrink-0 text-bea-text-secondary"
                                aria-hidden="true"
                              />
                              <span>
                                {selectionState.allVisibleSelected
                                  ? `Deselect all visible (${visibleCaseIds.length})`
                                  : `Select all visible (${visibleCaseIds.length})`}
                              </span>
                            </span>
                          </button>
                          {caseViewMode === "active" && (
                            <>
                              <div className="my-1 border-t border-bea-border" />
                              <button
                                type="button"
                                disabled={
                                  mutatingArchive ||
                                  selectedOrderedIds.length === 0
                                }
                                onClick={() => {
                                  setBatchOverflowMenuOpen(false);
                                  openArchiveConfirm(selectedOrderedIds);
                                }}
                                className="dropdown-item text-xs text-solar-red disabled:cursor-not-allowed disabled:opacity-45"
                              >
                                <span className="inline-flex items-center gap-2">
                                  <Archive
                                    className="size-3.5 shrink-0"
                                    aria-hidden="true"
                                  />
                                  <span>
                                    Archive Selected ({selectedOrderedIds.length})...
                                  </span>
                                </span>
                              </button>
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                )}

              {/* Scrollable Case List (Unsaved Drafts at top in Working view, then Saved SQLite Cases) */}
              <div className="flex-1 space-y-2 overflow-y-auto p-3">
                {casesLoading &&
                displayCases.length === 0 &&
                (caseViewMode !== "active" || filteredDraftCases.length === 0) ? (
                  <div aria-busy="true" className="space-y-2">
                    <span className="sr-only" role="status">
                      Loading eval cases...
                    </span>
                    <div aria-hidden="true" className="space-y-2">
                      {Array.from({ length: 5 }).map((_, idx) => (
                        <div
                          key={idx}
                          className="space-y-2 rounded-xl border border-bea-border bg-bea-card p-3"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <div className="skeleton skeleton-circle size-2" />
                              <div className="skeleton skeleton-text w-16" />
                            </div>
                            <div className="skeleton skeleton-text w-8" />
                          </div>
                          <div className="skeleton skeleton-text w-full" />
                          <div className="skeleton skeleton-text w-3/4" />
                          <div className="flex items-center justify-between gap-2">
                            <div className="skeleton skeleton-text w-12" />
                            <div className="skeleton skeleton-text w-20" />
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : (caseViewMode !== "active" ||
                    filteredDraftCases.length === 0) &&
                  displayCases.length === 0 ? (
                  <div className="card space-y-2 border-dashed p-4 text-center text-xs text-bea-text-secondary">
                    {caseViewMode === "active" &&
                    archivedCasesCount > 0 &&
                    !debouncedSearch &&
                    statusFilters.length === 0 &&
                    turnFilter === "ALL" ? (
                      <>
                        <p>All test cases are currently archived.</p>
                        <button
                          type="button"
                          onClick={() => setCaseViewMode("archived")}
                          className="btn btn-sm btn-secondary"
                        >
                          <Archive
                            className="size-3.5 shrink-0"
                            aria-hidden="true"
                          />
                          <span>View Archived ({archivedCasesCount})</span>
                        </button>
                      </>
                    ) : caseViewMode === "archived" &&
                      !debouncedSearch &&
                      statusFilters.length === 0 &&
                      turnFilter === "ALL" ? (
                      <>
                        <p>No archived test cases.</p>
                        <button
                          type="button"
                          onClick={() => setCaseViewMode("active")}
                          className="btn btn-sm btn-secondary"
                        >
                          <ArrowLeft
                            className="size-3.5 shrink-0"
                            aria-hidden="true"
                          />
                          <span>Back to Working</span>
                        </button>
                      </>
                    ) : (
                      <p>No matching eval cases.</p>
                    )}
                  </div>
                ) : (
                  <>
                    {caseViewMode === "active" &&
                      filteredDraftCases.map((d) => {
                        const isSelected = d.draftId === selectedCaseId;
                        const firstQ = d.turns[0]?.question;
                        return (
                          <button
                            key={d.draftId}
                            type="button"
                            onClick={() => selectCase(d.draftId, null)}
                            className={`flex w-full cursor-pointer flex-col gap-1.5 rounded-xl border p-3 text-left transition ${getSidebarCardToneClass(
                              d.review?.status,
                              isSelected,
                              d.streaming || d.judging,
                              true
                            )}`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex min-w-0 items-center gap-1.5">
                                <div className="flex size-4 shrink-0 items-center justify-center">
                                  <span
                                    aria-hidden="true"
                                    title={
                                      d.streaming
                                        ? "Streaming response"
                                        : d.judging
                                          ? "Running AI Review"
                                          : `Status: ${d.review?.status || "PENDING"}`
                                    }
                                    className={`size-2 shrink-0 rounded-full ${
                                      d.streaming || d.judging
                                        ? "animate-pulse bg-solar-orange"
                                        : getStatusDotClass(d.review?.status)
                                    }`}
                                  />
                                </div>
                                <span className="truncate font-mono text-xs leading-none font-bold text-bea-text-strong">
                                  {d.draftId}
                                </span>
                                <span className="inline-flex shrink-0 items-center text-[11px] leading-none font-medium text-bea-text-secondary">
                                  Unsaved
                                </span>
                                {d.sourceCaseId && (
                                  <span className="tag tag-neutral font-normal">
                                    <span>From {d.sourceCaseId}</span>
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
                      const isChecked = checkedCaseIds.has(c.id);
                      const isArchivedCase = Boolean(c.archived);
                      const liveProg = c.liveProgress;
                      const liveBadge = liveProg
                        ? formatCaseProgressBadge(liveProg)
                        : "";
                      const isQueuedLive =
                        isViewingLiveRun &&
                        !liveProg &&
                        (c.status || "PENDING").toUpperCase() === "PENDING" &&
                        liveSnapshot.status === "running";
                      const activity = liveProg
                        ? getLiveCaseActivityInfo(
                            liveSnapshot,
                            c.id,
                            liveProg,
                            isSelected ? visibleTurns : undefined
                          )
                        : null;
                      const isRecentlyCompleted =
                        isViewingLiveRun &&
                        recentlyCompletedCase?.caseId.toLowerCase() ===
                          c.id.toLowerCase();
                      const completionFlashClass = isRecentlyCompleted
                        ? recentlyCompletedCase!.status.toUpperCase() === "PASS"
                          ? "ag-animate-step-done"
                          : recentlyCompletedCase!.status.toUpperCase() ===
                            "FAIL"
                          ? "ag-animate-step-error"
                          : "ag-animate-pill-fade"
                        : "";
                      const multiRunTotal =
                        isViewingLiveRun && liveSnapshot.runsRequested > 1
                          ? liveSnapshot.runsRequested
                          : c.runs_count || 0;
                      const showCheckboxAndActions =
                        !effectiveJobId && !isViewingLiveRun;
                      return (
                        <div
                          key={c.id}
                          role="button"
                          tabIndex={0}
                          aria-pressed={isSelected}
                          title={
                            isSelected
                              ? `Click to deselect ${c.id} and return to Suite Overview`
                              : `Inspect ${c.id}`
                          }
                          onClick={() =>
                            selectCase(selectedCaseId === c.id ? "" : c.id, null)
                          }
                          onKeyDown={(e) => {
                            if (e.target !== e.currentTarget) return;
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              selectCase(
                                selectedCaseId === c.id ? "" : c.id,
                                null
                              );
                            }
                          }}
                          className={`group/case-card flex w-full cursor-pointer flex-col gap-1.5 rounded-xl border p-3 text-left transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solar-red ${getSidebarCardToneClass(
                            c.status,
                            isSelected,
                            Boolean(liveProg),
                            false
                          )} ${completionFlashClass} ${
                            isArchivedCase && !isSelected
                              ? "border-dashed opacity-90"
                              : ""
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex min-w-0 items-center gap-1.5">
                              <div className="relative flex size-4 shrink-0 items-center justify-center">
                                {liveProg ? (
                                  <Loader2
                                    aria-hidden="true"
                                    className="size-3.5 shrink-0 animate-spin text-solar-orange motion-reduce:animate-none"
                                  />
                                ) : isQueuedLive ? (
                                  <Clock
                                    aria-hidden="true"
                                    className="size-3.5 shrink-0 text-bea-text-secondary"
                                  />
                                ) : (
                                  <span
                                    aria-hidden="true"
                                    title={`Status: ${c.status || "PENDING"}`}
                                    className={`size-2 shrink-0 rounded-full transition-opacity ${getStatusDotClass(
                                      c.status
                                    )} ${
                                      showCheckboxAndActions
                                        ? isChecked
                                          ? "opacity-0"
                                          : "opacity-100 group-hover/case-card:opacity-0 group-focus-visible/case-card:opacity-0 group-focus-within/case-card:opacity-0 [@media(hover:none)]:opacity-0"
                                        : "opacity-100"
                                    }`}
                                  />
                                )}
                                {showCheckboxAndActions && (
                                  <label
                                    onClick={(e) => e.stopPropagation()}
                                    className="absolute inset-0 flex cursor-pointer items-center justify-center"
                                  >
                                    <input
                                      type="checkbox"
                                      checked={isChecked}
                                      onChange={() =>
                                        setCheckedCaseIds((prev) =>
                                          toggleCaseSelection(prev, c.id)
                                        )
                                      }
                                      aria-label={`Select ${c.id}`}
                                      className={`checkbox transition-opacity ${
                                        isChecked
                                          ? "opacity-100"
                                          : "opacity-0 group-hover/case-card:opacity-100 group-focus-visible/case-card:opacity-100 group-focus-within/case-card:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
                                      }`}
                                    />
                                  </label>
                                )}
                              </div>
                              <span className="truncate font-mono text-xs font-bold text-bea-text-strong">
                                {c.id}
                              </span>
                              {isArchivedCase && (
                                <span className="tag tag-warning shrink-0">
                                  <span>Archived</span>
                                </span>
                              )}
                              {liveBadge ? (
                                <span className="shrink-0 font-mono text-[11px] leading-none font-semibold text-solar-orange">
                                  {liveBadge}
                                </span>
                              ) : isQueuedLive ? (
                                <span className="shrink-0 text-[11px] leading-none font-medium text-bea-text-secondary">
                                  Queued
                                </span>
                              ) : multiRunTotal > 1 && (c.runs_count || 0) > 0 ? (
                                <span className="shrink-0 font-mono text-[10px] text-bea-text-secondary tabular-nums">
                                  {c.runs_count}/{multiRunTotal}
                                </span>
                              ) : null}
                            </div>
                            {liveProg && typeof c.score !== "number" ? (
                              <LiveElapsedTimer
                                startedAt={activity?.startedAt}
                                active
                                className="shrink-0 font-mono text-[11px] font-semibold text-bea-text-secondary tabular-nums"
                              />
                            ) : (
                              <span
                                className={`shrink-0 font-mono text-sm font-extrabold tabular-nums ${getCaseScoreToneClass(
                                  c.score,
                                  c.status
                                )}`}
                              >
                                {typeof c.score === "number" ? c.score : "—"}
                              </span>
                            )}
                          </div>

                          <div className="line-clamp-2 text-xs leading-snug font-medium text-bea-text-strong">
                            {c.first_question || "(No question)"}
                          </div>

                          {liveProg && activity && (
                            <div className="h-0.5 w-full overflow-hidden rounded bg-bea-border/70">
                              <div
                                className="h-full rounded bg-solar-orange transition-[width] duration-300 ease-out motion-reduce:transition-none"
                                style={{ width: `${activity.pct}%` }}
                              />
                            </div>
                          )}

                          <div className="flex items-center justify-between gap-2 text-[11px] text-bea-text-secondary">
                            <span className="shrink-0">
                              {c.turn_count}{" "}
                              {c.turn_count === 1 ? "turn" : "turns"}
                            </span>
                            {liveProg && activity?.subtitle ? (
                              <span className="truncate font-medium text-bea-text-primary">
                                {activity.subtitle}
                              </span>
                            ) : c.notes ? (
                              <span className="truncate">{c.notes}</span>
                            ) : isQueuedLive ? (
                              <span className="truncate">
                                Waiting in queue...
                              </span>
                            ) : null}
                          </div>
                          {((!effectiveJobId &&
                            (c.job_id ||
                              c.run_name ||
                              c.run_number ||
                              c.updated_at)) ||
                            showCheckboxAndActions) && (
                            <div className="flex min-h-6 items-center justify-between gap-2 text-[10px] text-bea-text-secondary">
                              {!effectiveJobId &&
                              (c.job_id ||
                                c.run_name ||
                                c.run_number ||
                                c.updated_at) ? (
                                <div className="flex min-w-0 items-center gap-1.5">
                                  <span className="truncate">
                                    {c.job_id || c.run_name || c.run_number
                                      ? formatRunDisplayName({
                                          name: c.run_name,
                                          run_number: c.run_number,
                                        })
                                      : "—"}
                                  </span>
                                  {c.updated_at && (
                                    <span
                                      className="shrink-0 font-mono"
                                      title={formatRunDateTime(c.updated_at)}
                                    >
                                      · {formatRelativeTime(c.updated_at)}
                                    </span>
                                  )}
                                </div>
                              ) : (
                                <span />
                              )}

                              {showCheckboxAndActions && (
                                <div
                                  onClick={(e) => e.stopPropagation()}
                                  className="inline-flex h-6 shrink-0 items-center divide-x divide-bea-border overflow-hidden rounded-md border border-bea-border bg-bea-surface-subtle/80 opacity-0 transition-opacity group-hover/case-card:opacity-100 group-focus-within/case-card:opacity-100 [@media(hover:none)]:opacity-100"
                                >
                                  {!isArchivedCase ? (
                                    <>
                                      <button
                                        type="button"
                                        disabled={
                                          Boolean(isStartingRun) ||
                                          !overview?.has_config
                                        }
                                        onClick={() =>
                                          requestStartRun(
                                            {
                                              suite_id: resolvedSuiteId,
                                              case_ids: [c.id],
                                              runs: suiteRunCount,
                                            },
                                            `${c.id}${
                                              suiteRunCount > 1
                                                ? ` · ${suiteRunCount}x`
                                                : ""
                                            }`
                                          )
                                        }
                                        title={`Run ${c.id}${suiteRunCount > 1 ? ` (${suiteRunCount}x)` : ""}`}
                                        aria-label={`Run ${c.id}`}
                                        className="inline-flex h-6 w-6 items-center justify-center text-bea-text-secondary transition hover:bg-bea-card hover:text-solar-red disabled:cursor-not-allowed disabled:opacity-45"
                                      >
                                        <Play
                                          className="size-3.5 shrink-0"
                                          aria-hidden="true"
                                        />
                                      </button>
                                      <button
                                        type="button"
                                        disabled={mutatingArchive}
                                        onClick={() =>
                                          openArchiveConfirm([c.id])
                                        }
                                        title={`Archive ${c.id}`}
                                        aria-label={`Archive ${c.id}`}
                                        className="inline-flex h-6 w-6 items-center justify-center text-bea-text-secondary transition hover:bg-bea-card hover:text-solar-red disabled:cursor-not-allowed disabled:opacity-45"
                                      >
                                        <Archive
                                          className="size-3.5 shrink-0"
                                          aria-hidden="true"
                                        />
                                      </button>
                                    </>
                                  ) : (
                                    <button
                                      type="button"
                                      disabled={mutatingArchive}
                                      onClick={() =>
                                        void handleRestoreCases([c.id])
                                      }
                                      title={`Restore ${c.id} to Working Cases`}
                                      aria-label={`Restore ${c.id}`}
                                      className="inline-flex h-6 w-6 items-center justify-center text-bea-text-secondary transition hover:bg-bea-card hover:text-bea-emerald disabled:cursor-not-allowed disabled:opacity-45"
                                    >
                                      <ArchiveRestore
                                        className="size-3.5 shrink-0"
                                        aria-hidden="true"
                                      />
                                    </button>
                                  )}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}

                    {casesHasMore && (
                      <button
                        type="button"
                        disabled={casesLoading}
                        onClick={() => void fetchCasesPage(cases.length, true)}
                        className="btn btn-sm btn-secondary w-full"
                      >
                        {casesLoading && (
                          <Loader2
                            className="size-3.5 shrink-0 animate-spin"
                            aria-hidden="true"
                          />
                        )}
                        <span>
                          {casesLoading
                            ? "Loading more..."
                            : `Load more (${cases.length} / ${casesTotal})`}
                        </span>
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>
          </div>
        </aside>

        {/* Right Case Detail / Live Draft Pane */}
        <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-bea-canvas">
          {!resolvedSuiteId ||
          (!activeDraft &&
            !overview?.has_questions &&
            !casesLoading &&
            casesTotal === 0) ? (
            <div className="flex-1 overflow-y-auto p-5 pl-12">
              <div className="card mx-auto mt-10 max-w-xl space-y-4 border-dashed p-8 text-center">
                <div className="text-section-title">
                  {resolvedSuiteId
                    ? `Test Set "${activeSuite?.name}" has no test cases yet`
                    : `No Test Sets configured for ${projectName} (${activeEnv.toUpperCase()})`}
                </div>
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
                  {!resolvedSuiteId && (
                    <button
                      type="button"
                      onClick={onOpenCreateSuite}
                      className="btn btn-sm btn-secondary"
                    >
                      <Plus className="size-3.5 shrink-0" aria-hidden="true" />
                      <span>Create Empty Test Set</span>
                    </button>
                  )}
                </div>
              </div>
            </div>
          ) : activeDraft ? (
            <>
              {/* Draft Case-level AI Summary Card (elevated white card on bg-bea-canvas) */}
              {activeDraft.review &&
                (() => {
                  const draftNotes = activeDraft.review.notes || "";
                  if (!draftNotes) return null;
                  if (activeDraft.turns.length <= 1 && showCommentsColumn) {
                    return null;
                  }
                  const canToggleDraftNotes =
                    draftNotes.length > 140 ||
                    draftNotes.includes("\n") ||
                    /\s\|\sTurn\s+\d+:/.test(draftNotes);
                  return (
                    <div className="shrink-0 bg-bea-canvas pt-3 pr-4 pb-1 pl-12">
                      <div
                        className={`rounded-xl border border-bea-border border-l-[5px] bg-bea-card px-4 py-3 shadow-xs ${getReviewBannerStripeClass(
                          activeDraft.review.status
                        )}`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="inline-flex items-center gap-1.5 text-xs font-semibold leading-none text-bea-text-strong">
                                <Scale
                                  className="size-3.5 shrink-0 text-bea-text-secondary"
                                  aria-hidden="true"
                                />
                                <span>AI Summary</span>
                              </span>
                            </div>
                            <EvalMarkdown
                              content={draftNotes}
                              caseNotes
                              compact
                              clamped={!judgeSummaryExpanded}
                              className="text-xs text-bea-text-primary"
                            />
                          </div>
                          {canToggleDraftNotes && (
                            <button
                              type="button"
                              onClick={() =>
                                setJudgeSummaryExpanded((prev) => !prev)
                              }
                              aria-expanded={judgeSummaryExpanded}
                              aria-label={
                                judgeSummaryExpanded
                                  ? "Collapse AI Summary"
                                  : "Expand AI Summary"
                              }
                              title={
                                judgeSummaryExpanded
                                  ? "Collapse AI Summary"
                                  : "Expand AI Summary"
                              }
                              className="btn btn-sm btn-icon btn-ghost shrink-0 text-bea-text-secondary hover:text-bea-text-strong"
                            >
                              {judgeSummaryExpanded ? (
                                <ChevronUp
                                  className="size-3.5 shrink-0"
                                  aria-hidden="true"
                                />
                              ) : (
                                <ChevronDown
                                  className="size-3.5 shrink-0"
                                  aria-hidden="true"
                                />
                              )}
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })()}

              {/* Live Draft Transcript + Left Margin Expectations */}
              <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                <EvalTranscriptCanvas
                  conversationKey={`draft:${projectId}:${resolvedSuiteId}:${activeDraft.draftId}`}
                  messages={activeDraftTranscript.messages}
                  streaming={activeDraft.streaming}
                  initialScrollPosition="bottom"
                  hideLeftMargin={!showCommentsColumn}
                  onToggleLeftMargin={toggleCommentsColumn}
                  hasOuterLeftTab={true}
                  renderLeftMargin={renderDraftLeftAside}
                  renderHeaderStart={renderDraftHeaderStart}
                  renderHeaderEnd={renderDraftHeaderEnd}
                  renderFloatingActions={renderDraftFloatingActions}
                  renderUserBody={renderDraftUserBody}
                  isEditingUserPrompt={isEditingDraftPrompt}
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
            <div className="flex flex-1 items-center justify-center p-6 pl-12">
              {caseViewMode === "active" &&
              totalCases === 0 &&
              archivedCasesCount > 0 &&
              !effectiveJobId ? (
                <div className="card mx-auto max-w-md space-y-3 border-dashed p-6 text-center">
                  <div className="inline-flex items-center justify-center gap-2 text-sm font-semibold text-bea-text-strong">
                    <Archive
                      className="size-4 shrink-0 text-solar-orange"
                      aria-hidden="true"
                    />
                    <span>All test cases are archived</span>
                  </div>
                  <p className="text-xs leading-relaxed text-bea-text-secondary">
                    This test set has {archivedCasesCount} archived{" "}
                    {archivedCasesCount === 1 ? "case" : "cases"}. Past run
                    history remains preserved, and you can restore any case to
                    Working Cases at any time.
                  </p>
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => setCaseViewMode("archived")}
                      className="btn btn-sm btn-secondary"
                    >
                      <Archive className="size-3.5 shrink-0" aria-hidden="true" />
                      <span>View Archived ({archivedCasesCount})</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleCreateDraftCase}
                      className="btn btn-sm btn-primary"
                    >
                      <Plus className="size-3.5 shrink-0" aria-hidden="true" />
                      <span>New Test Case</span>
                    </button>
                  </div>
                </div>
              ) : (
                <p className="max-w-md text-center text-sm text-bea-text-secondary">
                  Browse test cases in the sidebar, start a new test case, or
                  rerun the whole test set from the toolbar above.
                </p>
              )}
            </div>
          ) : detailLoading && !displayCaseDetail ? (
            <div
              aria-busy="true"
              className="flex-1 space-y-4 overflow-y-auto p-5 pl-12"
            >
              <span className="sr-only" role="status">
                Loading case detail...
              </span>
              <div aria-hidden="true" className="mx-auto max-w-4xl space-y-4">
                <div className="rounded-xl border border-bea-border bg-bea-card p-4 space-y-2">
                  <div className="skeleton skeleton-text w-28" />
                  <div className="skeleton skeleton-text w-full" />
                  <div className="skeleton skeleton-text w-4/5" />
                </div>
                <div className="space-y-3 rounded-xl border border-bea-border bg-bea-surface-subtle p-4">
                  <div className="ml-auto w-2/3 space-y-2 rounded-xl border border-bea-border bg-bea-card p-3">
                    <div className="skeleton skeleton-text w-16" />
                    <div className="skeleton skeleton-text w-full" />
                  </div>
                  <div className="w-3/4 space-y-2 rounded-xl border border-bea-border bg-bea-card p-3">
                    <div className="skeleton skeleton-text w-24" />
                    <div className="skeleton skeleton-text w-full" />
                    <div className="skeleton skeleton-text w-5/6" />
                    <div className="skeleton skeleton-text w-2/3" />
                  </div>
                </div>
              </div>
            </div>
          ) : detailError ? (
            <div className="flex-1 overflow-y-auto p-5 pl-12">
              <div className="alert alert-danger mx-auto max-w-2xl text-xs">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <span>{detailError}</span>
              </div>
            </div>
          ) : !displayCaseDetail ? (
            <div className="flex-1 overflow-y-auto p-5 pl-12">
              <div className="py-16 text-center text-xs text-bea-text-secondary">
                Unable to load case detail for {selectedCaseId}.
              </div>
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              {activeIterations.length > 1 && (
                <RepeatedRunsTabBar
                  iterations={activeIterations}
                  activeRunIndex={activeIteration?.run_index ?? 1}
                  onSelectRun={selectIterRun}
                  clearLeftEdgeTab={true}
                />
              )}

              {displayCaseDetail.archived && (
                <div className="border-b border-bea-border bg-bea-canvas py-2.5 pr-4 pl-12">
                  <div className="alert alert-warning items-center justify-between gap-3 py-2 text-xs">
                    <div className="flex min-w-0 items-center gap-2">
                      <Archive className="size-4 shrink-0" aria-hidden="true" />
                      <span className="min-w-0">
                        {effectiveJobId
                          ? "This historical snapshot belongs to an archived test case. Past run data remains preserved."
                          : "This test case is archived. It is excluded from active suite metrics, Run All, and default exports."}
                      </span>
                    </div>
                    {!effectiveJobId && (
                      <button
                        type="button"
                        disabled={mutatingArchive}
                        onClick={() =>
                          void handleRestoreCases([displayCaseDetail.id], {
                            switchToWorking: true,
                          })
                        }
                        className="btn btn-sm btn-secondary shrink-0"
                      >
                        {mutatingArchive ? (
                          <Loader2
                            className="size-3.5 shrink-0 animate-spin"
                            aria-hidden="true"
                          />
                        ) : (
                          <ArchiveRestore
                            className="size-3.5 shrink-0"
                            aria-hidden="true"
                          />
                        )}
                        <span>Restore to Working</span>
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* Saved Case-level AI Summary Card (elevated white card on bg-bea-canvas) */}
              {(activeIteration?.eval_review?.notes ||
                displayCaseDetail.eval_review?.notes) &&
                (() => {
                  const activeNotes = activeIteration?.eval_review?.notes || "";
                  const overallNotes =
                    displayCaseDetail.eval_review?.notes || "";
                  const hasMultiIters = activeIterations.length > 1;
                  if (
                    !hasMultiIters &&
                    visibleTurns.length <= 1 &&
                    showCommentsColumn
                  ) {
                    return null;
                  }
                  const showRunNotes = Boolean(hasMultiIters && activeNotes);
                  const showOverallNotes = Boolean(
                    overallNotes && (!hasMultiIters || overallNotes !== activeNotes)
                  );
                  const totalNotesLen =
                    (hasMultiIters ? activeNotes.length : 0) +
                    overallNotes.length;
                  const canToggleNotes =
                    totalNotesLen > 140 ||
                    activeNotes.includes("\n") ||
                    overallNotes.includes("\n") ||
                    /\s\|\sTurn\s+\d+:/.test(activeNotes) ||
                    /\s\|\sTurn\s+\d+:/.test(overallNotes);
                  if (!showRunNotes && !showOverallNotes) return null;
                  const bannerStatus =
                    (hasMultiIters
                      ? activeIteration?.eval_review?.status
                      : undefined) || displayCaseDetail.eval_review?.status;
                  return (
                    <div className="shrink-0 bg-bea-canvas pt-3 pr-4 pb-1 pl-12">
                      <div
                        className={`rounded-xl border border-bea-border border-l-[5px] bg-bea-card px-4 py-3 shadow-xs ${getReviewBannerStripeClass(
                          bannerStatus
                        )}`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1 space-y-1.5">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="inline-flex items-center gap-1.5 text-xs font-semibold leading-none text-bea-text-strong">
                                <Scale
                                  className="size-3.5 shrink-0 text-bea-text-secondary"
                                  aria-hidden="true"
                                />
                                <span>AI Summary</span>
                              </span>
                            </div>
                            {showRunNotes && activeIteration && (
                              <div className="space-y-1">
                                <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] font-semibold text-bea-text-strong">
                                  {renderStatusSemanticIcon(
                                    activeIteration.eval_review?.status,
                                    "size-3.5"
                                  )}
                                  <span>
                                    R{activeIteration.run_index} (
                                    {activeIteration.eval_review?.status ||
                                      "PENDING"}
                                    {typeof activeIteration.eval_review
                                      ?.score === "number"
                                      ? ` · ${activeIteration.eval_review.score}`
                                      : ""}
                                    )
                                  </span>
                                </div>
                                <EvalMarkdown
                                  content={activeNotes}
                                  caseNotes
                                  compact
                                  clamped={!judgeSummaryExpanded}
                                  className="text-xs text-bea-text-primary"
                                />
                              </div>
                            )}
                            {showOverallNotes && (
                              <div className="space-y-0.5">
                                {hasMultiIters && (
                                  <div className="text-[11px] font-semibold text-bea-text-secondary">
                                    Overall
                                  </div>
                                )}
                                <EvalMarkdown
                                  content={overallNotes}
                                  caseNotes
                                  compact
                                  clamped={!judgeSummaryExpanded}
                                  className={`text-xs ${
                                    hasMultiIters
                                      ? "text-bea-text-secondary"
                                      : "text-bea-text-primary"
                                  }`}
                                />
                              </div>
                            )}
                          </div>
                          {canToggleNotes && (
                            <button
                              type="button"
                              onClick={() =>
                                setJudgeSummaryExpanded((prev) => !prev)
                              }
                              aria-expanded={judgeSummaryExpanded}
                              aria-label={
                                judgeSummaryExpanded
                                  ? "Collapse AI Summary"
                                  : "Expand AI Summary"
                              }
                              title={
                                judgeSummaryExpanded
                                  ? "Collapse AI Summary"
                                  : "Expand AI Summary"
                              }
                              className="btn btn-sm btn-icon btn-ghost shrink-0 text-bea-text-secondary hover:text-bea-text-strong"
                            >
                              {judgeSummaryExpanded ? (
                                <ChevronUp
                                  className="size-3.5 shrink-0"
                                  aria-hidden="true"
                                />
                              ) : (
                                <ChevronDown
                                  className="size-3.5 shrink-0"
                                  aria-hidden="true"
                                />
                              )}
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })()}

              {isViewingLiveRun && effectiveActiveCaseProgress ? (
                <LiveCaseStageStepper
                  progress={effectiveActiveCaseProgress}
                  turns={visibleTurns}
                  totalTurns={
                    effectiveActiveCaseProgress.total_turns || caseTurnCount
                  }
                  sidebarCollapsed={true}
                />
              ) : isViewingLiveRun &&
                liveSnapshot.status === "running" &&
                !effectiveActiveCaseProgress &&
                caseStatus === "PENDING" ? (
                <div
                  role="status"
                  aria-live="polite"
                  className="flex shrink-0 items-center justify-between gap-3 border-b border-bea-border bg-bea-surface-subtle/75 py-2 pr-4 pl-12 text-xs text-bea-text-secondary"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <Clock
                      className="size-3.5 shrink-0 text-bea-text-secondary"
                      aria-hidden="true"
                    />
                    <span className="font-semibold text-bea-text-strong">
                      Queued
                    </span>
                    <span className="truncate">
                      Waiting for an active test slot. Live turns and AI review
                      will stream here automatically.
                    </span>
                  </div>
                </div>
              ) : null}

              <EvalTranscriptCanvas
                conversationKey={`case:${displayCaseDetail.id}:${activeIteration?.run_index ?? "latest"}`}
                messages={caseTranscript.messages}
                streaming={Boolean(
                  isViewingLiveRun && liveSnapshot.status === "running"
                )}
                initialScrollPosition="top"
                hideLeftMargin={!showCommentsColumn}
                onToggleLeftMargin={toggleCommentsColumn}
                hasOuterLeftTab={true}
                renderLeftMargin={renderCaseLeftAside}
                renderHeaderStart={renderCaseHeaderStart}
                renderHeaderEnd={renderCaseHeaderEnd}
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
                <FileText className="size-4 shrink-0 text-bea-blue" aria-hidden="true" />
                <h3 className="text-section-title">
                  Run History — {activeSuite?.name || projectName} (
                  {activeEnv.toUpperCase()})
                </h3>
                {isEvalRunning && (
                  <span className="tag tag-warning">
                    <span
                      aria-hidden="true"
                      className="size-1.5 shrink-0 animate-pulse rounded-full bg-solar-orange"
                    />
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
                    <FileText className="size-3.5 shrink-0" aria-hidden="true" />
                    <span>Run Results</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={historyTab === "compare"}
                    onClick={() => setHistoryTab("compare")}
                    className="tab-item px-3 py-1.5 text-xs"
                  >
                    <GitCompare className="size-3.5 shrink-0" aria-hidden="true" />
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
                          {/* Row 1: Status dot + Run Name (left) | Score % (right) */}
                          <div className="flex items-center justify-between gap-2 text-xs">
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
                              <span className="truncate">
                                {formatRunDisplayName(r)}
                              </span>
                            </span>
                            {typeof runScore === "number" ? (
                              <span
                                className={`shrink-0 font-mono text-[11px] font-bold tabular-nums ${getScoreToneClass(
                                  runScore,
                                  runEvaluated
                                )}`}
                              >
                                {runScore}%
                              </span>
                            ) : (
                              <span className="shrink-0 font-mono text-[11px] font-medium text-bea-text-secondary uppercase">
                                {r.status}
                              </span>
                            )}
                          </div>

                          {/* Row 2: Flat metadata (timestamp · Nx · case filter) */}
                          <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-bea-text-secondary">
                            <span>{formatRunTimeLabel(r.started_at)}</span>
                            {r.runs_requested && r.runs_requested > 1 && (
                              <span className="font-mono">· {r.runs_requested}x</span>
                            )}
                            {r.case_ids_filter && (() => {
                              const filterLabel = formatCaseIdsFilterDisplay(r.case_ids_filter);
                              return filterLabel ? (
                                <span
                                  title={filterLabel}
                                  className="max-w-[165px] truncate font-mono"
                                >
                                  · {filterLabel}
                                </span>
                              ) : null;
                            })()}
                          </div>
                        </button>

                        {/* Row 3: Footer — Colored outcomes (left) + Icon actions [Trash | Pin | Clock] (right) */}
                        <div className="mt-2 flex min-h-7 items-center justify-between gap-2 border-t border-bea-border/60 pt-1.5">
                          {runEvaluated > 0 ? (
                            <span className="inline-flex items-center gap-2 font-mono text-[11px] font-bold tabular-nums">
                              <span className="inline-flex items-center gap-1 text-bea-teal">
                                <span
                                  aria-hidden="true"
                                  className="size-1.5 shrink-0 rounded-full bg-bea-emerald"
                                />
                                <span>{runSummary?.pass_count ?? 0}</span>
                              </span>
                              <span className="inline-flex items-center gap-1 text-solar-orange">
                                <span
                                  aria-hidden="true"
                                  className="size-1.5 shrink-0 rounded-full bg-solar-orange"
                                />
                                <span>{runSummary?.partial_count ?? 0}</span>
                              </span>
                              <span className="inline-flex items-center gap-1 text-solar-red">
                                <span
                                  aria-hidden="true"
                                  className="size-1.5 shrink-0 rounded-full bg-solar-red"
                                />
                                <span>{runSummary?.fail_count ?? 0}</span>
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
                            className="flex items-center gap-1.5"
                          >
                            {r.status !== "running" && isConfirmingDelete && (
                              <span className="inline-flex h-7 items-center divide-x divide-bea-border overflow-hidden rounded-md border border-bea-border bg-bea-card">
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
                                  className="inline-flex h-7 w-7 items-center justify-center bg-bea-card text-bea-text-secondary transition hover:bg-bea-surface-subtle hover:text-bea-text-strong disabled:opacity-50"
                                >
                                  <X className="size-3.5 shrink-0" aria-hidden="true" />
                                </button>
                              </span>
                            )}

                            <div
                              className={`inline-flex h-7 items-center divide-x divide-bea-border overflow-hidden rounded-md border border-bea-border bg-bea-surface-subtle/80 transition-opacity ${
                                r.pinned || isViewingSnapshot
                                  ? "opacity-100"
                                  : "opacity-0 group-hover/run-card:opacity-100 group-focus-within/run-card:opacity-100 [@media(hover:none)]:opacity-100"
                              }`}
                            >
                              {r.status !== "running" && !isConfirmingDelete && (
                                <button
                                  type="button"
                                  disabled={isMutating}
                                  onClick={() => setConfirmDeleteJobId(r.job_id)}
                                  title="Delete past run"
                                  aria-label="Delete run"
                                  className="inline-flex h-7 w-7 items-center justify-center text-bea-text-secondary transition hover:bg-bea-card hover:text-solar-red disabled:cursor-not-allowed disabled:opacity-45"
                                >
                                  <Trash2 className="size-3.5 shrink-0" aria-hidden="true" />
                                </button>
                              )}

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
                                className={`inline-flex h-7 w-7 items-center justify-center transition disabled:cursor-not-allowed disabled:opacity-45 ${
                                  r.pinned
                                    ? "bg-solar-red/10 text-solar-red hover:bg-solar-red/15"
                                    : "text-bea-text-secondary hover:bg-bea-card hover:text-bea-text-strong"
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
                                      ? `View live ${formatRunDisplayName(r)} in dashboard`
                                      : `Open ${formatRunDisplayName(r)} in dashboard`
                                }
                                aria-label={
                                  isViewingSnapshot
                                    ? `Return from ${formatRunDisplayName(r)}`
                                    : r.status === "running"
                                      ? `View live ${formatRunDisplayName(r)}`
                                      : `Open ${formatRunDisplayName(r)}`
                                }
                                className={`inline-flex h-7 w-7 items-center justify-center transition ${
                                  isViewingSnapshot
                                    ? "bg-solar-red/10 text-solar-red hover:bg-solar-red/15"
                                    : "text-bea-text-secondary hover:bg-bea-card hover:text-bea-text-strong"
                                }`}
                              >
                                <History className="size-3.5 shrink-0" aria-hidden="true" />
                              </button>
                            </div>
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
                onRunCases={(caseIds) => {
                  setLogsModalOpen(false);
                  const cleaned = dedupeCaseIds(caseIds);
                  const count = cleaned.length;
                  requestStartRun(
                    {
                      suite_id: resolvedSuiteId,
                      case_ids: cleaned,
                      runs: suiteRunCount,
                    },
                    `${count} ${count === 1 ? "case" : "cases"}${
                      suiteRunCount > 1 ? ` · ${suiteRunCount}x` : ""
                    }`
                  );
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
                  <p className="hint-text">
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
                    className="btn btn-secondary"
                  >
                    <span>Cancel</span>
                  </button>
                  <button
                    type="submit"
                    disabled={promotingCase || !promoteCaseId.trim()}
                    className="btn btn-solar"
                  >
                    {promotingCase ? (
                      <Loader2
                        className="size-4 shrink-0 animate-spin"
                        aria-hidden="true"
                      />
                    ) : (
                      <Save
                        className="size-4 shrink-0"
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

      {/* Archive Test Cases Confirmation Modal */}
      {archiveConfirmIds !== null && (
        <div
          onClick={() => {
            if (!mutatingArchive) {
              setArchiveConfirmIds(null);
              setArchiveError(null);
            }
          }}
          className="modal-backdrop"
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`Archive ${archiveConfirmIds.length} ${
              archiveConfirmIds.length === 1 ? "Test Case" : "Test Cases"
            }`}
            onClick={(e) => e.stopPropagation()}
            className="modal-panel max-w-md overflow-hidden p-0"
          >
            <div className="flex items-center justify-between gap-2 border-b border-bea-border px-5 py-3.5">
              <div className="flex items-center gap-2">
                <Archive
                  className="size-4 shrink-0 text-solar-red"
                  aria-hidden="true"
                />
                <h3 className="text-section-title">
                  Archive {archiveConfirmIds.length}{" "}
                  {archiveConfirmIds.length === 1 ? "Test Case" : "Test Cases"}
                </h3>
              </div>
              <button
                type="button"
                disabled={mutatingArchive}
                onClick={() => {
                  setArchiveConfirmIds(null);
                  setArchiveError(null);
                }}
                title="Close archive dialog"
                aria-label="Close archive dialog"
                className="btn btn-sm btn-icon btn-ghost"
              >
                <X className="size-4 shrink-0" aria-hidden="true" />
              </button>
            </div>

            <div className="space-y-4 p-5">
              <p className="text-xs leading-relaxed text-bea-text-secondary">
                Move{" "}
                {archiveConfirmIds.length === 1
                  ? "this test case"
                  : `these ${archiveConfirmIds.length} test cases`}{" "}
                to the Archived view in{" "}
                <span className="font-semibold text-bea-text-strong">
                  {activeSuite?.name || resolvedSuiteId}
                </span>
                .
              </p>

              <div className="flex flex-wrap gap-1.5">
                {archiveConfirmIds.slice(0, 8).map((id) => (
                  <span
                    key={id}
                    className="tag tag-neutral font-mono font-normal"
                  >
                    <span>{id}</span>
                  </span>
                ))}
                {archiveConfirmIds.length > 8 && (
                  <span className="tag tag-neutral font-mono font-normal">
                    <span>+{archiveConfirmIds.length - 8} more</span>
                  </span>
                )}
              </div>

              <div className="alert alert-info items-start gap-2.5 py-2.5 text-xs">
                <Info
                  className="mt-0.5 size-4 shrink-0 text-bea-blue"
                  aria-hidden="true"
                />
                <div className="min-w-0 space-y-1">
                  <p className="font-medium text-bea-text-strong">
                    Non-destructive archive
                  </p>
                  <p className="hint-text leading-relaxed">
                    Archived cases are excluded from active suite metrics, Run
                    All, and default exports. Past run snapshots, exports, and
                    run comparisons remain intact, and you can restore cases
                    anytime from the Archived tab.
                  </p>
                </div>
              </div>

              {archiveError && (
                <div className="alert alert-danger items-start gap-2.5 py-2 text-xs">
                  <AlertTriangle
                    className="mt-0.5 size-4 shrink-0"
                    aria-hidden="true"
                  />
                  <span className="min-w-0 flex-1">{archiveError}</span>
                </div>
              )}

              <div className="flex items-center justify-end gap-2 border-t border-bea-border pt-3">
                <button
                  type="button"
                  disabled={mutatingArchive}
                  onClick={() => {
                    setArchiveConfirmIds(null);
                    setArchiveError(null);
                  }}
                  className="btn btn-secondary"
                >
                  <span>Cancel</span>
                </button>
                <button
                  type="button"
                  disabled={mutatingArchive}
                  onClick={() => void handleArchiveCases(archiveConfirmIds)}
                  className="btn btn-solar"
                >
                  {mutatingArchive ? (
                    <Loader2
                      className="size-4 shrink-0 animate-spin"
                      aria-hidden="true"
                    />
                  ) : (
                    <Archive className="size-4 shrink-0" aria-hidden="true" />
                  )}
                  <span>
                    {mutatingArchive
                      ? "Archiving..."
                      : `Archive (${archiveConfirmIds.length})`}
                  </span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Action Toast Notification (with Undo for Archive) */}
      {actionToast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed right-5 bottom-5 z-50 w-full max-w-md px-4 sm:px-0"
        >
          <div
            className={`toast items-start gap-3 ${
              actionToast.tone === "success"
                ? "toast-success"
                : actionToast.tone === "error"
                  ? "toast-error"
                  : "toast-info"
            }`}
          >
            {actionToast.tone === "success" ? (
              <CheckCircle2
                className="mt-0.5 size-4 shrink-0 text-bea-emerald"
                aria-hidden="true"
              />
            ) : actionToast.tone === "error" ? (
              <AlertTriangle
                className="mt-0.5 size-4 shrink-0 text-solar-red"
                aria-hidden="true"
              />
            ) : (
              <Info
                className="mt-0.5 size-4 shrink-0 text-bea-blue"
                aria-hidden="true"
              />
            )}
            <p className="min-w-0 flex-1 text-xs leading-snug text-bea-text-strong">
              {actionToast.message}
            </p>
            {actionToast.undoCaseIds && actionToast.undoCaseIds.length > 0 && (
              <button
                type="button"
                disabled={mutatingArchive}
                onClick={() => {
                  const ids = actionToast.undoCaseIds || [];
                  setActionToast(null);
                  void handleRestoreCases(ids);
                }}
                className="btn btn-sm btn-secondary shrink-0"
              >
                <ArchiveRestore
                  className="size-3.5 shrink-0"
                  aria-hidden="true"
                />
                <span>Undo</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setActionToast(null)}
              title="Dismiss notification"
              aria-label="Dismiss notification"
              className="btn btn-sm btn-icon btn-ghost h-6 min-h-0 w-6 shrink-0"
            >
              <X className="size-3.5 shrink-0" aria-hidden="true" />
            </button>
          </div>
        </div>
      )}

      {/* Pre-Run Naming Modal (Approach C) */}
      {pendingRunModal && (() => {
        const suggestedRunName = `Run ${activeSuite?.next_run_number ?? 1}`;
        const closeRunNameModal = () => {
          if (!isStartingRun) setPendingRunModal(null);
        };
        return (
          <div onClick={closeRunNameModal} className="modal-backdrop">
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Name Test Run"
              onClick={(e) => e.stopPropagation()}
              className="modal-panel max-w-md overflow-hidden p-0"
            >
              <div className="flex items-center justify-between gap-2 border-b border-bea-border px-5 py-3.5">
                <div className="flex items-center gap-2">
                  <Play
                    className="size-4 shrink-0 text-solar-red"
                    aria-hidden="true"
                  />
                  <h3 className="text-section-title">Name Test Run</h3>
                </div>
                <button
                  type="button"
                  disabled={Boolean(isStartingRun)}
                  onClick={closeRunNameModal}
                  title="Close modal"
                  aria-label="Close modal"
                  className="btn btn-sm btn-icon btn-ghost"
                >
                  <X className="size-4 shrink-0" aria-hidden="true" />
                </button>
              </div>

              <form onSubmit={confirmStartRun} className="space-y-4 p-5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="tag tag-neutral font-normal">
                    <span>{activeSuite?.name || resolvedSuiteId}</span>
                  </span>
                  <span className="tag tag-neutral font-mono font-normal uppercase">
                    <span>{activeEnv}</span>
                  </span>
                  <span className="tag tag-neutral font-normal">
                    <span>{pendingRunModal.scopeLabel}</span>
                  </span>
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="eval-run-name-input"
                    className="block text-xs font-semibold text-bea-text-strong"
                  >
                    Run Name
                  </label>
                  <input
                    id="eval-run-name-input"
                    ref={runNameInputRef}
                    type="text"
                    maxLength={120}
                    value={runNameDraft}
                    disabled={Boolean(isStartingRun)}
                    onChange={(e) => setRunNameDraft(e.target.value)}
                    placeholder={suggestedRunName}
                    className="input text-xs"
                  />
                  <p className="hint-text">
                    Fixed once created (you can include your name). Leave blank
                    to use{" "}
                    <span className="font-semibold text-bea-text-strong">
                      {suggestedRunName}
                    </span>
                    .
                  </p>
                </div>

                <div className="flex items-center justify-end gap-2 border-t border-bea-border pt-3">
                  <button
                    type="button"
                    disabled={Boolean(isStartingRun)}
                    onClick={closeRunNameModal}
                    className="btn btn-secondary"
                  >
                    <span>Cancel</span>
                  </button>
                  <button
                    type="submit"
                    disabled={Boolean(isStartingRun)}
                    className="btn btn-solar"
                  >
                    {isStartingRun ? (
                      <Loader2
                        className="size-4 shrink-0 animate-spin"
                        aria-hidden="true"
                      />
                    ) : (
                      <Play
                        className="size-4 shrink-0"
                        aria-hidden="true"
                      />
                    )}
                    <span>{isStartingRun ? "Starting..." : "Start Run"}</span>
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
