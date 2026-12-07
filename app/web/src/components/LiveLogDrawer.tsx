"use client";

import React, { useState } from "react";
import { Check, Copy, Maximize2, Terminal, X } from "lucide-react";
import type { EvalLogStore } from "@/lib/evalLogStore";
import { EvalLogViewer } from "./EvalLogViewer";

interface LiveLogDrawerProps {
  open: boolean;
  evalLogStore: EvalLogStore;
  isEvalRunning: boolean;
  jobId?: string | null;
  onClose: () => void;
  onOpenFullHistory: () => void;
}

export const LiveLogDrawer = React.memo(function LiveLogDrawer({
  open,
  evalLogStore,
  isEvalRunning,
  jobId,
  onClose,
  onOpenFullHistory,
}: LiveLogDrawerProps) {
  const [copied, setCopied] = useState(false);

  if (!open) return null;

  const handleCopyLogs = async () => {
    const snap = evalLogStore.getSnapshot();
    const text = snap.lines.join("\n");
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div className="flex shrink-0 flex-col border-b border-bea-border bg-[#111317] text-[#F3F4F6]">
      <div className="flex items-center justify-between gap-2 border-b border-[#2B303B] bg-[#1A1D24] px-4 py-1.5 text-xs">
        <div className="flex items-center gap-2">
          <Terminal
            className="size-3.5 shrink-0 text-solar-orange"
            aria-hidden="true"
          />
          <span className="font-semibold text-[#F3F4F6]">Live Runner Logs</span>
          {jobId && (
            <span className="rounded bg-[#2B303B] px-1.5 py-0.5 font-mono text-[10px] text-[#D1D5DB]">
              {jobId}
            </span>
          )}
          {isEvalRunning && (
            <span className="inline-flex items-center gap-1 rounded-full bg-solar-orange/20 px-2 py-0.5 text-[10px] font-semibold text-solar-orange">
              <span className="size-1.5 animate-pulse rounded-full bg-solar-orange" />
              <span>Streaming</span>
            </span>
          )}
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => void handleCopyLogs()}
            title="Copy visible log lines"
            className="inline-flex h-6 items-center gap-1 rounded px-2 text-[11px] font-medium text-[#D1D5DB] transition hover:bg-[#2B303B] hover:text-white"
          >
            {copied ? (
              <Check
                className="size-3 shrink-0 text-bea-emerald"
                aria-hidden="true"
              />
            ) : (
              <Copy className="size-3 shrink-0" aria-hidden="true" />
            )}
            <span>{copied ? "Copied" : "Copy"}</span>
          </button>

          <button
            type="button"
            onClick={onOpenFullHistory}
            title="Open full Run History & Logs modal"
            className="inline-flex h-6 items-center gap-1 rounded px-2 text-[11px] font-medium text-[#D1D5DB] transition hover:bg-[#2B303B] hover:text-white"
          >
            <Maximize2 className="size-3 shrink-0" aria-hidden="true" />
            <span>History Modal</span>
          </button>

          <button
            type="button"
            onClick={onClose}
            title="Collapse Live Logs drawer"
            aria-label="Collapse Live Logs drawer"
            className="inline-flex h-6 w-6 items-center justify-center rounded text-[#9CA3AF] transition hover:bg-[#2B303B] hover:text-white"
          >
            <X className="size-3.5 shrink-0" aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="log-panel flex h-52 flex-col overflow-hidden px-4 py-2 font-mono text-[11px] leading-5">
        <EvalLogViewer
          evalLogStore={evalLogStore}
          selectedHistoricalRun={null}
          loadingRunLogs={false}
        />
      </div>
    </div>
  );
});
