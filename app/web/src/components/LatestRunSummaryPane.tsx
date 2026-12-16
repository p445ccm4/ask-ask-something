"use client";

import React, { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowUpRight,
  Layers,
  Search,
} from "lucide-react";
import { apiUrl } from "@/lib/basePath";
import { formatRelativeTime, formatRunDateTime, formatRunDisplayName } from "@/lib/evalFormat";
import type {
  EnvName,
  EvalCaseSummary,
  EvalOverview,
  EvalSummaryStats,
} from "@/lib/types";

interface LatestRunSummaryPaneProps {
  projectId: string;
  suiteId: string;
  activeEnv: EnvName;
  overviewSummary?: EvalSummaryStats | null;
  selectedJobId?: string;
  overviewVersion: number;
  onJumpToCase: (caseId: string, jobId: string) => void;
  onLoadLatestInDashboard: () => void;
}

function getStatusDotClass(status?: string): string {
  const s = (status || "PENDING").toUpperCase();
  if (s === "PASS") return "bg-bea-emerald";
  if (s === "PARTIAL") return "bg-solar-orange";
  if (s === "FAIL") return "bg-solar-red";
  return "bg-bea-border-strong";
}

function getStatusTextClass(status?: string): string {
  const s = (status || "PENDING").toUpperCase();
  if (s === "PASS") return "text-bea-teal";
  if (s === "PARTIAL") return "text-solar-orange";
  if (s === "FAIL") return "text-solar-red";
  return "text-bea-text-secondary";
}

