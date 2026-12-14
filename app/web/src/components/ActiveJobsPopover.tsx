"use client";

import React, { useEffect, useRef, useState } from "react";
import { ChevronDown, Eye, Square } from "lucide-react";
import { formatCaseIdsFilterDisplay } from "@/lib/caseSelection";
import { formatRelativeTime, formatRunDisplayName } from "@/lib/evalFormat";
import type { EvalJobMeta } from "@/lib/types";

interface ActiveJobsPopoverProps {
  activeJobs: EvalJobMeta[];
  selectedJobId?: string;
  onWatchJob: (jobId: string) => void;
  onCancelJob: (jobId: string) => void;
  buttonSize?: "sm" | "md";
}

export const ActiveJobsPopover = React.memo(function ActiveJobsPopover({
  activeJobs,
  selectedJobId = "",
  onWatchJob,
  onCancelJob,
  buttonSize = "sm",
}: ActiveJobsPopoverProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (activeJobs.length === 0 && open) {
      setOpen(false);
    }
  }, [activeJobs.length, open]);

  useEffect(() => {
    if (!open) return;
    const onDocMouseDown = (e: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDocMouseDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onDocMouseDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  if (activeJobs.length === 0) return null;

  return (
    <div className="relative" ref={containerRef}>
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={`${activeJobs.length} active eval ${
          activeJobs.length === 1 ? "run" : "runs"
        } on this suite`}
        className={`btn ${buttonSize === "sm" ? "btn-sm px-2.5 text-xs" : "px-3 text-xs"} gap-1.5 ${
          open
            ? "btn-primary"
            : "border-solar-orange/45 bg-solar-orange/10 text-bea-text-strong hover:border-solar-orange"
        }`}
      >
        <span className="relative flex size-2 shrink-0">
          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-solar-orange opacity-75" />
          <span className="relative inline-flex size-2 rounded-full bg-solar-orange" />
        </span>
        <span className="font-mono font-bold tabular-nums">
          {activeJobs.length} running
        </span>
        <ChevronDown
          className={`size-3.5 shrink-0 transition-transform ${
            open ? "rotate-180" : ""
          }`}
          aria-hidden="true"
        />
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Active suite eval jobs"
          className="dropdown-menu absolute right-0 z-40 mt-1.5 w-88 max-w-[92vw] p-2"
        >
          <div className="mb-1.5 flex items-center justify-between px-1 text-[11px] font-bold tracking-wide text-bea-text-secondary uppercase">
            <span>Active Runs ({activeJobs.length})</span>
            <span>Click Watch to join SSE</span>
          </div>

          <div className="max-h-72 space-y-1.5 overflow-y-auto">
            {activeJobs.map((job) => {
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
                        <span className="tag tag-brand py-0 text-[10px]">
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
                      {job.case_ids_filter && (() => {
                        const filterLabel = formatCaseIdsFilterDisplay(job.case_ids_filter);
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
                          setOpen(false);
                          onWatchJob(job.job_id);
                        }}
                        className="btn btn-sm btn-secondary"
                      >
                        <Eye className="size-3.5 shrink-0" aria-hidden="true" />
                        <span>Watch</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onCancelJob(job.job_id)}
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
      )}
    </div>
  );
});
