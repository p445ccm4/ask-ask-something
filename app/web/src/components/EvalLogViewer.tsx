"use client";

import React, { useCallback, useMemo, useSyncExternalStore } from "react";
import {
  capLogLines,
  MAX_EVAL_LOG_LINES,
  type EvalLogStore,
} from "@/lib/evalLogStore";
import type { EvalRunRecord } from "@/lib/types";

interface CurrentSessionStreamButtonProps {
  evalLogStore: EvalLogStore;
  isSelected: boolean;
  isEvalRunning: boolean;
  onSelect: () => void;
}

export const CurrentSessionStreamButton = React.memo(
  function CurrentSessionStreamButton({
    evalLogStore,
    isSelected,
    isEvalRunning,
    onSelect,
  }: CurrentSessionStreamButtonProps) {
    const getHasLogs = useCallback(
      () => evalLogStore.getSnapshot().totalCount > 0,
      [evalLogStore]
    );
    const hasLogs = useSyncExternalStore(
      evalLogStore.subscribe,
      getHasLogs,
      getHasLogs
    );

    if (!hasLogs) return null;

    return (
      <button
        type="button"
        onClick={onSelect}
        className={`w-full cursor-pointer rounded-lg border p-2.5 text-left text-xs ${
          isSelected
            ? "border-solar-red bg-bea-card font-bold"
            : "border-bea-border bg-bea-card"
        }`}
      >
        <div className="flex items-center justify-between">
          <span className="text-solar-red">Current Session Stream</span>
          {isEvalRunning && (
            <span className="size-2 animate-pulse rounded-full bg-solar-orange" />
          )}
        </div>
      </button>
    );
  }
);

interface EvalLogViewerProps {
  evalLogStore: EvalLogStore;
  selectedHistoricalRun: {
    run: EvalRunRecord;
    lines: string[];
  } | null;
  loadingRunLogs: boolean;
}

export const EvalLogViewer = React.memo(function EvalLogViewer({
  evalLogStore,
  selectedHistoricalRun,
  loadingRunLogs,
}: EvalLogViewerProps) {
  const subscribeLive = useCallback(
    (listener: () => void) =>
      selectedHistoricalRun ? () => {} : evalLogStore.subscribe(listener),
    [evalLogStore, selectedHistoricalRun]
  );

  const liveSnapshot = useSyncExternalStore(
    subscribeLive,
    evalLogStore.getSnapshot,
    evalLogStore.getSnapshot
  );

  const historicalSnapshot = useMemo(
    () =>
      selectedHistoricalRun
        ? capLogLines(selectedHistoricalRun.lines, MAX_EVAL_LOG_LINES)
        : null,
    [selectedHistoricalRun]
  );

  if (loadingRunLogs) {
    return (
      <div className="py-8 text-center text-neutral-400">
        Loading logs from SQLite DB...
      </div>
    );
  }

  if (selectedHistoricalRun && historicalSnapshot) {
    if (historicalSnapshot.totalCount === 0) {
      return (
        <div className="flex-1 overflow-auto">
          <div className="text-neutral-400">
            No logs recorded for {selectedHistoricalRun.run.job_id}.
          </div>
        </div>
      );
    }

    return (
      <div className="flex-1 overflow-auto">
        {historicalSnapshot.truncatedCount > 0 && (
          <div className="mb-2 rounded border border-neutral-800 bg-neutral-900/90 px-2.5 py-1 text-[10px] text-neutral-400">
            Showing latest {MAX_EVAL_LOG_LINES.toLocaleString()} lines (
            {historicalSnapshot.truncatedCount.toLocaleString()} earlier lines
            omitted)
          </div>
        )}
        {historicalSnapshot.lines.map((ln, idx) => (
          <div
            key={historicalSnapshot.truncatedCount + idx}
            className="whitespace-pre-wrap"
          >
            {ln}
          </div>
        ))}
      </div>
    );
  }

  if (liveSnapshot.totalCount > 0) {
    return (
      <div className="flex-1 overflow-auto">
        {liveSnapshot.truncatedCount > 0 && (
          <div className="mb-2 rounded border border-neutral-800 bg-neutral-900/90 px-2.5 py-1 text-[10px] text-neutral-400">
            Showing latest {MAX_EVAL_LOG_LINES.toLocaleString()} lines (
            {liveSnapshot.truncatedCount.toLocaleString()} earlier lines
            omitted)
          </div>
        )}
        {liveSnapshot.lines.map((ln, idx) => (
          <div
            key={liveSnapshot.truncatedCount + idx}
            className="whitespace-pre-wrap"
          >
            {ln}
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="py-8 text-center text-neutral-400">
      No active eval logs yet. Select a past run on the left or start an Eval
      Run.
    </div>
  );
});
