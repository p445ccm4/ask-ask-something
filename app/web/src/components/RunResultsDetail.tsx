"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Download,
  ExternalLink,
  FileText,
  GitCommitHorizontal,
  History,
  Loader2,
  Scale,
  Search,
  X,
} from "lucide-react";
import { EvalMarkdown } from "@/components/EvalMarkdown";
import { apiUrl } from "@/lib/basePath";
import { sanitizeFilenamePart, triggerTextFileDownload } from "@/lib/caseExport";
import { formatCaseIdsFilterDisplay } from "@/lib/caseSelection";
import { formatRelativeTime, formatRunDateTime, formatRunDisplayName } from "@/lib/evalFormat";
import type {
  EnvName,
  EvalCaseSummary,
  EvalRunRecord,
} from "@/lib/types";

export interface RunResultsDetailProps {
  projectId: string;
  suiteId: string;
  activeEnv: EnvName;
  selectedRun: EvalRunRecord | null;
  isEvalRunning: boolean;
  selectedJobId?: string;
  onLoadInDashboard: (run: EvalRunRecord) => void;
  onJumpToCaseSnapshot: (caseId: string, jobId: string) => void;
}

type ResultStatusFilter = "ALL" | "FAIL" | "PARTIAL" | "PASS";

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

function getScoreToneClass(scorePct?: number): string {
  if (typeof scorePct !== "number") return "text-bea-text-secondary";
  if (scorePct >= 80) return "text-bea-teal";
  if (scorePct >= 50) return "text-solar-orange";
  return "text-solar-red";
}

