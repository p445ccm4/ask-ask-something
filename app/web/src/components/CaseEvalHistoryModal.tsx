"use client";

import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  ChevronRight,
  History,
  Pin,
  Scale,
  X,
} from "lucide-react";
import { EvalMarkdown } from "@/components/EvalMarkdown";
import { apiUrl } from "@/lib/basePath";
import { formatRelativeTime, formatRunDateTime, formatRunDisplayName } from "@/lib/evalFormat";
import type {
  EnvName,
  EvalCaseHistoryItem,
  EvalCaseHistoryResponse,
} from "@/lib/types";

interface CaseEvalHistoryModalProps {
  open: boolean;
  onClose: () => void;
  projectId: string;
  suiteId: string;
  suiteName?: string;
  activeEnv: EnvName;
  caseId: string;
  selectedJobId?: string;
  onSelectSnapshot: (jobId: string) => void;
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

export function CaseEvalHistoryModal({
  open,
  onClose,
  projectId,
  suiteId,
  suiteName,
  activeEnv,
  caseId,
  selectedJobId = "",
  onSelectSnapshot,
}: CaseEvalHistoryModalProps) {
  const [items, setItems] = useState<EvalCaseHistoryItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !projectId || !suiteId || !caseId) return;
    let active = true;
    setLoading(true);
    setError(null);
    const params = new URLSearchParams({ env: activeEnv, limit: "50" });
    fetch(
      apiUrl(
        `/api/projects/${encodeURIComponent(
          projectId
        )}/eval/suites/${encodeURIComponent(
          suiteId
        )}/cases/${encodeURIComponent(caseId)}/history?${params.toString()}`
      )
    )
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.detail || "Failed to load case eval history");
        }
        return data as EvalCaseHistoryResponse;
      })
      .then((payload) => {
        if (active) setItems(payload.history || []);
      })
      .catch((err) => {
        if (active) {
          setError(err instanceof Error ? err.message : String(err));
          setItems([]);
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [open, projectId, suiteId, activeEnv, caseId]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div onClick={onClose} className="modal-backdrop">
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Run History for ${caseId}`}
        onClick={(e) => e.stopPropagation()}
        className="modal-panel flex max-h-[82vh] w-[95vw] max-w-4xl flex-col overflow-hidden p-0"
      >
        <div className="flex items-center justify-between gap-3 border-b border-bea-border px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <History className="size-4 shrink-0 text-bea-blue" aria-hidden="true" />
            <div className="min-w-0">
              <h3 className="text-section-title truncate">
                Run History —{" "}
                <span className="font-mono">{caseId}</span>
              </h3>
              <p className="hint-text truncate">
                {suiteName || suiteId} ·{" "}
                <span className="uppercase">{activeEnv}</span>
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            title="Close case run history"
            aria-label="Close case run history"
            className="btn btn-sm btn-icon btn-ghost shrink-0"
          >
            <X className="size-4 shrink-0" aria-hidden="true" />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-auto bg-bea-canvas/35 p-5">
          {loading ? (
            <div
              aria-busy="true"
              className="overflow-hidden rounded-xl border border-bea-border bg-bea-card"
            >
              <span className="sr-only" role="status">
                Loading run history for {caseId}...
              </span>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Run</th>
                    <th>Date &amp; Time</th>
                    <th>Status &amp; Score</th>
                    <th>
                      <span className="inline-flex items-center gap-1.5 leading-none">
                        <Scale className="size-3.5 shrink-0" aria-hidden="true" />
                        <span>AI Review</span>
                      </span>
                    </th>
                    <th aria-label="Open snapshot" className="w-10" />
                  </tr>
                </thead>
                <tbody aria-hidden="true">
                  {Array.from({ length: 4 }).map((_, idx) => (
                    <tr key={idx}>
                      <td>
                        <div className="skeleton skeleton-text w-20" />
                      </td>
                      <td>
                        <div className="skeleton skeleton-text w-28" />
                      </td>
                      <td>
                        <div className="skeleton skeleton-text w-24" />
                      </td>
                      <td>
                        <div className="skeleton skeleton-text w-3/4" />
                      </td>
                      <td>
                        <div className="skeleton ml-auto size-4" />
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
          ) : items.length === 0 ? (
            <div className="card border-dashed p-8 text-center text-xs text-bea-text-secondary">
              No test runs recorded for <span className="font-mono">{caseId}</span> yet.
            </div>
          ) : (
            <div className="overflow-hidden rounded-xl border border-bea-border bg-bea-card">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Run</th>
                    <th>Date &amp; Time</th>
                    <th>Status &amp; Score</th>
                    <th>
                      <span className="inline-flex items-center gap-1.5 leading-none">
                        <Scale className="size-3.5 shrink-0" aria-hidden="true" />
                        <span>AI Review</span>
                      </span>
                    </th>
                    <th aria-label="Open snapshot" className="w-10" />
                  </tr>
                </thead>
                <tbody>
                  {items.map((row) => {
                    const isActive = selectedJobId === row.job_id;
                    const st = (row.status || "PENDING").toUpperCase();
                    const runLabel = formatRunDisplayName({
                      name: row.run_name,
                      run_number: row.run_number,
                    });
                    return (
                      <tr
                        key={row.job_id}
                        tabIndex={0}
                        onClick={(e) => {
                          if ((e.target as HTMLElement).closest("a, button")) {
                            return;
                          }
                          onSelectSnapshot(row.job_id);
                          onClose();
                        }}
                        onKeyDown={(e) => {
                          if ((e.target as HTMLElement).closest("a, button")) {
                            return;
                          }
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            onSelectSnapshot(row.job_id);
                            onClose();
                          }
                        }}
                        title={`Load snapshot ${runLabel}`}
                        className={`cursor-pointer transition-colors ${
                          isActive ? "bg-bea-surface-subtle" : ""
                        }`}
                      >
                        <td className="whitespace-nowrap">
                          <div className="flex items-center gap-1.5 text-xs font-bold text-bea-text-strong">
                            {row.pinned && (
                              <Pin className="size-3.5 shrink-0 text-solar-orange" aria-hidden="true" />
                            )}
                            <span>{runLabel}</span>
                          </div>
                          {row.runs_count > 1 && (
                            <div className="mt-0.5 flex items-center gap-2 font-mono text-[11px] text-bea-text-secondary">
                              <span>{row.runs_count}x</span>
                            </div>
                          )}
                        </td>

                        <td className="whitespace-nowrap text-xs">
                          <div className="font-medium text-bea-text-strong">
                            {formatRunDateTime(row.started_at)}
                          </div>
                          <div className="text-[11px] text-bea-text-secondary">
                            {formatRelativeTime(row.started_at)}
                          </div>
                        </td>

                        <td className="whitespace-nowrap">
                          <span className="inline-flex items-center gap-2 text-xs font-semibold tabular-nums">
                            <span
                              className={`size-2 shrink-0 rounded-full ${getStatusDotClass(
                                st
                              )}`}
                            />
                            <span className={getStatusTextClass(st)}>
                              {st}
                            </span>
                            {typeof row.score === "number" && (
                              <span className="font-mono text-bea-text-secondary">
                                ({row.score})
                              </span>
                            )}
                          </span>
                        </td>

                        <td className="max-w-xs text-xs text-bea-text-secondary">
                          {row.notes ? (
                            <EvalMarkdown
                              content={row.notes}
                              caseNotes
                              compact
                              clamped
                              className="text-xs text-bea-text-secondary"
                            />
                          ) : (
                            "—"
                          )}
                        </td>

                        <td className="text-right">
                          <ChevronRight
                            className="inline-block size-4 shrink-0 text-bea-text-secondary"
                            aria-hidden="true"
                          />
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
    </div>
  );
}
