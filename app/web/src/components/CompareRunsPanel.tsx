"use client";

import React, { Suspense, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeftRight,
  ArrowRight,
  Bot,
  ExternalLink,
  Loader2,
  MoreVertical,
  RotateCcw,
  Scale,
  Search,
  Sparkles,
  Target,
  User,
  Wrench,
  X,
} from "lucide-react";
import { EvalMarkdown } from "@/components/EvalMarkdown";
import { apiUrl } from "@/lib/basePath";
import {
  RECESSED_BUBBLE_CLASS,
  RECESSED_BUBBLE_EMPTY_TEXT_CLASS,
  RECESSED_BUBBLE_HEADER_CLASS,
  RECESSED_BUBBLE_HEADER_LABEL_CLASS,
} from "@/lib/evalBubbleStyles";
import { formatRunDateTime, formatRunDisplayName } from "@/lib/evalFormat";
import { getTurnExpectation } from "@/lib/evalTranscriptAdapter";
import type {
  EnvName,
  EvalCaseDetail,
  EvalRunCompareCaseDiff,
  EvalRunCompareResult,
  EvalRunRecord,
  EvalTurnResult,
} from "@/lib/types";

const MarkdownContent = React.lazy(() =>
  import("@ag-workbench/components/MarkdownContent").then((m) => ({
    default: m.MarkdownContent,
  }))
);

type DiffCategory = "regressions" | "improvements" | "unchanged" | "subset";

interface CompareCaseEntry {
  diff: EvalRunCompareCaseDiff;
  category:
    | "regression"
    | "improvement"
    | "unchanged"
    | "only_base"
    | "only_target";
}

export interface CompareRunsPanelProps {
  projectId: string;
  suiteId: string;
  activeEnv: EnvName;
  runs: EvalRunRecord[];
  compareBaseJobId: string;
  compareTargetJobId: string;
  onChangeBaseJobId: (jobId: string) => void;
  onChangeTargetJobId: (jobId: string) => void;
  compareResult: EvalRunCompareResult | null;
  compareLoading: boolean;
  compareError: string | null;
  hasConfig?: boolean;
  isEvalRunning?: boolean;
  onJumpToCaseSnapshot: (caseId: string, jobId: string) => void;
  onRunCases?: (caseIds: string[]) => void;
  onAskReference?: (token: string) => void;
}

function getStatusBadgeClass(status?: string): string {
  const s = (status || "").toUpperCase();
  if (s === "PASS") return "tag-success";
  if (s === "PARTIAL") return "tag-warning";
  if (s === "FAIL") return "tag-danger";
  return "tag-neutral";
}

function getStatusDotClass(status?: string): string {
  const s = (status || "").toUpperCase();
  if (s === "PASS") return "bg-bea-emerald";
  if (s === "PARTIAL") return "bg-solar-orange";
  if (s === "FAIL") return "bg-solar-red";
  return "bg-bea-border-strong";
}

function getBubbleAccentClass(status?: string): string {
  const s = (status || "").toUpperCase();
  if (s === "PASS") {
    return "border-bea-emerald/45 border-l-4 border-l-bea-emerald bg-bea-card";
  }
  if (s === "PARTIAL") {
    return "border-solar-orange/50 border-l-4 border-l-solar-orange bg-bea-card";
  }
  if (s === "FAIL") {
    return "border-solar-red/45 border-l-4 border-l-solar-red bg-bea-card";
  }
  return "border-bea-border bg-bea-card";
}

function RunStabilityDots({
  statuses,
  label,
}: {
  statuses?: string[];
  label: string;
}) {
  if (!statuses || statuses.length <= 1) return null;
  const maxDots = 24;
  const visible = statuses.slice(0, maxDots);
  const overflow = statuses.length - visible.length;
  return (
    <span
      title={`${label} (${statuses.length}x): ${statuses.join(", ")}`}
      className="inline-flex flex-wrap items-center gap-0.5"
    >
      {visible.map((st, idx) => (
        <span
          key={idx}
          className={`size-1.5 shrink-0 rounded-full ${getStatusDotClass(st)}`}
        />
      ))}
      {overflow > 0 && (
        <span className="ml-0.5 rounded bg-bea-surface-subtle px-1 text-[9px] font-semibold text-bea-text-secondary">
          +{overflow}
        </span>
      )}
    </span>
  );
}

