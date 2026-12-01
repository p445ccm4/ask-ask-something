"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import type { EvalTurnResult } from "@/lib/types";
import {
  computeTranscriptThumbMetrics,
  computeTranscriptTurnWindow,
  findActiveTranscriptTurnIndex,
  type TranscriptTurnWindow,
} from "@/lib/turnScrollerWindow";

const PROXIMITY_EDGE_PX = 56;
const WINDOW_MAX_ITEMS = 10;
const WINDOW_ROW_STEP = 24;
const WINDOW_EDGE_PADDING = 8;

export interface TranscriptTurnScrollerProps {
  scrollContainerRef: React.RefObject<HTMLDivElement | null>;
  turns: readonly EvalTurnResult[];
  caseKey: string;
  expandedTurns: Readonly<Record<number, boolean>>;
  onScrollToTurn: (turnNum: number) => void;
}

function getStatusDotClass(status?: string): string {
  const s = (status || "PENDING").toUpperCase();
  if (s === "PASS") return "bg-bea-emerald";
  if (s === "PARTIAL") return "bg-solar-orange";
  if (s === "FAIL") return "bg-solar-red";
  return "bg-bea-border-strong";
}

export const TranscriptTurnScroller = React.memo(function TranscriptTurnScroller({
  scrollContainerRef,
  turns,
  caseKey,
  expandedTurns,
  onScrollToTurn,
}: TranscriptTurnScrollerProps) {
  const turnsRef = useRef(turns);
  turnsRef.current = turns;

  const trackRef = useRef<HTMLDivElement | null>(null);
  const thumbRef = useRef<HTMLDivElement | null>(null);
  const labelsColRef = useRef<HTMLDivElement | null>(null);

  const ratiosRef = useRef<number[]>([]);
  const containerHeightRef = useRef<number>(0);
  const thumbHeightPctRef = useRef<number>(100);
  const dragGrabOffsetRef = useRef<number>(0);
  const scrollRafRef = useRef<number | null>(null);
  const measureRafRef = useRef<number | null>(null);
  const isRevealedRef = useRef(false);
  const isDraggingRef = useRef(false);

  const [isFinePointer, setIsFinePointer] = useState(true);
  const [isScrollable, setIsScrollable] = useState(false);
  const [isRevealed, setIsRevealed] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [tickRatios, setTickRatios] = useState<number[]>([]);
  const [activeTurnIdx, setActiveTurnIdx] = useState(0);
  const [windowSlice, setWindowSlice] = useState<TranscriptTurnWindow>({
    start: 0,
    end: 0,
    anchorTopPx: WINDOW_EDGE_PADDING,
    centerIndex: 0,
  });

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const hoverQuery = window.matchMedia("(hover: hover)");
    const pointerQuery = window.matchMedia("(pointer: fine)");
    const syncPointer = () => {
      setIsFinePointer(hoverQuery.matches && pointerQuery.matches);
    };
    syncPointer();
    hoverQuery.addEventListener("change", syncPointer);
    pointerQuery.addEventListener("change", syncPointer);
    return () => {
      hoverQuery.removeEventListener("change", syncPointer);
      pointerQuery.removeEventListener("change", syncPointer);
    };
  }, []);

  const syncThumbVisual = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const metrics = computeTranscriptThumbMetrics(
      el.scrollTop,
      el.scrollHeight,
      el.clientHeight
    );
    thumbHeightPctRef.current = metrics.thumbHeightPct;
    setIsScrollable((prev) =>
      prev === metrics.scrollable ? prev : metrics.scrollable
    );

    if (thumbRef.current) {
      thumbRef.current.style.height = `${metrics.thumbHeightPct}%`;
      thumbRef.current.style.top = `${metrics.thumbTopPct}%`;
    }

    if (isRevealedRef.current) {
      const nextActive = findActiveTranscriptTurnIndex(
        ratiosRef.current,
        el.scrollTop,
        el.scrollHeight
      );
      setActiveTurnIdx((prev) => (prev === nextActive ? prev : nextActive));
    }
  }, [scrollContainerRef]);

  const measurePositions = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;

    const totalH = Math.max(el.scrollHeight, el.clientHeight, 1);
    containerHeightRef.current = el.clientHeight;

    const containerTop = el.getBoundingClientRect().top;
    const currentScrollTop = el.scrollTop;
    const nodes = el.querySelectorAll<HTMLElement>("[data-transcript-turn]");
    const byTurn = new Map<number, number>();

    nodes.forEach((node) => {
      const turnNum = Number(node.dataset.transcriptTurn);
      if (!Number.isFinite(turnNum)) return;
      const top = node.getBoundingClientRect().top - containerTop + currentScrollTop;
      const ratio = Math.min(0.98, Math.max(0.01, top / totalH));
      byTurn.set(turnNum, ratio);
    });

    const currentTurns = turnsRef.current;
    const nextRatios = currentTurns.map((t, idx) => {
      const measured = byTurn.get(t.turn);
      if (measured !== undefined) return measured;
      return currentTurns.length > 0 ? idx / currentTurns.length : 0;
    });

    ratiosRef.current = nextRatios;
    setTickRatios((prev) => {
      if (
        prev.length === nextRatios.length &&
        prev.every((val, i) => Math.abs(val - nextRatios[i]) < 0.004)
      ) {
        return prev;
      }
      return nextRatios;
    });

    syncThumbVisual();
  }, [scrollContainerRef, syncThumbVisual]);

  const updateWindowFromClientY = useCallback(
    (clientY: number) => {
      const refEl = trackRef.current ?? scrollContainerRef.current;
      if (!refEl) return;
      const rect = refEl.getBoundingClientRect();
      const cursorRatio = Math.min(
        1,
        Math.max(0, (clientY - rect.top) / Math.max(1, rect.height))
      );
      const next = computeTranscriptTurnWindow({
        ratios: ratiosRef.current,
        cursorRatio,
        containerHeight:
          trackRef.current?.clientHeight ||
          containerHeightRef.current ||
          rect.height,
        maxVisible: WINDOW_MAX_ITEMS,
        rowStep: WINDOW_ROW_STEP,
        edgePadding: WINDOW_EDGE_PADDING,
      });

      setWindowSlice((prev) => {
        if (
          prev.start === next.start &&
          prev.end === next.end &&
          Math.abs(prev.anchorTopPx - next.anchorTopPx) < 2 &&
          prev.centerIndex === next.centerIndex
        ) {
          return prev;
        }
        return next;
      });
    },
    [scrollContainerRef]
  );

  // Attach ResizeObserver + passive scroll listener once per case
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;

    const scheduleMeasure = () => {
      if (measureRafRef.current !== null) return;
      measureRafRef.current = requestAnimationFrame(() => {
        measureRafRef.current = null;
        measurePositions();
      });
    };

    scheduleMeasure();

    const observer =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(scheduleMeasure)
        : null;
    observer?.observe(el);

    const onScroll = () => {
      if (scrollRafRef.current !== null) return;
      scrollRafRef.current = requestAnimationFrame(() => {
        scrollRafRef.current = null;
        syncThumbVisual();
      });
    };
    el.addEventListener("scroll", onScroll, { passive: true });

    return () => {
      observer?.disconnect();
      el.removeEventListener("scroll", onScroll);
      if (measureRafRef.current !== null) {
        cancelAnimationFrame(measureRafRef.current);
        measureRafRef.current = null;
      }
      if (scrollRafRef.current !== null) {
        cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = null;
      }
    };
  }, [caseKey, measurePositions, scrollContainerRef, syncThumbVisual]);

  // Re-measure when turn count or expanded expectation drawers change
  useEffect(() => {
    const rafId = requestAnimationFrame(measurePositions);
    return () => cancelAnimationFrame(rafId);
  }, [turns.length, expandedTurns, measurePositions]);

  // Ensure newly mounted thumb gets initial geometry immediately when scrollable flips true
  useEffect(() => {
    if (isFinePointer && isScrollable) {
      syncThumbVisual();
    }
  }, [isFinePointer, isScrollable, syncThumbVisual]);

  useEffect(() => {
    isRevealedRef.current = false;
    setIsRevealed(false);
  }, [caseKey]);

  // Proximity detection on parent transcript container
  useEffect(() => {
    if (!isFinePointer) return;
    const scrollEl = scrollContainerRef.current;
    const parentEl = scrollEl?.parentElement;
    if (!parentEl) return;

    const onMouseMove = (e: MouseEvent) => {
      if (isDraggingRef.current) return;
      if (labelsColRef.current?.contains(e.target as Node)) {
        // Freeze window while user moves left onto a turn pill to click it
        return;
      }

      const rect = parentEl.getBoundingClientRect();
      const distFromRight = rect.right - e.clientX;
      const nearEdge = distFromRight >= -4 && distFromRight <= PROXIMITY_EDGE_PX;

      if (!nearEdge) {
        if (isRevealedRef.current) {
          isRevealedRef.current = false;
          setIsRevealed(false);
        }
        return;
      }

      if (!isRevealedRef.current) {
        measurePositions();
        const el = scrollContainerRef.current;
        if (el) {
          setActiveTurnIdx(
            findActiveTranscriptTurnIndex(
              ratiosRef.current,
              el.scrollTop,
              el.scrollHeight
            )
          );
        }
        isRevealedRef.current = true;
        setIsRevealed(true);
      }

      updateWindowFromClientY(e.clientY);
    };

    const onMouseLeave = () => {
      if (isDraggingRef.current) return;
      if (isRevealedRef.current) {
        isRevealedRef.current = false;
        setIsRevealed(false);
      }
    };

    parentEl.addEventListener("mousemove", onMouseMove, { passive: true });
    parentEl.addEventListener("mouseleave", onMouseLeave);
    return () => {
      parentEl.removeEventListener("mousemove", onMouseMove);
      parentEl.removeEventListener("mouseleave", onMouseLeave);
    };
  }, [
    isFinePointer,
    measurePositions,
    scrollContainerRef,
    updateWindowFromClientY,
  ]);

  const scrollFromClientY = useCallback(
    (clientY: number) => {
      const el = scrollContainerRef.current;
      const track = trackRef.current;
      if (!el || !track) return;
      const trackRect = track.getBoundingClientRect();
      const thumbHeightPx = (thumbHeightPctRef.current / 100) * trackRect.height;
      const usableTrack = Math.max(1, trackRect.height - thumbHeightPx);
      const topWithinTrack = clientY - trackRect.top - dragGrabOffsetRef.current;
      const pct = Math.min(1, Math.max(0, topWithinTrack / usableTrack));
      const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
      el.scrollTop = pct * maxScroll;
      syncThumbVisual();
      updateWindowFromClientY(clientY);
    },
    [scrollContainerRef, syncThumbVisual, updateWindowFromClientY]
  );

  useEffect(() => {
    if (!isDragging) return;
    const onMove = (e: MouseEvent) => scrollFromClientY(e.clientY);
    const onUp = () => {
      isDraggingRef.current = false;
      setIsDragging(false);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [isDragging, scrollFromClientY]);

  if (!isFinePointer || !isScrollable) {
    return null;
  }

  const visibleWindowTurns =
    isRevealed && turns.length > 0
      ? turns.slice(windowSlice.start, windowSlice.end)
      : [];

  return (
    <>
      {/* Subtle right-edge gradient scrim shown only when proximity labels reveal */}
      <div
        aria-hidden="true"
        className={`pointer-events-none absolute inset-y-0 right-0 z-15 w-52 transition-opacity duration-150 ${
          isRevealed ? "opacity-95" : "opacity-0"
        }`}
        style={{
          background:
            "linear-gradient(to left, var(--bea-canvas-bg) 68%, transparent)",
        }}
      />

      <nav
        aria-label="Turn navigation scrollbar"
        className="pointer-events-none absolute inset-y-1.5 right-1.5 z-20 flex items-stretch gap-1.5"
      >
        {/* Proximity-revealed, cursor-windowed turn pills */}
        <div
          ref={labelsColRef}
          className={`relative h-full w-44 transition-opacity duration-150 ${
            isRevealed
              ? "pointer-events-auto opacity-100"
              : "pointer-events-none opacity-0"
          }`}
        >
          {visibleWindowTurns.map((turn, offsetIdx) => {
            const globalIdx = windowSlice.start + offsetIdx;
            const rev = turn.eval_review || turn.uat_review;
            const st = (rev?.status || "PENDING").toUpperCase();
            const isActive = globalIdx === activeTurnIdx;
            const topPx = windowSlice.anchorTopPx + offsetIdx * WINDOW_ROW_STEP;
            return (
              <button
                key={turn.turn}
                type="button"
                onClick={() => {
                  isRevealedRef.current = false;
                  setIsRevealed(false);
                  onScrollToTurn(turn.turn);
                }}
                style={{ top: `${topPx}px` }}
                title={`Turn ${turn.turn}: ${turn.question}`}
                className={`absolute right-0 flex h-5 max-w-full cursor-pointer items-center justify-end gap-1.5 rounded-md border px-2 text-right text-[11px] leading-none shadow-2xs transition-colors ${
                  isActive
                    ? "border-solar-red/60 bg-bea-card font-semibold text-bea-text-strong shadow-xs"
                    : "border-bea-border/80 bg-bea-card/95 text-bea-text-secondary hover:border-solar-red/50 hover:text-bea-text-strong"
                }`}
              >
                <span className="shrink-0 font-mono text-[10px] opacity-70">
                  #{turn.turn}
                </span>
                <span className="truncate">{turn.question}</span>
                <span
                  aria-hidden="true"
                  className={`size-1.5 shrink-0 rounded-full ${getStatusDotClass(
                    st
                  )}`}
                />
              </button>
            );
          })}
        </div>

        {/* Slim vertical track with status ticks */}
        <div
          ref={trackRef}
          onMouseDown={(e) => {
            e.preventDefault();
            const thumb = thumbRef.current;
            const track = trackRef.current;
            if (thumb && thumb.contains(e.target as Node)) {
              dragGrabOffsetRef.current =
                e.clientY - thumb.getBoundingClientRect().top;
            } else if (track) {
              const trackHeight = track.getBoundingClientRect().height;
              dragGrabOffsetRef.current =
                (trackHeight * (thumbHeightPctRef.current / 100)) / 2;
              scrollFromClientY(e.clientY);
            }
            isDraggingRef.current = true;
            isRevealedRef.current = true;
            setIsDragging(true);
            setIsRevealed(true);
          }}
          title="Drag or click to scroll transcript; approach right edge to jump to turns"
          className={`pointer-events-auto relative w-1.5 shrink-0 cursor-pointer rounded-full border border-bea-border/50 bg-bea-border/35 transition-opacity duration-150 before:absolute before:-inset-x-2 before:inset-y-0 before:content-[''] ${
            isRevealed || isDragging
              ? "opacity-100"
              : "opacity-45 group-hover/transcript:opacity-100"
          }`}
        >
          {turns.map((turn, idx) => {
            const ratio = tickRatios[idx];
            if (ratio === undefined) return null;
            const rev = turn.eval_review || turn.uat_review;
            const st = (rev?.status || "PENDING").toUpperCase();
            return (
              <span
                key={turn.turn}
                aria-hidden="true"
                style={{ top: `${ratio * 100}%` }}
                className={`pointer-events-none absolute right-0 left-0 h-0.5 -translate-y-1/2 rounded-full opacity-80 ${getStatusDotClass(
                  st
                )}`}
              />
            );
          })}
          <div
            ref={thumbRef}
            className={`pointer-events-none absolute -right-px -left-px rounded-full transition-colors ${
              isRevealed || isDragging
                ? "bg-solar-red/85"
                : "bg-bea-text-secondary/60"
            }`}
          />
        </div>
      </nav>
    </>
  );
});
