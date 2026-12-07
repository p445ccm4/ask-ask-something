"use client";

import React, { useEffect, useState, useSyncExternalStore } from "react";
import {
  Activity,
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  History,
  Square,
  Terminal,
  User,
  X,
  XCircle,
} from "lucide-react";
import type { EvalRunStore } from "@/lib/evalRunStore";

interface LiveRunBannerProps {
  evalRunStore: EvalRunStore;
  resolvedSuiteId: string;
  selectedJobId?: string;
  viewPriorDuringRun: boolean;
  onToggleViewPrior: () => void;
  onReturnToLatest?: () => void;
  liveDrawerOpen: boolean;
  onToggleLiveDrawer: () => void;
  onCancelRun?: (jobId: string) => void;
  onOpenHistoryModal?: () => void;
}

function formatDuration(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  if (hrs > 0) {
    return `${hrs}:${pad(mins)}:${pad(secs)}`;
  }
  return `${pad(mins)}:${pad(secs)}`;
}

export const LiveRunBanner = React.memo(function LiveRunBanner({
  evalRunStore,
  resolvedSuiteId,
  selectedJobId,
  viewPriorDuringRun,
  onToggleViewPrior,
  onReturnToLatest,
  liveDrawerOpen,
  onToggleLiveDrawer,
  onCancelRun,
  onOpenHistoryModal,
}: LiveRunBannerProps) {
  const snap = useSyncExternalStore(
    evalRunStore.subscribe,
    evalRunStore.getSnapshot,
    evalRunStore.getSnapshot
  );

  const [nowSec, setNowSec] = useState(() => Date.now() / 1000);
  const isRunning = snap.status === "running";

  useEffect(() => {
    if (!isRunning) return;
    setNowSec(Date.now() / 1000);
    const id = setInterval(() => {
      setNowSec(Date.now() / 1000);
    }, 1000);
    return () => clearInterval(id);
  }, [isRunning]);

  if (snap.status === "idle") return null;
  if (!isRunning && snap.bannerDismissed) return null;
  if (snap.suiteId && resolvedSuiteId && snap.suiteId !== resolvedSuiteId) {
    return null;
  }

  const totalIters = Math.max(
    snap.totalIterations || 0,
    (snap.totalCases || 0) * Math.max(1, snap.runsRequested || 1)
  );
  const completedIters = Math.min(
    totalIters > 0 ? totalIters : Number.MAX_SAFE_INTEGER,
    snap.completedIterations || snap.summary?.evaluated_cases || 0
  );
  const pct =
    totalIters > 0
      ? Math.min(100, Math.round((completedIters / totalIters) * 100))
      : isRunning
      ? 0
      : 100;

  const activeWorkers = Object.keys(snap.caseProgressByKey).length;
  const elapsedSec = snap.startedAt
    ? (isRunning ? nowSec : snap.finishedAt || nowSec) - snap.startedAt
    : 0;

  const isMultiRun = snap.runsRequested > 1;
  const toneBorder = isRunning
    ? "border-solar-orange/40 bg-solar-orange/10"
    : snap.status === "completed"
    ? "border-bea-emerald/40 bg-bea-emerald/10"
    : snap.status === "cancelled"
    ? "border-bea-border bg-bea-surface-subtle"
    : "border-solar-red/40 bg-solar-red/10";

  return (
    <div
      role="status"
      aria-live="polite"
      className={`shrink-0 border-b px-5 py-2 text-xs transition-colors ${toneBorder}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        {/* Left: Status + Job Meta + Progress Bar */}
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1.5">
          <div className="flex items-center gap-2 font-semibold text-bea-text-strong">
            {isRunning ? (
              <span className="relative flex size-2.5 shrink-0">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-solar-orange opacity-75" />
                <span className="relative inline-flex size-2.5 rounded-full bg-solar-red" />
              </span>
            ) : snap.status === "completed" ? (
              <CheckCircle2
                className="size-4 shrink-0 text-bea-emerald"
                aria-hidden="true"
              />
            ) : snap.status === "cancelled" ? (
              <Square
                className="size-3.5 shrink-0 text-bea-text-secondary"
                aria-hidden="true"
              />
            ) : (
              <XCircle
                className="size-4 shrink-0 text-solar-red"
                aria-hidden="true"
              />
            )}
            <span>
              {isRunning
                ? "Live Eval Run"
                : snap.status === "completed"
                ? "Eval Run Completed"
                : snap.status === "cancelled"
                ? "Eval Run Cancelled"
                : "Eval Run Failed"}
            </span>
          </div>

          {snap.jobId && (
            <span className="rounded border border-bea-border bg-bea-card px-1.5 py-0.5 font-mono text-[11px] font-semibold text-bea-text-strong">
              {snap.jobId}
            </span>
          )}

          {snap.triggeredBy && (
            <span
              title={`Triggered by ${snap.triggeredBy}`}
              className="inline-flex items-center gap-1 rounded border border-bea-border bg-bea-card px-1.5 py-0.5 text-[11px] font-medium text-bea-text-secondary"
            >
              <User className="size-3 shrink-0" aria-hidden="true" />
              <span>{snap.triggeredBy}</span>
            </span>
          )}

          {isMultiRun && (
            <span className="tag tag-neutral py-0 font-mono text-[10px]">
              {snap.runsRequested}x runs
            </span>
          )}

          {snap.caseIdsFilter && (
            <span
              title={`Target filter: ${snap.caseIdsFilter}`}
              className="max-w-[180px] truncate font-mono text-[11px] text-bea-text-secondary"
            >
              [{snap.caseIdsFilter}]
            </span>
          )}

          {/* Progress meter */}
          <div className="flex min-w-[180px] items-center gap-2">
            <div className="h-2 w-28 overflow-hidden rounded-full bg-bea-border/80 sm:w-36">
              <div
                className={`h-full rounded-full transition-all duration-200 ${
                  isRunning
                    ? "bg-solar-orange"
                    : snap.status === "completed"
                    ? "bg-bea-emerald"
                    : snap.status === "cancelled"
                    ? "bg-bea-text-secondary"
                    : "bg-solar-red"
                }`}
                style={{ width: `${pct}%` }}
              />
            </div>
            <span className="font-mono text-[11px] font-bold text-bea-text-strong tabular-nums">
              {totalIters > 0
                ? `${completedIters}/${totalIters} (${pct}%)`
                : isRunning
                ? "Starting..."
                : "Done"}
            </span>
          </div>

          {isRunning && activeWorkers > 0 && (
            <span className="inline-flex items-center gap-1 font-mono text-[11px] text-bea-text-secondary tabular-nums">
              <Activity
                className="size-3 shrink-0 text-solar-orange"
                aria-hidden="true"
              />
              <span>{activeWorkers} active</span>
            </span>
          )}

          {snap.startedAt && (
            <span className="font-mono text-[11px] text-bea-text-secondary tabular-nums">
              {formatDuration(elapsedSec)}
            </span>
          )}

          {snap.summary && snap.summary.evaluated_cases > 0 && (
            <span className="inline-flex items-center gap-2 font-mono text-[11px] font-semibold tabular-nums">
              <span className="text-bea-teal">
                {snap.summary.pass_count}P
              </span>
              {snap.summary.partial_count > 0 && (
                <span className="text-solar-orange">
                  {snap.summary.partial_count}Pt
                </span>
              )}
              {snap.summary.fail_count > 0 && (
                <span className="text-solar-red">
                  {snap.summary.fail_count}F
                </span>
              )}
              <span className="text-bea-text-strong">
                · {snap.summary.score_pct}%
              </span>
            </span>
          )}
        </div>

        {/* Right: Controls */}
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {selectedJobId && onReturnToLatest && (
            <button
              type="button"
              onClick={onReturnToLatest}
              title="Return to merged Latest Results across all runs"
              className="btn btn-sm btn-secondary"
            >
              <ArrowLeft className="size-3.5 shrink-0" aria-hidden="true" />
              <span>Return to Latest</span>
            </button>
          )}

          {isRunning && !selectedJobId && (
            <button
              type="button"
              onClick={onToggleViewPrior}
              title={
                viewPriorDuringRun
                  ? "Return dashboard to the live streaming run"
                  : "Temporarily view the last completed run while this job continues"
              }
              className={`btn btn-sm ${
                viewPriorDuringRun ? "btn-primary" : "btn-secondary"
              }`}
            >
              <History className="size-3.5 shrink-0" aria-hidden="true" />
              <span>
                {viewPriorDuringRun ? "Back to Live Run" : "View Prior Latest"}
              </span>
            </button>
          )}

          <button
            type="button"
            onClick={onToggleLiveDrawer}
            aria-expanded={liveDrawerOpen}
            className={`btn btn-sm ${
              liveDrawerOpen ? "btn-primary" : "btn-secondary"
            }`}
          >
            <Terminal className="size-3.5 shrink-0" aria-hidden="true" />
            <span>Live Logs</span>
            {liveDrawerOpen ? (
              <ChevronUp className="size-3.5 shrink-0" aria-hidden="true" />
            ) : (
              <ChevronDown className="size-3.5 shrink-0" aria-hidden="true" />
            )}
          </button>

          {!isRunning && onOpenHistoryModal && (
            <button
              type="button"
              onClick={onOpenHistoryModal}
              className="btn btn-sm btn-secondary"
            >
              <History className="size-3.5 shrink-0" aria-hidden="true" />
              <span>Run History</span>
            </button>
          )}

          {isRunning && snap.jobId && onCancelRun && (
            <button
              type="button"
              onClick={() => onCancelRun(snap.jobId!)}
              className="btn btn-sm btn-secondary text-solar-red hover:border-solar-red/50"
            >
              <Square className="size-3 shrink-0" aria-hidden="true" />
              <span>Cancel</span>
            </button>
          )}

          {!isRunning && (
            <button
              type="button"
              onClick={() => evalRunStore.dismissBanner()}
              title="Dismiss run banner"
              aria-label="Dismiss run banner"
              className="btn btn-sm btn-icon btn-ghost"
            >
              <X className="size-3.5 shrink-0" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
});
