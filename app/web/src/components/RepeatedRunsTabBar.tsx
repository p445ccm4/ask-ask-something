"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  getTabRailScrollEdges,
  resolveTabRailWheelScroll,
} from "@ag-workbench/utils/sessionTabInteractions";
import type { EvalCaseIteration } from "@/lib/types";

export interface RepeatedRunsTabBarProps {
  iterations: EvalCaseIteration[];
  activeRunIndex: number;
  onSelectRun: (runIndex: number) => void;
  clearLeftEdgeTab?: boolean;
}

function getIterationDotClass(status?: string): string {
  const s = (status || "PENDING").toUpperCase();
  if (s === "PASS") return "bg-bea-emerald";
  if (s === "PARTIAL") return "bg-solar-orange";
  if (s === "FAIL") return "bg-solar-red";
  return "bg-bea-border-strong";
}

function getLiveStageLabel(it: EvalCaseIteration): string | null {
  const status = (it.eval_review?.status || "PENDING").toUpperCase();
  if (!it.live_stage || status !== "PENDING") return null;
  if (it.live_stage === "running_turn") {
    return it.total_turns
      ? `T${it.current_turn || 1}/${it.total_turns}`
      : `T${it.current_turn || 1}`;
  }
  if (it.live_stage === "judging") return "Judging";
  return "Live";
}

export const RepeatedRunsTabBar = React.memo(function RepeatedRunsTabBar({
  iterations,
  activeRunIndex,
  onSelectRun,
  clearLeftEdgeTab = true,
}: RepeatedRunsTabBarProps) {
  const railRef = useRef<HTMLDivElement | null>(null);
  const tabRefs = useRef<Map<number, HTMLButtonElement>>(new Map());
  const prevActiveRunRef = useRef<number>(activeRunIndex);

  const [scrollEdges, setScrollEdges] = useState({
    canScrollLeft: false,
    canScrollRight: false,
  });

  const syncScrollEdges = useCallback(() => {
    const rail = railRef.current;
    if (!rail) return;
    const next = getTabRailScrollEdges(rail);
    setScrollEdges((prev) =>
      prev.canScrollLeft === next.canScrollLeft &&
      prev.canScrollRight === next.canScrollRight
        ? prev
        : next
    );
  }, []);

  const hasMultiple = iterations.length > 1;

  useEffect(() => {
    if (!hasMultiple) return;
    const rail = railRef.current;
    if (!rail) return;

    const handleWheel = (e: WheelEvent) => {
      const { deltaLeft, shouldPreventDefault } = resolveTabRailWheelScroll(
        e,
        rail
      );
      if (!shouldPreventDefault) return;
      e.preventDefault();
      rail.scrollLeft += deltaLeft;
      syncScrollEdges();
    };

    rail.addEventListener("wheel", handleWheel, { passive: false });
    rail.addEventListener("scroll", syncScrollEdges, { passive: true });

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(() => syncScrollEdges());
      ro.observe(rail);
    }
    window.addEventListener("resize", syncScrollEdges);

    return () => {
      rail.removeEventListener("wheel", handleWheel);
      rail.removeEventListener("scroll", syncScrollEdges);
      ro?.disconnect();
      window.removeEventListener("resize", syncScrollEdges);
    };
  }, [hasMultiple, syncScrollEdges]);

  useEffect(() => {
    if (!hasMultiple) return;
    const rafId = requestAnimationFrame(syncScrollEdges);
    return () => cancelAnimationFrame(rafId);
  }, [hasMultiple, iterations, syncScrollEdges]);

  useEffect(() => {
    if (activeRunIndex !== prevActiveRunRef.current) {
      const el = tabRefs.current.get(activeRunIndex);
      el?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    }
    prevActiveRunRef.current = activeRunIndex;
  }, [activeRunIndex]);

  if (!hasMultiple) return null;

  return (
    <div
      className={`shrink-0 border-b border-bea-border bg-bea-card transition-[padding] duration-200 ease-out motion-reduce:transition-none ${
        clearLeftEdgeTab ? "pr-4 pl-12" : "px-4"
      }`}
    >
      <div className="relative flex min-w-0 items-center">
        {scrollEdges.canScrollLeft && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 left-0 z-10 w-6 bg-gradient-to-r from-bea-card to-transparent"
          />
        )}

        <div
          ref={railRef}
          role="tablist"
          aria-label="Repeated runs"
          className="ag-tabs-rail flex min-w-0 flex-1 flex-nowrap items-stretch gap-1 overflow-x-auto overflow-y-hidden"
        >
          {iterations.map((it) => {
            const itStatus = (
              it.eval_review?.status || "PENDING"
            ).toUpperCase();
            const iterBadge = getLiveStageLabel(it);
            const isLiveIter = Boolean(iterBadge);
            const isCurrent = activeRunIndex === it.run_index;
            const titleText = `Run #${it.run_index}: ${
              isLiveIter ? iterBadge : itStatus
            }${
              !isLiveIter && typeof it.eval_review?.score === "number"
                ? ` (${it.eval_review.score})`
                : ""
            }`;

            return (
              <button
                key={it.run_index}
                ref={(el) => {
                  if (el) {
                    tabRefs.current.set(it.run_index, el);
                  } else {
                    tabRefs.current.delete(it.run_index);
                  }
                }}
                type="button"
                role="tab"
                aria-selected={isCurrent}
                onClick={() => onSelectRun(it.run_index)}
                title={titleText}
                className="tab-item !mb-0 shrink-0 px-3 py-2 font-mono text-xs whitespace-nowrap"
              >
                <span
                  aria-hidden="true"
                  className={`size-1.5 shrink-0 rounded-full ${
                    isLiveIter
                      ? "animate-pulse bg-solar-orange"
                      : getIterationDotClass(itStatus)
                  }`}
                />
                <span>R{it.run_index}</span>
                {iterBadge ? (
                  <span className="text-[10px] font-semibold text-solar-orange">
                    {iterBadge}
                  </span>
                ) : (
                  typeof it.eval_review?.score === "number" && (
                    <span className="text-[11px] opacity-75">
                      {it.eval_review.score}
                    </span>
                  )
                )}
              </button>
            );
          })}
        </div>

        {scrollEdges.canScrollRight && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 right-0 z-10 w-6 bg-gradient-to-l from-bea-card to-transparent"
          />
        )}
      </div>
    </div>
  );
});