export const LatestRunSummaryPane = React.memo(function LatestRunSummaryPane({
  projectId,
  suiteId,
  activeEnv,
  overviewSummary,
  selectedJobId = "",
  overviewVersion,
  onJumpToCase,
  onLoadLatestInDashboard,
}: LatestRunSummaryPaneProps) {
  const [cases, setCases] = useState<EvalCaseSummary[]>([]);
  const [summary, setSummary] = useState<EvalSummaryStats | null>(
    !selectedJobId ? overviewSummary ?? null : null
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");

  useEffect(() => {
    if (!projectId || !suiteId) return;
    let active = true;
    setLoading(true);
    setError(null);

    const casesParams = new URLSearchParams({
      env: activeEnv,
      limit: "1000",
      offset: "0",
    });
    const casesReq = fetch(
      apiUrl(
        `/api/projects/${encodeURIComponent(
          projectId
        )}/eval/suites/${encodeURIComponent(suiteId)}/cases?${casesParams.toString()}`
      )
    ).then(async (res) => {
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.detail || "Failed to load latest case results");
      }
      return (data.cases || []) as EvalCaseSummary[];
    });

    const summaryReq = selectedJobId
      ? fetch(
          apiUrl(
            `/api/projects/${encodeURIComponent(
              projectId
            )}/eval/overview?${new URLSearchParams({
              env: activeEnv,
              suite_id: suiteId,
            }).toString()}`
          )
        ).then(async (res) => {
          if (!res.ok) return null;
          const data = (await res.json()) as EvalOverview;
          return data.summary || null;
        })
      : Promise.resolve(overviewSummary ?? null);

    Promise.all([casesReq, summaryReq])
      .then(([loadedCases, loadedSummary]) => {
        if (!active) return;
        setCases(loadedCases);
        setSummary(loadedSummary);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : String(err));
        setCases([]);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [projectId, suiteId, activeEnv, selectedJobId, overviewSummary, overviewVersion]);

  const filteredCases = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return cases;
    return cases.filter((c) => {
      const runLabel = formatRunDisplayName({
        name: c.run_name,
        run_number: c.run_number,
      });
      return (
        c.id.toLowerCase().includes(q) ||
        runLabel.toLowerCase().includes(q) ||
        (c.status || "").toLowerCase().includes(q) ||
        (c.first_question || "").toLowerCase().includes(q)
      );
    });
  }, [cases, search]);

  const passCount = summary?.pass_count ?? 0;
  const partialCount = summary?.partial_count ?? 0;
  const failCount = summary?.fail_count ?? 0;
  const totalCases = summary?.total_cases ?? cases.length;
  const evaluatedCases = summary?.evaluated_cases ?? 0;
  const scorePct = summary?.score_pct ?? 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-bea-canvas/40">
      {/* Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-bea-border bg-bea-surface-subtle px-4 py-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Layers className="size-4 shrink-0 text-solar-red" aria-hidden="true" />
            <span className="text-xs font-bold text-bea-text-strong">
              Latest Results (All Runs)
            </span>
            <span className="font-mono text-xs font-extrabold text-bea-text-strong tabular-nums">
              {evaluatedCases > 0 ? `${scorePct}%` : "—"}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] tabular-nums">
            <span className="text-bea-teal">{passCount} PASS</span>
            <span className="text-solar-orange">{partialCount} PARTIAL</span>
            <span className="text-solar-red">{failCount} FAIL</span>
            <span className="text-bea-text-secondary">
              · {evaluatedCases}/{totalCases} eval
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <div className="relative">
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-bea-text-secondary"
              aria-hidden="true"
            />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter case or run..."
              aria-label="Filter latest results"
              className="input input-sm w-44 pl-8 text-[11px]"
            />
          </div>

          <button
            type="button"
            onClick={onLoadLatestInDashboard}
            className="btn btn-sm btn-primary"
          >
            <span>Load in Dashboard</span>
          </button>
        </div>
      </div>

      {/* Table Body */}
      <div className="min-h-0 flex-1 overflow-auto p-4">
        {loading ? (
          <div
            aria-busy="true"
            className="overflow-hidden rounded-xl border border-bea-border bg-bea-card"
          >
            <span className="sr-only" role="status">
              Loading merged latest results...
            </span>
            <table className="data-table">
              <thead>
                <tr>
                  <th>Case ID</th>
                  <th>Status &amp; Score</th>
                  <th>Source Run</th>
                  <th>Updated</th>
                </tr>
              </thead>
              <tbody aria-hidden="true">
                {Array.from({ length: 4 }).map((_, idx) => (
                  <tr key={idx}>
                    <td>
                      <div className="skeleton skeleton-text w-20" />
                    </td>
                    <td>
                      <div className="skeleton skeleton-text w-24" />
                    </td>
                    <td>
                      <div className="skeleton skeleton-text w-28" />
                    </td>
                    <td>
                      <div className="skeleton skeleton-text w-20" />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : error ? (
          <div className="alert alert-danger items-start gap-3 text-xs">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <span className="min-w-0 flex-1">{error}</span>
          </div>
        ) : filteredCases.length === 0 ? (
          <div className="card border-dashed p-6 text-center text-xs text-bea-text-secondary">
            {cases.length === 0
              ? "No test cases found in this suite."
              : "No cases match the current filter."}
          </div>
        ) : (
          <div className="overflow-hidden rounded-xl border border-bea-border bg-bea-card">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Case ID</th>
                  <th>Status &amp; Score</th>
                  <th>Source Run</th>
                  <th>Updated</th>
                </tr>
              </thead>
              <tbody>
                {filteredCases.map((c) => {
                  const st = (c.status || "PENDING").toUpperCase();
                  const runLabel = formatRunDisplayName({
                    name: c.run_name,
                    run_number: c.run_number,
                  });
                  return (
                    <tr key={c.id}>
                      <td className="whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => onJumpToCase(c.id, "")}
                          title={`Inspect ${c.id} in Latest dashboard`}
                          className="link font-mono text-xs font-bold"
                        >
                          <span>{c.id}</span>
                        </button>
                      </td>
                      <td className="whitespace-nowrap">
                        <span className="inline-flex items-center gap-1.5 text-xs font-semibold tabular-nums">
                          <span
                            className={`size-2 shrink-0 rounded-full ${getStatusDotClass(
                              st
                            )}`}
                          />
                          <span className={getStatusTextClass(st)}>{st}</span>
                          {typeof c.score === "number" && (
                            <span className="font-mono text-bea-text-secondary">
                              ({c.score})
                            </span>
                          )}
                        </span>
                      </td>
                      <td className="whitespace-nowrap">
                        {c.job_id ? (
                          <button
                            type="button"
                            onClick={() => onJumpToCase(c.id, c.job_id!)}
                            title={`Open ${c.id} inside ${runLabel}`}
                            className="link text-[11px] font-medium"
                          >
                            <span>{runLabel}</span>
                            <ArrowUpRight className="size-3.5 shrink-0" aria-hidden="true" />
                          </button>
                        ) : (
                          <span className="text-[11px] text-bea-text-secondary">—</span>
                        )}
                      </td>
                      <td
                        className="whitespace-nowrap text-[11px] text-bea-text-secondary"
                        title={c.updated_at ? formatRunDateTime(c.updated_at) : undefined}
                      >
                        {c.updated_at ? formatRelativeTime(c.updated_at) : "Never"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
});
