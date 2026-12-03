"use client";

import React, { useMemo } from "react";
import { computeDiffLines } from "@/lib/intralineDiff";

interface DiffViewerProps {
  diff: string;
  emptyMessage?: string;
  maxHeightClass?: string;
}

export function DiffViewer({
  diff,
  emptyMessage = "No uncommitted code changes in this service directory.",
  maxHeightClass = "max-h-[420px]",
}: DiffViewerProps) {
  const computedLines = useMemo(() => computeDiffLines(diff), [diff]);

  if (!diff.trim()) {
    return (
      <div className="rounded-xl border border-bea-border bg-bea-canvas/70 p-4 text-xs text-bea-text-secondary">
        {emptyMessage}
      </div>
    );
  }

  return (
    <div
      className={`overflow-auto rounded-xl border border-bea-border bg-bea-card font-mono text-xs leading-5 ${maxHeightClass}`}
    >
      <div className="min-w-full w-fit">
        {computedLines.map((line, idx) => {
          let rowCls = "text-bea-text-primary";
          if (line.kind === "meta") {
            rowCls = "bg-bea-canvas text-bea-text-strong font-semibold";
          } else if (line.kind === "hunk") {
            rowCls = "bg-bea-blue/10 text-bea-blue font-medium";
          } else if (line.kind === "header") {
            rowCls = "text-bea-text-secondary font-medium";
          } else if (line.kind === "add") {
            rowCls = "bg-bea-emerald/12 text-bea-text-strong";
          } else if (line.kind === "del") {
            rowCls = "bg-bea-coral/20 text-bea-text-strong";
          }

          const highlightCls =
            line.kind === "add"
              ? "rounded-none bg-bea-emerald/35 text-bea-text-strong"
              : line.kind === "del"
              ? "rounded-none bg-bea-coral/50 text-bea-text-strong"
              : "";

          const prefixCls =
            line.kind === "add"
              ? "text-bea-teal font-semibold select-none"
              : line.kind === "del"
              ? "text-solar-red font-semibold select-none"
              : "";

          return (
            <div key={idx} className={`whitespace-pre px-3 py-0.5 ${rowCls}`}>
              {line.prefix && <span className={prefixCls}>{line.prefix}</span>}
              {line.segments.length === 0
                ? !line.prefix
                  ? " "
                  : ""
                : line.segments.map((seg, sIdx) =>
                    seg.changed && highlightCls ? (
                      <span key={sIdx} className={highlightCls}>
                        {seg.text}
                      </span>
                    ) : (
                      <React.Fragment key={sIdx}>{seg.text}</React.Fragment>
                    )
                  )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