export function RunResultsDetail({
  projectId,
  suiteId,
  activeEnv,
  selectedRun,
  isEvalRunning,
  selectedJobId = "",
  onLoadInDashboard,
  onJumpToCaseSnapshot,
}: RunResultsDetailProps) {
  const [statusFilter, setStatusFilter] = useState<ResultStatusFilter>("ALL");
  const [search, setSearch] = useState("");
  const [casesLoading, setCasesLoading] = useState(false);
  const [casesError, setCasesError] = useState<string | null>(null);
  const [cases, setCases] = useState<EvalCaseSummary[]>([]);
  const [downloadingLog, setDownloadingLog] = useState(false);
  const [downloadLogError, setDownloadLogError] = useState<string | null>(null);
  const casesCacheRef = useRef<Map<string, EvalCaseSummary[]>>(new Map());

  const activeRun = selectedRun;

  useEffect(() => {
    setDownloadLogError(null);
  }, [activeRun?.job_id]);

  // Fetch structured test case outcomes for the selected historical run
  useEffect(() => {
    if (!activeRun || !projectId || !suiteId) {
      setCases([]);
      setCasesError(null);
      setCasesLoading(false);
      return;
    }

    const cacheKey = `${suiteId}:${activeRun.job_id}`;
    const cached =
      activeRun.status !== "running" ? casesCacheRef.current.get(cacheKey) : undefined;
    if (cached) {
      setCases(cached);
      setCasesError(null);
      setCasesLoading(false);
      return;
    }

    let active = true;
    setCasesLoading(true);
    setCasesError(null);

    const params = new URLSearchParams({
      env: activeEnv,
      job_id: activeRun.job_id,
      limit: "200",
    });

    fetch(
      apiUrl(
        `/api/projects/${encodeURIComponent(
          projectId
        )}/eval/suites/${encodeURIComponent(suiteId)}/cases?${params.toString()}`
      )
    )
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.detail || "Failed to load run results");
        }
        return data as { cases?: EvalCaseSummary[] };
      })
      .then((payload) => {
        if (!active) return;
        const list = payload.cases || [];
        if (activeRun.status !== "running") {
          casesCacheRef.current.set(cacheKey, list);
        }
        setCases(list);
      })
      .catch((err) => {
        if (active) {
          setCasesError(err instanceof Error ? err.message : String(err));
          setCases([]);
        }
      })
      .finally(() => {
        if (active) setCasesLoading(false);
      });

    return () => {
      active = false;
    };
  }, [activeRun, projectId, suiteId, activeEnv]);

  const counts = useMemo(() => {
    let pass = 0;
    let partial = 0;
    let fail = 0;
    for (const c of cases) {
      const st = (c.status || "").toUpperCase();
      if (st === "PASS") pass += 1;
      else if (st === "PARTIAL") partial += 1;
      else if (st === "FAIL") fail += 1;
    }
    return { pass, partial, fail };
  }, [cases]);

  const filteredCases = useMemo(() => {
    const q = search.trim().toLowerCase();
    return cases.filter((c) => {
      if (
        statusFilter !== "ALL" &&
        (c.status || "PENDING").toUpperCase() !== statusFilter
      ) {
        return false;
      }
      if (!q) return true;
      return [c.id, c.first_question || "", c.notes || ""]
        .join(" ")
        .toLowerCase()
        .includes(q);
    });
  }, [cases, statusFilter, search]);

  const handleDownloadDebugLog = async (run: EvalRunRecord) => {
    const runLabel = formatRunDisplayName(run);
    setDownloadingLog(true);
    setDownloadLogError(null);
    try {
      const res = await fetch(
        apiUrl(`/api/eval/jobs/${encodeURIComponent(run.job_id)}`)
      );
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.detail || "Failed to download debug log");
      }
      const lines: string[] = Array.isArray(data.lines) ? data.lines : [];
      if (lines.length === 0) {
        throw new Error(`No debug log recorded for ${runLabel}.`);
      }
      const suiteSlug = sanitizeFilenamePart(suiteId, "test-set");
      const runSlug = sanitizeFilenamePart(runLabel, "run");
      triggerTextFileDownload(
        lines.join("\n"),
        `${suiteSlug}_${runSlug}_debug.log`,
        "text/plain;charset=utf-8"
      );
    } catch (err) {
      setDownloadLogError(err instanceof Error ? err.message : String(err));
    } finally {
      setDownloadingLog(false);
    }
  };

  if (!activeRun) {
    return (
      <div className="col-span-2 flex min-h-0 flex-col items-center justify-center bg-bea-card p-8 text-center">
        <div className="max-w-sm space-y-2">
          <FileText
            className="mx-auto size-8 text-bea-text-secondary/60"
            aria-hidden="true"
          />
          <div className="text-sm font-semibold text-bea-text-strong">
            {isEvalRunning ? "Test Run in Progress" : "No Test Run Selected"}
          </div>
          <p className="text-xs leading-relaxed text-bea-text-secondary">
            {isEvalRunning
              ? "Live progress is streaming in the dashboard. Select a run on the left once available to inspect its structured results."
              : "Select a test run on the left to inspect its score summary and test case outcomes."}
          </p>
        </div>
      </div>
    );
  }

  const summary = activeRun.summary;
  const passCount = summary?.pass_count ?? counts.pass;
  const partialCount = summary?.partial_count ?? counts.partial;
  const failCount = summary?.fail_count ?? counts.fail;
  const evaluatedCases = summary?.evaluated_cases ?? cases.length;
  const scorePct = summary?.score_pct;
  const isLoadedInDashboard = selectedJobId === activeRun.job_id;
  const showDebugLogDownload =
    activeRun.status === "failed" ||
    (!casesLoading && cases.length === 0 && activeRun.status !== "running");

  return (
    <div className="col-span-2 flex min-h-0 flex-col bg-bea-card">
      {/* Run Header */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-bea-border bg-bea-surface-subtle px-4 py-3">
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`size-2 shrink-0 rounded-full ${
                activeRun.status === "completed"
                  ? "bg-bea-emerald"
                  : activeRun.status === "running"
                  ? "animate-pulse bg-solar-orange"
                  : "bg-solar-red"
              }`}
            />
            <span className="text-xs font-bold text-bea-text-strong">
              {formatRunDisplayName(activeRun)}
            </span>
            <span className="tag tag-neutral capitalize">
              <span>{activeRun.status}</span>
            </span>
            {activeRun.runs_requested && activeRun.runs_requested > 1 && (
              <span className="tag tag-neutral font-mono">
                <span>{activeRun.runs_requested}x runs</span>
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-bea-text-secondary">
            <span>
              {formatRunDateTime(activeRun.started_at)} (
              {formatRelativeTime(activeRun.started_at)})
            </span>
            {activeRun.git_sha && (
              <span className="inline-flex items-center gap-1 font-mono">
                <span>·</span>
                <GitCommitHorizontal className="size-3 shrink-0" aria-hidden="true" />
                <span>{activeRun.git_sha}</span>
              </span>
            )}
            {activeRun.case_ids_filter && (() => {
              const filterLabel = formatCaseIdsFilterDisplay(activeRun.case_ids_filter);
              return filterLabel ? (
                <span
                  title={filterLabel}
                  className="max-w-[200px] truncate font-mono"
                >
                  · Filter: {filterLabel}
                </span>
              ) : null;
            })()}
          </div>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {showDebugLogDownload && (
            <button
              type="button"
              disabled={downloadingLog}
              onClick={() => void handleDownloadDebugLog(activeRun)}
              title="Download raw runner log for troubleshooting"
              className="btn btn-sm btn-secondary text-[11px]"
            >
              {downloadingLog ? (
                <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden="true" />
              ) : (
                <Download className="size-3.5 shrink-0" aria-hidden="true" />
              )}
              <span>Download Debug Log</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => onLoadInDashboard(activeRun)}
            className={`btn btn-sm text-[11px] ${
              isLoadedInDashboard
                ? "border-solar-red/60 bg-bea-surface-subtle text-solar-red"
                : "btn-secondary"
            }`}
          >
            <History className="size-3.5 shrink-0" aria-hidden="true" />
            <span>
              {isLoadedInDashboard ? "Viewing in Dashboard" : "Open Run"}
            </span>
          </button>
        </div>
      </div>

      {downloadLogError && (
        <div className="alert alert-warning mx-4 mt-3 items-start gap-3 text-xs">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1">{downloadLogError}</span>
          <button
            type="button"
            onClick={() => setDownloadLogError(null)}
            title="Dismiss warning"
            aria-label="Dismiss warning"
            className="btn btn-sm btn-icon btn-ghost shrink-0"
          >
            <X className="size-3.5 shrink-0" aria-hidden="true" />
          </button>
        </div>
      )}

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {/* Compact KPI Strip */}
          <div className="grid grid-cols-2 gap-2.5 border-b border-bea-border bg-bea-canvas/40 px-4 py-3 sm:grid-cols-4">
            <div className="rounded-lg border border-bea-border bg-bea-card px-3 py-2">
              <div className="text-[10px] font-semibold text-bea-text-secondary uppercase">
                Overall Score
              </div>
              <div
                className={`mt-0.5 font-mono text-lg font-extrabold tabular-nums ${getScoreToneClass(
                  scorePct
                )}`}
              >
                {typeof scorePct === "number" ? `${scorePct}%` : "—"}
              </div>
            </div>

            <div className="rounded-lg border border-bea-border bg-bea-card px-3 py-2">
              <div className="text-[10px] font-semibold text-bea-text-secondary uppercase">
                Passed
              </div>
              <div className="mt-0.5 font-mono text-lg font-extrabold text-bea-teal tabular-nums">
                {passCount}
              </div>
            </div>

            <div className="rounded-lg border border-bea-border bg-bea-card px-3 py-2">
              <div className="text-[10px] font-semibold text-bea-text-secondary uppercase">
                Partial
              </div>
              <div className="mt-0.5 font-mono text-lg font-extrabold text-solar-orange tabular-nums">
                {partialCount}
              </div>
            </div>

            <div className="rounded-lg border border-bea-border bg-bea-card px-3 py-2">
              <div className="text-[10px] font-semibold text-bea-text-secondary uppercase">
                Failed
              </div>
              <div className="mt-0.5 font-mono text-lg font-extrabold text-solar-red tabular-nums">
                {failCount}
              </div>
            </div>
          </div>

          {/* Case Filter Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-bea-border px-4 py-2.5">
            <div className="flex flex-wrap items-center gap-1">
              {(
                [
                  ["ALL", `All (${evaluatedCases})`],
                  ["FAIL", `Failed (${failCount})`],
                  ["PARTIAL", `Partial (${partialCount})`],
                  ["PASS", `Passed (${passCount})`],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setStatusFilter(key)}
                  className={`btn btn-sm px-2.5 text-[11px] ${
                    statusFilter === key
                      ? "border-solar-red/60 bg-bea-surface-subtle text-solar-red"
                      : "btn-secondary"
                  }`}
                >
                  <span>{label}</span>
                </button>
              ))}
            </div>

            <div className="relative w-full sm:w-56">
              <Search
                className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-bea-text-secondary"
                aria-hidden="true"
              />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search test cases..."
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
          </div>

          {/* Test Cases Results List */}
          <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-4">
            {casesLoading ? (
              <div aria-busy="true" className="space-y-2">
                <span className="sr-only" role="status">
                  Loading test case results...
                </span>
                <div aria-hidden="true" className="space-y-2">
                  {Array.from({ length: 4 }).map((_, idx) => (
                    <div
                      key={idx}
                      className="space-y-2 rounded-xl border border-bea-border bg-bea-card p-3"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <div className="skeleton skeleton-circle size-2" />
                          <div className="skeleton skeleton-text w-16" />
                          <div className="skeleton h-5 w-16" />
                        </div>
                        <div className="skeleton skeleton-text w-14" />
                      </div>
                      <div className="skeleton skeleton-text w-4/5" />
                      <div className="skeleton h-12 rounded-lg" />
                    </div>
                  ))}
                </div>
              </div>
            ) : casesError ? (
              <div className="alert alert-danger items-start gap-3 text-xs">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <span className="min-w-0 flex-1">{casesError}</span>
              </div>
            ) : filteredCases.length === 0 ? (
              <div className="rounded-lg border border-dashed border-bea-border p-8 text-center text-xs text-bea-text-secondary">
                {cases.length === 0
                  ? "No test case results recorded for this run."
                  : "No matching test cases."}
              </div>
            ) : (
              filteredCases.map((c) => {
                const st = (c.status || "PENDING").toUpperCase();
                return (
                  <div
                    key={c.id}
                    role="button"
                    tabIndex={0}
                    onClick={(e) => {
                      if ((e.target as HTMLElement).closest("a, button")) return;
                      onJumpToCaseSnapshot(c.id, activeRun.job_id);
                    }}
                    onKeyDown={(e) => {
                      if ((e.target as HTMLElement).closest("a, button")) return;
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onJumpToCaseSnapshot(c.id, activeRun.job_id);
                      }
                    }}
                    className="flex w-full cursor-pointer flex-col gap-1.5 rounded-xl border border-bea-border bg-bea-card p-3 text-left transition hover:border-bea-border-strong hover:bg-bea-surface-subtle/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solar-red"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <span
                          className={`size-2 shrink-0 rounded-full ${getStatusDotClass(
                            st
                          )}`}
                        />
                        <span className="font-mono text-xs font-bold text-bea-text-strong">
                          {c.id}
                        </span>
                        <span className={`tag ${getStatusBadgeClass(st)}`}>
                          <span>
                            {st}
                            {typeof c.score === "number" ? ` · ${c.score}` : ""}
                          </span>
                        </span>
                        {c.archived && (
                          <span className="tag tag-warning">
                            <span>Archived</span>
                          </span>
                        )}
                        {c.runs_count && c.runs_count > 1 && (
                          <span className="font-mono text-[10px] text-bea-text-secondary">
                            {c.run_pass_count ?? 0}/{c.runs_count} pass
                          </span>
                        )}
                      </div>

                      <span className="inline-flex items-center gap-1.5 leading-none text-[11px] font-medium text-bea-text-secondary">
                        <span>Inspect</span>
                        <ExternalLink className="size-3.5 shrink-0" aria-hidden="true" />
                      </span>
                    </div>

                    {c.first_question && (
                      <div
                        title={c.first_question}
                        className="w-full min-w-0 truncate text-xs font-medium text-bea-text-strong"
                      >
                        {c.first_question}
                      </div>
                    )}

                    {c.notes && (
                      <div
                        className={`space-y-1 rounded-lg border border-bea-border border-l-[3px] bg-bea-surface-subtle px-3 py-2 text-xs text-bea-text-secondary ${
                          st === "PASS"
                            ? "border-l-bea-emerald"
                            : st === "PARTIAL"
                            ? "border-l-solar-orange"
                            : st === "FAIL"
                            ? "border-l-solar-red"
                            : "border-l-bea-border-strong"
                        }`}
                      >
                        <div className="inline-flex items-center gap-1.5 text-xs font-semibold leading-none text-bea-text-strong">
                          <Scale className="size-3.5 shrink-0 text-bea-text-secondary" aria-hidden="true" />
                          <span>AI Review</span>
                        </div>
                        <EvalMarkdown
                          content={c.notes}
                          caseNotes
                          compact
                          className="min-w-0 text-xs text-bea-text-secondary"
                        />
                      </div>
                    )}
                  </div>
                );
              })
            )}

            {activeRun.endpoint && (
              <div className="flex items-center gap-1.5 pt-2 text-[11px] text-bea-text-secondary">
                <FileText className="size-3 shrink-0" aria-hidden="true" />
                <span className="truncate font-mono">
                  Endpoint: {activeRun.endpoint}
                </span>
              </div>
            )}
          </div>
        </div>
    </div>
  );
}