function AgentChatResponseBubble({
  label,
  turn,
  missing,
}: {
  label: string;
  turn?: EvalTurnResult;
  missing?: boolean;
}) {
  if (missing || !turn) {
    return (
      <div className="flex flex-col justify-center rounded-xl border border-dashed border-bea-border bg-bea-surface-subtle/60 p-4 text-xs italic text-bea-text-secondary">
        Not tested in {label}.
      </div>
    );
  }

  const st = (turn.eval_review?.status || "PENDING").toUpperCase();
  const scoreStr =
    typeof turn.eval_review?.score === "number"
      ? ` · ${turn.eval_review.score}`
      : "";
  const toolCalls = turn.raw_response?.tool_calls || [];
  const toolEvents = turn.raw_response?.tool_events || [];
  const toolNames = Array.from(
    new Set([
      ...toolCalls.map((tc) => tc.name).filter(Boolean),
      ...toolEvents
        .map((te) => ("name" in te && typeof te.name === "string" ? te.name : ""))
        .filter(Boolean),
    ])
  );
  const text = turn.raw_response?.text || "";
  const err = turn.raw_response?.error;
  const notes = turn.eval_review?.notes || "";

  return (
    <div
      className={`flex flex-col gap-2.5 rounded-xl border px-3.5 py-3 shadow-2xs ${getBubbleAccentClass(
        st
      )}`}
    >
      {/* Agent Bubble Header */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-bea-border/70 pb-1.5">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-bold leading-none text-bea-text-strong">
          <Bot className="size-3.5 shrink-0 text-bea-text-secondary" aria-hidden="true" />
          <span>{label}</span>
        </span>
        <span className={`tag ${getStatusBadgeClass(st)}`}>
          <span>
            {st}
            {scoreStr}
          </span>
        </span>
      </div>

      {/* Tool Calls */}
      {toolNames.length > 0 && (
        <div className="flex flex-wrap items-center gap-1">
          <Wrench
            className="size-3.5 shrink-0 text-bea-text-secondary"
            aria-hidden="true"
          />
          {toolNames.map((name) => (
            <span
              key={name}
              className="rounded border border-bea-border bg-bea-surface-subtle px-1.5 py-0 font-mono text-[10px] text-bea-text-primary"
            >
              {name}
            </span>
          ))}
        </div>
      )}

      {/* Agent Answer */}
      {err ? (
        <div className="rounded-lg border border-solar-red/40 bg-bea-coral/20 p-2.5 text-xs text-bea-burgundy">
          {err}
        </div>
      ) : text ? (
        <div className="max-h-72 overflow-y-auto text-xs leading-relaxed text-bea-text-strong">
          <Suspense
            fallback={
              <div className="whitespace-pre-wrap text-xs">{text}</div>
            }
          >
            <MarkdownContent content={text} />
          </Suspense>
        </div>
      ) : (
        <div className="text-xs italic text-bea-text-secondary">
          (Empty response)
        </div>
      )}

      {/* AI Review inside bubble footer */}
      {notes && (
        <div className="mt-auto space-y-1 rounded-lg border border-bea-border bg-bea-surface-subtle p-2.5 text-xs leading-relaxed text-bea-text-primary">
          <div className="inline-flex items-center gap-1.5 text-xs font-semibold leading-none text-bea-text-strong">
            <Scale className="size-3.5 shrink-0 text-bea-text-secondary" aria-hidden="true" />
            <span>AI Review</span>
          </div>
          <EvalMarkdown
            content={notes}
            compact
            className="min-w-0 text-xs text-bea-text-primary"
          />
        </div>
      )}
    </div>
  );
}

export function CompareRunsPanel({
  projectId,
  suiteId,
  activeEnv,
  runs,
  compareBaseJobId,
  compareTargetJobId,
  onChangeBaseJobId,
  onChangeTargetJobId,
  compareResult,
  compareLoading,
  compareError,
  hasConfig = false,
  isEvalRunning = false,
  onJumpToCaseSnapshot,
  onRunCases,
  onAskReference,
}: CompareRunsPanelProps) {
  const completedRuns = useMemo(
    () => runs.filter((r) => r.status !== "running"),
    [runs]
  );

  const [category, setCategory] = useState<DiffCategory>("regressions");
  const [search, setSearch] = useState("");
  const [selectedCaseId, setSelectedCaseId] = useState<string>("");

  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [baseDetail, setBaseDetail] = useState<EvalCaseDetail | null>(null);
  const [targetDetail, setTargetDetail] = useState<EvalCaseDetail | null>(null);
  const [actionsMenuOpen, setActionsMenuOpen] = useState(false);

  const snapshotCacheRef = useRef<Map<string, EvalCaseDetail>>(new Map());
  const actionsMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!actionsMenuOpen) return;
    const onDocMouseDown = (e: MouseEvent) => {
      if (
        actionsMenuRef.current &&
        actionsMenuRef.current.contains(e.target as Node)
      ) {
        return;
      }
      setActionsMenuOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setActionsMenuOpen(false);
    };
    document.addEventListener("mousedown", onDocMouseDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onDocMouseDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [actionsMenuOpen]);

  useEffect(() => {
    setActionsMenuOpen(false);
  }, [selectedCaseId, compareResult]);

  // Pick initial category & selected case whenever compareResult changes
  useEffect(() => {
    if (!compareResult) {
      setSelectedCaseId("");
      return;
    }
    const regs = compareResult.regressions || [];
    const imps = compareResult.improvements || [];
    const unch = compareResult.unchanged || [];
    const subsetCount =
      (compareResult.only_in_base?.length || 0) +
      (compareResult.only_in_target?.length || 0);

    let nextCat: DiffCategory = category;
    if (regs.length > 0) {
      nextCat = "regressions";
    } else if (imps.length > 0) {
      nextCat = "improvements";
    } else if (subsetCount > 0) {
      nextCat = "subset";
    } else if (unch.length > 0) {
      nextCat = "unchanged";
    }
    setCategory(nextCat);

    const firstCase =
      nextCat === "regressions"
        ? regs[0]?.case_id
        : nextCat === "improvements"
        ? imps[0]?.case_id
        : nextCat === "unchanged"
        ? unch[0]?.case_id
        : compareResult.only_in_target?.[0]?.case_id ||
          compareResult.only_in_base?.[0]?.case_id ||
          "";
    setSelectedCaseId(firstCase || "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compareResult]);

  const masterEntries = useMemo<CompareCaseEntry[]>(() => {
    if (!compareResult) return [];
    let raw: CompareCaseEntry[] = [];
    if (category === "regressions") {
      raw = (compareResult.regressions || []).map((diff) => ({
        diff,
        category: "regression",
      }));
    } else if (category === "improvements") {
      raw = (compareResult.improvements || []).map((diff) => ({
        diff,
        category: "improvement",
      }));
    } else if (category === "unchanged") {
      raw = (compareResult.unchanged || []).map((diff) => ({
        diff,
        category: "unchanged",
      }));
    } else {
      raw = [
        ...(compareResult.only_in_target || []).map((diff) => ({
          diff,
          category: "only_target" as const,
        })),
        ...(compareResult.only_in_base || []).map((diff) => ({
          diff,
          category: "only_base" as const,
        })),
      ];
    }

    const q = search.trim().toLowerCase();
    if (!q) return raw;
    return raw.filter(({ diff }) => {
      const hay = [
        diff.case_id,
        diff.first_question || "",
        diff.base_notes || "",
        diff.target_notes || "",
      ]
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }, [compareResult, category, search]);

  const selectedEntry = useMemo(
    () =>
      masterEntries.find((e) => e.diff.case_id === selectedCaseId) ||
      masterEntries[0] ||
      null,
    [masterEntries, selectedCaseId]
  );

  const activeCaseId = selectedEntry?.diff.case_id || "";

  // Fetch frozen Before & After snapshots for the currently inspected test case
  useEffect(() => {
    if (!compareResult || !activeCaseId || !projectId || !suiteId) {
      setBaseDetail(null);
      setTargetDetail(null);
      setDetailError(null);
      setDetailLoading(false);
      return;
    }

    const baseJob = compareResult.base_run.job_id;
    const targetJob = compareResult.target_run.job_id;
    const needBase = selectedEntry?.category !== "only_target";
    const needTarget = selectedEntry?.category !== "only_base";

    const fetchSnapshot = async (
      cid: string,
      jid: string
    ): Promise<EvalCaseDetail | null> => {
      const cacheKey = `${suiteId}:${jid}:${cid}`;
      const cached = snapshotCacheRef.current.get(cacheKey);
      if (cached) return cached;

      const params = new URLSearchParams({ env: activeEnv, job_id: jid });
      const res = await fetch(
        apiUrl(
          `/api/projects/${encodeURIComponent(
            projectId
          )}/eval/suites/${encodeURIComponent(
            suiteId
          )}/cases/${encodeURIComponent(cid)}?${params.toString()}`
        )
      );
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.detail || `Failed to load run ${jid}`);
      }
      const detail = data.case as EvalCaseDetail;
      snapshotCacheRef.current.set(cacheKey, detail);
      return detail;
    };

    let active = true;
    setDetailLoading(true);
    setDetailError(null);

    Promise.all([
      needBase ? fetchSnapshot(activeCaseId, baseJob) : Promise.resolve(null),
      needTarget
        ? fetchSnapshot(activeCaseId, targetJob)
        : Promise.resolve(null),
    ])
      .then(([b, t]) => {
        if (!active) return;
        setBaseDetail(b);
        setTargetDetail(t);
      })
      .catch((err) => {
        if (active) {
          setDetailError(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => {
        if (active) setDetailLoading(false);
      });

    return () => {
      active = false;
    };
  }, [
    compareResult,
    activeCaseId,
    selectedEntry?.category,
    projectId,
    suiteId,
    activeEnv,
  ]);

  const handleSwap = () => {
    const prevBase = compareBaseJobId;
    const prevTarget = compareTargetJobId;
    onChangeBaseJobId(prevTarget);
    onChangeTargetJobId(prevBase);
  };

  const subsetTotal =
    (compareResult?.only_in_base?.length || 0) +
    (compareResult?.only_in_target?.length || 0);

  const combinedTurnNumbers = useMemo(() => {
    const set = new Set<number>();
    (baseDetail?.turns || []).forEach((t, i) => set.add(t.turn || i + 1));
    (targetDetail?.turns || []).forEach((t, i) => set.add(t.turn || i + 1));
    return Array.from(set).sort((a, b) => a - b);
  }, [baseDetail, targetDetail]);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-bea-canvas/40">
      {/* Selector & Swap Bar */}
      <div className="flex flex-wrap items-center gap-2.5 border-b border-bea-border bg-bea-surface-subtle px-5 py-2.5">
        <div className="flex items-center gap-2 text-xs">
          <span className="font-semibold text-bea-text-secondary">
            Before (Run A):
          </span>
          <select
            aria-label="Before run"
            value={compareBaseJobId}
            onChange={(e) => onChangeBaseJobId(e.target.value)}
            className="select select-sm w-60 font-mono sm:w-68"
          >
            <option value="">Choose earlier run...</option>
            {completedRuns.map((r) => (
              <option key={r.job_id} value={r.job_id}>
                {formatRunDisplayName(r)} ({formatRunDateTime(r.started_at)} ·{" "}
                {r.runs_requested ?? 1}x · {r.summary?.score_pct ?? "—"}%)
              </option>
            ))}
          </select>
        </div>

        <button
          type="button"
          onClick={handleSwap}
          disabled={!compareBaseJobId || !compareTargetJobId || compareLoading}
          title="Swap Before and After runs"
          aria-label="Swap Before and After runs"
          className="btn btn-sm btn-icon btn-secondary"
        >
          <ArrowLeftRight className="size-3.5 shrink-0" aria-hidden="true" />
        </button>

        <div className="flex items-center gap-2 text-xs">
          <span className="font-semibold text-bea-text-secondary">
            After (Run B):
          </span>
          <select
            aria-label="After run"
            value={compareTargetJobId}
            onChange={(e) => onChangeTargetJobId(e.target.value)}
            className="select select-sm w-60 font-mono sm:w-68"
          >
            <option value="">Choose newer run...</option>
            {completedRuns.map((r) => (
              <option key={r.job_id} value={r.job_id}>
                {formatRunDisplayName(r)} ({formatRunDateTime(r.started_at)} ·{" "}
                {r.runs_requested ?? 1}x · {r.summary?.score_pct ?? "—"}%)
              </option>
            ))}
          </select>
        </div>

        {compareLoading && (
          <span className="inline-flex items-center gap-1.5 text-xs text-bea-text-secondary">
            <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden="true" />
            <span>Comparing...</span>
          </span>
        )}
      </div>

      {/* Main Compare Body */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {compareError && (
          <div className="alert alert-danger mx-5 mt-3 items-start gap-3 text-xs">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <span className="min-w-0 flex-1">{compareError}</span>
          </div>
        )}

        {!compareResult ? (
          compareLoading ? (
            <div
              aria-busy="true"
              className="flex min-h-0 flex-1 flex-col overflow-hidden"
            >
              <span className="sr-only" role="status">
                Comparing selected runs...
              </span>
              <div
                aria-hidden="true"
                className="grid grid-cols-2 gap-2.5 border-b border-bea-border bg-bea-card px-5 py-3 sm:grid-cols-5"
              >
                {Array.from({ length: 5 }).map((_, idx) => (
                  <div
                    key={idx}
                    className="space-y-2 rounded-lg border border-bea-border bg-bea-surface-subtle px-3 py-2.5"
                  >
                    <div className="skeleton skeleton-text w-20" />
                    <div className="skeleton skeleton-title w-14" />
                    <div className="skeleton skeleton-text w-24" />
                  </div>
                ))}
              </div>
              <div
                aria-hidden="true"
                className="grid min-h-0 flex-1 grid-cols-1 divide-y divide-bea-border lg:grid-cols-12 lg:divide-x lg:divide-y-0"
              >
                <div className="space-y-2 bg-bea-surface-subtle p-3 lg:col-span-4">
                  <div className="skeleton skeleton-control w-full" />
                  {Array.from({ length: 4 }).map((_, idx) => (
                    <div
                      key={idx}
                      className="space-y-2 rounded-lg border border-bea-border bg-bea-card p-3"
                    >
                      <div className="skeleton skeleton-text w-24" />
                      <div className="skeleton skeleton-text w-full" />
                    </div>
                  ))}
                </div>
                <div className="space-y-4 bg-bea-card p-5 lg:col-span-8">
                  <div className="skeleton skeleton-title w-48" />
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    <div className="skeleton h-32 w-full rounded-xl" />
                    <div className="skeleton h-32 w-full rounded-xl" />
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div className="p-5">
              <div className="card border-dashed p-8 text-center text-xs text-bea-text-secondary">
                {completedRuns.length < 2
                  ? "Run the test set at least twice to compare past runs."
                  : "Choose two different runs above to compare results."}
              </div>
            </div>
          )
        ) : (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            {/* Compact Top Summary Strip */}
            <div className="shrink-0 space-y-2.5 border-b border-bea-border bg-bea-card px-5 py-3">
              {/* Different Test Cases Notice */}
              {compareResult.scope_mismatch && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-solar-orange/45 bg-solar-orange/10 px-3 py-1.5 text-xs text-bea-text-strong">
                  <div className="flex items-center gap-2">
                    <AlertTriangle
                      className="size-3.5 shrink-0 text-solar-orange"
                      aria-hidden="true"
                    />
                    <span>
                      <strong>Different test cases were run:</strong>{" "}
                      {compareResult.common_cases_count ?? 0} tested in both
                      {(compareResult.only_in_base?.length || 0) > 0
                        ? ` · ${compareResult.only_in_base!.length} only in Before`
                        : ""}
                      {(compareResult.only_in_target?.length || 0) > 0
                        ? ` · ${compareResult.only_in_target!.length} only in After`
                        : ""}
                      .
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setCategory("subset")}
                    className="link text-[11px] font-semibold"
                  >
                    <span>See unshared ({subsetTotal})</span>
                  </button>
                </div>
              )}

              {/* Setup Diff Strip */}
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border border-bea-border bg-bea-surface-subtle px-3 py-1.5 font-mono text-[11px] text-bea-text-secondary">
                <span className="inline-flex items-center gap-1.5">
                  <span className="font-sans font-semibold text-bea-text-strong">
                    Agent:
                  </span>
                  <span
                    className="max-w-[200px] truncate"
                    title={compareResult.base_run.endpoint}
                  >
                    {compareResult.base_run.endpoint || "—"}
                  </span>
                  <ArrowRight className="size-3 shrink-0" aria-hidden="true" />
                  <span
                    className={`max-w-[200px] truncate ${
                      compareResult.base_run.endpoint !==
                      compareResult.target_run.endpoint
                        ? "font-bold text-solar-orange"
                        : ""
                    }`}
                    title={compareResult.target_run.endpoint}
                  >
                    {compareResult.target_run.endpoint || "—"}
                  </span>
                </span>

                <span>
                  Repeats: {compareResult.base_run.runs_requested ?? 1}x →{" "}
                  {compareResult.target_run.runs_requested ?? 1}x
                </span>
              </div>

              {/* 5 Simple KPI Cards */}
              {(() => {
                const basePass = compareResult.base_run.summary?.pass_count ?? 0;
                const basePartial =
                  compareResult.base_run.summary?.partial_count ?? 0;
                const baseFail = compareResult.base_run.summary?.fail_count ?? 0;
                const targetPass =
                  compareResult.target_run.summary?.pass_count ?? 0;
                const targetPartial =
                  compareResult.target_run.summary?.partial_count ?? 0;
                const targetFail =
                  compareResult.target_run.summary?.fail_count ?? 0;
                const passDelta = targetPass - basePass;

                return (
                  <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-5">
                    <div className="rounded-lg border border-bea-border bg-bea-surface-subtle px-3 py-2">
                      <div className="text-[10px] font-semibold text-bea-text-secondary uppercase">
                        Score Change
                      </div>
                      <div
                        className={`mt-0.5 font-mono text-lg font-extrabold tabular-nums ${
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
                      <div className="font-mono text-[10px] text-bea-text-secondary">
                        {compareResult.base_run.summary?.score_pct ?? "—"}% →{" "}
                        {compareResult.target_run.summary?.score_pct ?? "—"}%
                      </div>
                    </div>

                    <div className="rounded-lg border border-bea-border bg-bea-surface-subtle px-3 py-2">
                      <div className="text-[10px] font-semibold text-bea-text-secondary uppercase">
                        Pass / Fail Change
                      </div>
                      <div
                        className={`mt-0.5 font-mono text-lg font-extrabold tabular-nums ${
                          passDelta > 0
                            ? "text-bea-teal"
                            : passDelta < 0
                            ? "text-solar-red"
                            : "text-bea-text-strong"
                        }`}
                      >
                        {passDelta > 0 ? "+" : ""}
                        {passDelta} Pass
                      </div>
                      <div className="font-mono text-[10px] text-bea-text-secondary tabular-nums">
                        {basePass}P/{basePartial}Pt/{baseFail}F → {targetPass}P/
                        {targetPartial}Pt/{targetFail}F
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => setCategory("regressions")}
                      className={`cursor-pointer rounded-lg border px-3 py-2 text-left transition ${
                        category === "regressions"
                          ? "border-solar-red/60 bg-bea-card shadow-2xs"
                          : "border-bea-border bg-bea-surface-subtle hover:border-bea-border-strong"
                      }`}
                    >
                      <div className="text-[10px] font-semibold text-bea-text-secondary uppercase">
                        Got Worse
                      </div>
                      <div className="mt-0.5 font-mono text-lg font-extrabold text-solar-red tabular-nums">
                        {compareResult.regressions.length}
                      </div>
                      <div className="text-[10px] text-bea-text-secondary">
                        passed before, worse now
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => setCategory("improvements")}
                      className={`cursor-pointer rounded-lg border px-3 py-2 text-left transition ${
                        category === "improvements"
                          ? "border-bea-teal/60 bg-bea-card shadow-2xs"
                          : "border-bea-border bg-bea-surface-subtle hover:border-bea-border-strong"
                      }`}
                    >
                      <div className="text-[10px] font-semibold text-bea-text-secondary uppercase">
                        Got Better
                      </div>
                      <div className="mt-0.5 font-mono text-lg font-extrabold text-bea-teal tabular-nums">
                        {compareResult.improvements.length}
                      </div>
                      <div className="text-[10px] text-bea-text-secondary">
                        worse before, better now
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => setCategory("unchanged")}
                      className={`cursor-pointer rounded-lg border px-3 py-2 text-left transition ${
                        category === "unchanged"
                          ? "border-bea-border-strong bg-bea-card shadow-2xs"
                          : "border-bea-border bg-bea-surface-subtle hover:border-bea-border-strong"
                      }`}
                    >
                      <div className="text-[10px] font-semibold text-bea-text-secondary uppercase">
                        Same Result
                      </div>
                      <div className="mt-0.5 font-mono text-lg font-extrabold text-bea-text-strong tabular-nums">
                        {compareResult.unchanged_count}
                      </div>
                      <div className="text-[10px] text-bea-text-secondary">
                        {typeof compareResult.common_cases_count === "number"
                          ? `of ${compareResult.common_cases_count} tested in both`
                          : "same as before"}
                      </div>
                    </button>
                  </div>
                );
              })()}
            </div>

            {/* Master-Detail Split Pane */}
            <div className="grid min-h-0 flex-1 grid-cols-1 divide-y divide-bea-border lg:grid-cols-12 lg:divide-x lg:divide-y-0">
              {/* Left Master List */}
              <div className="flex min-h-0 flex-col bg-bea-surface-subtle lg:col-span-4">
                <div className="space-y-2 border-b border-bea-border p-3">
                  {/* Category Filter Pills */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setCategory("regressions")}
                      className={`btn btn-sm px-2.5 text-[11px] ${
                        category === "regressions"
                          ? "border-solar-red/60 bg-bea-surface-subtle text-solar-red"
                          : "btn-secondary"
                      }`}
                    >
                      <span>Got Worse ({compareResult.regressions.length})</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setCategory("improvements")}
                      className={`btn btn-sm px-2.5 text-[11px] ${
                        category === "improvements"
                          ? "border-solar-red/60 bg-bea-surface-subtle text-solar-red"
                          : "btn-secondary"
                      }`}
                    >
                      <span>Got Better ({compareResult.improvements.length})</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setCategory("unchanged")}
                      className={`btn btn-sm px-2.5 text-[11px] ${
                        category === "unchanged"
                          ? "border-solar-red/60 bg-bea-surface-subtle text-solar-red"
                          : "btn-secondary"
                      }`}
                    >
                      <span>Same Result ({compareResult.unchanged_count})</span>
                    </button>
                    {subsetTotal > 0 && (
                      <button
                        type="button"
                        onClick={() => setCategory("subset")}
                        className={`btn btn-sm px-2.5 text-[11px] ${
                          category === "subset"
                            ? "border-solar-red/60 bg-bea-surface-subtle text-solar-red"
                            : "btn-secondary"
                        }`}
                      >
                        <span>Only in One Run ({subsetTotal})</span>
                      </button>
                    )}
                  </div>

                  {/* Search + Batch Re-run Got Worse */}
                  <div className="flex items-center gap-2">
                    <div className="relative min-w-0 flex-1">
                      <Search
                        className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-bea-text-secondary"
                        aria-hidden="true"
                      />
                      <input
                        type="text"
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                        placeholder="Search test ID, question, review..."
                        className="input input-sm pr-7 pl-8 text-xs"
                      />
                      {search && (
                        <button
                          type="button"
                          onClick={() => setSearch("")}
                          title="Clear search"
                          aria-label="Clear search"
                          className="btn btn-sm btn-icon btn-ghost absolute top-1/2 right-1 h-6 min-h-0 w-6 -translate-y-1/2"
                        >
                          <X className="size-3.5 shrink-0" aria-hidden="true" />
                        </button>
                      )}
                    </div>

                    {category === "regressions" &&
                      compareResult.regressions.length > 0 &&
                      hasConfig &&
                      onRunCases && (
                        <button
                          type="button"
                          disabled={isEvalRunning}
                          onClick={() =>
                            onRunCases(
                              compareResult.regressions.map((r) => r.case_id)
                            )
                          }
                          title={`Re-run all ${compareResult.regressions.length} tests that got worse`}
                          className="btn btn-sm btn-secondary shrink-0 text-[11px]"
                        >
                          <RotateCcw
                            className="size-3.5 shrink-0 text-solar-red"
                            aria-hidden="true"
                          />
                          <span>Re-run ({compareResult.regressions.length})</span>
                        </button>
                      )}
                  </div>
                </div>

                {/* Master List Items */}
                <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto p-3">
                  {masterEntries.length === 0 ? (
                    <div className="rounded-lg border border-dashed border-bea-border bg-bea-card p-6 text-center text-xs text-bea-text-secondary">
                      {category === "regressions"
                        ? "No tests got worse between these two runs."
                        : category === "improvements"
                        ? "No tests got better between these two runs."
                        : category === "unchanged"
                        ? "No unchanged test cases match your filter."
                        : "No unshared test cases between these runs."}
                    </div>
                  ) : (
                    masterEntries.map(({ diff, category: itemCat }) => {
                      const isSelected = diff.case_id === activeCaseId;
                      return (
                        <button
                          key={`${itemCat}:${diff.case_id}`}
                          type="button"
                          onClick={() => setSelectedCaseId(diff.case_id)}
                          className={`flex w-full cursor-pointer flex-col gap-1 rounded-lg border p-2.5 text-left transition ${
                            isSelected
                              ? "border-solar-red border-l-4 bg-bea-card shadow-xs"
                              : "border-bea-border bg-bea-card hover:border-bea-border-strong"
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex min-w-0 items-center gap-1.5">
                              <span className="truncate font-mono text-xs font-bold text-bea-text-strong">
                                {diff.case_id}
                              </span>
                              {diff.archived && (
                                <span className="tag tag-warning">
                                  <span>Archived</span>
                                </span>
                              )}
                              {itemCat === "only_base" && (
                                <span className="tag tag-neutral">
                                  <span>Before only</span>
                                </span>
                              )}
                              {itemCat === "only_target" && (
                                <span className="tag tag-neutral">
                                  <span>After only</span>
                                </span>
                              )}
                            </div>
                            <span className="shrink-0 font-mono text-[11px] font-semibold">
                              {itemCat === "only_base" ? (
                                <span>
                                  {diff.base_status} ({diff.base_score ?? "—"})
                                </span>
                              ) : itemCat === "only_target" ? (
                                <span>
                                  {diff.target_status} ({diff.target_score ?? "—"})
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1">
                                  <span className="text-bea-text-secondary">
                                    {diff.base_status}
                                  </span>
                                  <span>→</span>
                                  <span
                                    className={
                                      itemCat === "regression"
                                        ? "text-solar-red"
                                        : itemCat === "improvement"
                                        ? "text-bea-teal"
                                        : "text-bea-text-strong"
                                    }
                                  >
                                    {diff.target_status}
                                  </span>
                                </span>
                              )}
                            </span>
                          </div>

                          {diff.first_question && (
                            <div className="line-clamp-1 text-xs font-medium text-bea-text-primary">
                              {diff.first_question}
                            </div>
                          )}

                          {((diff.base_run_statuses?.length || 0) > 1 ||
                            (diff.target_run_statuses?.length || 0) > 1) && (
                            <div className="flex items-center gap-1.5 font-mono text-[10px] text-bea-text-secondary">
                              <RunStabilityDots
                                statuses={diff.base_run_statuses}
                                label="Before repeats"
                              />
                              <span>→</span>
                              <RunStabilityDots
                                statuses={diff.target_run_statuses}
                                label="After repeats"
                              />
                            </div>
                          )}

                          {(diff.target_notes || diff.base_notes) && (
                            <div className="line-clamp-1 text-[11px] text-bea-text-secondary">
                              {diff.target_notes || diff.base_notes}
                            </div>
                          )}
                        </button>
                      );
                    })
                  )}
                </div>
              </div>

              {/* Right Detail: Single Chatbox with Dual Side-by-Side Agent Responses per Turn */}
              <div className="flex min-h-0 flex-col overflow-y-auto bg-bea-card lg:col-span-8">
                {!selectedEntry ? (
                  <div className="flex flex-1 items-center justify-center p-8 text-xs text-bea-text-secondary">
                    Choose a test case on the left to compare the Before and After answers.
                  </div>
                ) : (
                  <div className="space-y-4 p-4 sm:p-5">
                    {/* Case Comparison Header */}
                    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-bea-border pb-3">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-sm font-bold text-bea-text-strong">
                            {activeCaseId}
                          </span>
                          {selectedEntry.diff.archived && (
                            <span className="tag tag-warning">
                              <span>Archived</span>
                            </span>
                          )}
                          {selectedEntry.category !== "only_target" && (
                            <span
                              className={`tag ${getStatusBadgeClass(
                                selectedEntry.diff.base_status
                              )}`}
                            >
                              <span>
                                Before: {selectedEntry.diff.base_status} (
                                {selectedEntry.diff.base_score ?? "—"})
                              </span>
                            </span>
                          )}
                          {selectedEntry.category !== "only_base" &&
                            selectedEntry.category !== "only_target" && (
                              <ArrowRight
                                className="size-3.5 shrink-0 text-bea-text-secondary"
                                aria-hidden="true"
                              />
                            )}
                          {selectedEntry.category !== "only_base" && (
                            <span
                              className={`tag ${getStatusBadgeClass(
                                selectedEntry.diff.target_status
                              )}`}
                            >
                              <span>
                                After: {selectedEntry.diff.target_status} (
                                {selectedEntry.diff.target_score ?? "—"})
                              </span>
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Quick Actions: [Ask Maintainer] [Re-run] [⋮] */}
                      <div className="flex flex-wrap items-center gap-1.5">
                        {onAskReference && (
                          <button
                            type="button"
                            onClick={() =>
                              onAskReference(`@case:${activeCaseId}`)
                            }
                            className="btn btn-sm btn-solar text-[11px]"
                          >
                            <Sparkles
                              className="size-3.5 shrink-0"
                              aria-hidden="true"
                            />
                            <span>Ask Maintainer</span>
                          </button>
                        )}
                        {hasConfig && onRunCases && (
                          <button
                            type="button"
                            disabled={isEvalRunning}
                            onClick={() => onRunCases([activeCaseId])}
                            className="btn btn-sm btn-secondary text-[11px]"
                          >
                            <RotateCcw
                              className="size-3.5 shrink-0 text-solar-red"
                              aria-hidden="true"
                            />
                            <span>Re-run</span>
                          </button>
                        )}
                        <div className="relative" ref={actionsMenuRef}>
                          <button
                            type="button"
                            aria-haspopup="menu"
                            aria-expanded={actionsMenuOpen}
                            onClick={() => setActionsMenuOpen((prev) => !prev)}
                            title={`Open snapshots for ${activeCaseId}`}
                            aria-label={`More actions for ${activeCaseId}`}
                            className={`btn btn-sm btn-icon ${
                              actionsMenuOpen
                                ? "border-solar-red/60 bg-bea-surface-subtle text-solar-red"
                                : "btn-secondary"
                            }`}
                          >
                            <MoreVertical
                              className={`size-3.5 shrink-0 ${
                                actionsMenuOpen ? "" : "text-bea-text-secondary"
                              }`}
                              aria-hidden="true"
                            />
                          </button>

                          {actionsMenuOpen && (
                            <div className="dropdown-menu absolute right-0 z-30 mt-1.5 w-52 p-1.5">
                              {selectedEntry.category !== "only_target" && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setActionsMenuOpen(false);
                                    onJumpToCaseSnapshot(
                                      activeCaseId,
                                      compareResult.base_run.job_id
                                    );
                                  }}
                                  className="dropdown-item text-xs"
                                >
                                  <span className="inline-flex items-center gap-2">
                                    <ExternalLink
                                      className="size-3.5 shrink-0 text-bea-text-secondary"
                                      aria-hidden="true"
                                    />
                                    <span>Open Before Snapshot</span>
                                  </span>
                                </button>
                              )}
                              {selectedEntry.category !== "only_base" && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setActionsMenuOpen(false);
                                    onJumpToCaseSnapshot(
                                      activeCaseId,
                                      compareResult.target_run.job_id
                                    );
                                  }}
                                  className="dropdown-item text-xs"
                                >
                                  <span className="inline-flex items-center gap-2">
                                    <ExternalLink
                                      className="size-3.5 shrink-0 text-bea-text-secondary"
                                      aria-hidden="true"
                                    />
                                    <span>Open After Snapshot</span>
                                  </span>
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Overall Case AI Review Side-by-Side */}
                    {(selectedEntry.diff.base_notes ||
                      selectedEntry.diff.target_notes) && (
                      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                        <div className="space-y-1 rounded-lg border border-bea-border bg-bea-surface-subtle p-3 text-xs">
                          <div className="inline-flex items-center gap-1.5 text-xs font-semibold leading-none text-bea-text-strong">
                            <Scale className="size-3.5 shrink-0 text-bea-text-secondary" aria-hidden="true" />
                            <span>Before · AI Review</span>
                          </div>
                          {selectedEntry.diff.base_notes ? (
                            <EvalMarkdown
                              content={selectedEntry.diff.base_notes}
                              caseNotes
                              compact
                              className="text-xs text-bea-text-primary"
                            />
                          ) : (
                            <div className="text-bea-text-secondary">—</div>
                          )}
                        </div>
                        <div className="space-y-1 rounded-lg border border-bea-border bg-bea-surface-subtle p-3 text-xs">
                          <div className="inline-flex items-center gap-1.5 text-xs font-semibold leading-none text-bea-text-strong">
                            <Scale className="size-3.5 shrink-0 text-bea-text-secondary" aria-hidden="true" />
                            <span>After · AI Review</span>
                          </div>
                          {selectedEntry.diff.target_notes ? (
                            <EvalMarkdown
                              content={selectedEntry.diff.target_notes}
                              caseNotes
                              compact
                              className="text-xs text-bea-text-primary"
                            />
                          ) : (
                            <div className="text-bea-text-secondary">—</div>
                          )}
                        </div>
                      </div>
                    )}

                    {/* Single Shared Chatbox Timeline with Dual Responses per Turn */}
                    {detailLoading ? (
                      <div
                        aria-busy="true"
                        className="space-y-4 rounded-xl border border-bea-border bg-bea-canvas/55 p-3.5 sm:p-4"
                      >
                        <span className="sr-only" role="status">
                          Loading Before &amp; After conversation...
                        </span>
                        <div aria-hidden="true" className="space-y-3">
                          <div className="ml-auto w-2/3 space-y-2 rounded-xl border border-bea-border bg-bea-surface-subtle p-3">
                            <div className="skeleton skeleton-text w-20" />
                            <div className="skeleton skeleton-text w-full" />
                          </div>
                          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                            <div className="space-y-2 rounded-xl border border-bea-border bg-bea-card p-3.5">
                              <div className="flex items-center justify-between">
                                <div className="skeleton skeleton-text w-16" />
                                <div className="skeleton skeleton-text w-14" />
                              </div>
                              <div className="skeleton skeleton-text w-full" />
                              <div className="skeleton skeleton-text w-5/6" />
                              <div className="skeleton skeleton-text w-2/3" />
                            </div>
                            <div className="space-y-2 rounded-xl border border-bea-border bg-bea-card p-3.5">
                              <div className="flex items-center justify-between">
                                <div className="skeleton skeleton-text w-16" />
                                <div className="skeleton skeleton-text w-14" />
                              </div>
                              <div className="skeleton skeleton-text w-full" />
                              <div className="skeleton skeleton-text w-4/5" />
                              <div className="skeleton skeleton-text w-3/4" />
                            </div>
                          </div>
                        </div>
                      </div>
                    ) : detailError ? (
                      <div className="alert alert-danger items-start gap-3 text-xs">
                        <AlertTriangle
                          className="mt-0.5 size-4 shrink-0"
                          aria-hidden="true"
                        />
                        <span className="min-w-0 flex-1">{detailError}</span>
                      </div>
                    ) : combinedTurnNumbers.length === 0 ? (
                      <div className="rounded-lg border border-dashed border-bea-border p-6 text-center text-xs text-bea-text-secondary">
                        No conversation messages recorded for these runs.
                      </div>
                    ) : (
                      <div className="space-y-5 rounded-xl border border-bea-border bg-bea-canvas/55 p-3.5 sm:p-4">
                        {combinedTurnNumbers.map((tNum) => {
                          const bTurn = baseDetail?.turns?.find(
                            (t, idx) => (t.turn || idx + 1) === tNum
                          );
                          const tTurn = targetDetail?.turns?.find(
                            (t, idx) => (t.turn || idx + 1) === tNum
                          );
                          const refTurn = tTurn || bTurn;
                          const question = refTurn?.question || "";
                          const expectation = refTurn
                            ? getTurnExpectation(refTurn)
                            : "";

                          return (
                            <div key={tNum} className="space-y-3">
                              {/* Shared Tier 2 Recessed User Prompt & Expectation Bubbles */}
                              <div className="flex flex-col items-end gap-2">
                                <div
                                  className={`w-full max-w-[min(90%,42rem)] ${RECESSED_BUBBLE_CLASS}`}
                                >
                                  <div className={RECESSED_BUBBLE_HEADER_CLASS}>
                                    <span className={RECESSED_BUBBLE_HEADER_LABEL_CLASS}>
                                      <User
                                        className="size-3.5 shrink-0"
                                        aria-hidden="true"
                                      />
                                      <span className="truncate">User</span>
                                    </span>
                                    <span className="shrink-0 font-mono text-[11px] font-medium text-bea-text-secondary tabular-nums">
                                      Turn {tNum}
                                    </span>
                                  </div>
                                  {question ? (
                                    <div className="whitespace-pre-wrap break-words">
                                      {question}
                                    </div>
                                  ) : (
                                    <p className={RECESSED_BUBBLE_EMPTY_TEXT_CLASS}>
                                      Empty prompt
                                    </p>
                                  )}
                                </div>

                                {expectation && (
                                  <div
                                    className={`w-full max-w-[min(90%,42rem)] ${RECESSED_BUBBLE_CLASS}`}
                                  >
                                    <div className={RECESSED_BUBBLE_HEADER_CLASS}>
                                      <span className={RECESSED_BUBBLE_HEADER_LABEL_CLASS}>
                                        <Target
                                          className="size-3.5 shrink-0"
                                          aria-hidden="true"
                                        />
                                        <span className="truncate">Expected</span>
                                      </span>
                                    </div>
                                    <EvalMarkdown
                                      content={expectation}
                                      compact
                                      className="min-w-0 text-xs font-normal text-bea-text-secondary"
                                    />
                                  </div>
                                )}
                              </div>

                              {/* Two Side-by-Side Agent Response Bubbles */}
                              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                                <AgentChatResponseBubble
                                  label="Before (Run A)"
                                  turn={bTurn}
                                  missing={
                                    selectedEntry.category === "only_target"
                                  }
                                />
                                <AgentChatResponseBubble
                                  label="After (Run B)"
                                  turn={tTurn}
                                  missing={
                                    selectedEntry.category === "only_base"
                                  }
                                />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
