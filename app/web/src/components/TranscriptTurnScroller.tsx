"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PanelLeftOpen, PanelRightClose } from "lucide-react";
import type { EvalTurnResult } from "@/lib/types";
import {
  attachTranscriptScrollObservers,
  buildTranscriptMinimapEntries,
  computeAlignedTranscriptPositions,
  computeTranscriptThumbMetrics,
  computeTranscriptTurnWindow,
  createThrottledMeasureScheduler,
  resolveMinimapCanvasHeight,
  type EvalMinimapStatus,
  type ThrottledMeasureScheduler,
  type TranscriptTurnWindow,
} from "@/lib/turnScrollerWindow";

const PROXIMITY_EDGE_PX = 56;
const MINIMAP_WIDTH_THRESHOLD = 800;
const MINIMAP_COLLAPSE_STORAGE_KEY = "ask-transcript-minimap-collapsed";
const WINDOW_MAX_ITEMS = 10;
const COMPACT_ROW_STEP = 20;
const COMPACT_EDGE_PADDING = 12;

interface MeasuredTranscriptBox {
  topPct: number;
  heightPct: number;
  topRatio: number;
}

export interface TranscriptTurnScrollerProps {
  scrollContainerRef: React.RefObject<HTMLDivElement | null>;
  turns: readonly EvalTurnResult[];
  caseKey: string;
  expandedTurns: Readonly<Record<number, boolean>>;
  onScrollToTurn: (turnNum: number, msgKey?: string) => void;
}

function getEvalStatusDotClass(status: EvalMinimapStatus | string): string | null {
  const s = (status || "PENDING").toUpperCase();
  if (s === "PASS") return "bg-bea-emerald";
  if (s === "PARTIAL") return "bg-solar-orange";
  if (s === "FAIL") return "bg-solar-red";
  return null;
}

function getEvalTickClass(status?: string): string {
  const s = (status || "PENDING").toUpperCase();
  if (s === "PASS") return "h-[2.5px] bg-bea-emerald opacity-90";
  if (s === "PARTIAL") return "h-[2.5px] bg-solar-orange opacity-90";
  if (s === "FAIL") return "h-[3px] bg-solar-red opacity-100";
  return "h-0.5 bg-bea-text-secondary/45 opacity-75";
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

  const minimapEntries = useMemo(
    () => buildTranscriptMinimapEntries(turns, 34),
    [turns]
  );

  const trackRef = useRef<HTMLDivElement | null>(null);
  const thumbRef = useRef<HTMLDivElement | null>(null);
  const labelsColRef = useRef<HTMLDivElement | null>(null);
  const minimapCanvasRef = useRef<HTMLDivElement | null>(null);
  const lensFillRef = useRef<HTMLDivElement | null>(null);
  const lensFrameRef = useRef<HTMLDivElement | null>(null);

  const ratiosRef = useRef<number[]>([]);
  const containerHeightRef = useRef<number>(0);
  const thumbHeightPctRef = useRef<number>(100);
  const dragGrabOffsetRef = useRef<number>(0);
  const schedulerRef = useRef<ThrottledMeasureScheduler | null>(null);
  const observersRef = useRef<{
    syncObservedTargets: () => void;
    dispose: () => void;
  } | null>(null);
  const prevTurnsLengthRef = useRef<number>(turns.length);
  const prevExpandedTurnsRef = useRef(expandedTurns);
  const isRevealedRef = useRef(false);
  const isDraggingRef = useRef(false);
  const isDraggingMinimapRef = useRef(false);

  const [isFinePointer, setIsFinePointer] = useState(true);
  const [isScrollable, setIsScrollable] = useState(false);
  const [containerWidth, setContainerWidth] = useState(0);
  const [containerHeight, setContainerHeight] = useState(0);
  const [minimapCanvasHeight, setMinimapCanvasHeight] = useState(0);
  const [trackHeightState, setTrackHeightState] = useState(0);
  const [minimapCollapsed, setMinimapCollapsed] = useState(false);
  const [isRevealed, setIsRevealed] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [isDraggingMinimap, setIsDraggingMinimap] = useState(false);
  const [tickRatios, setTickRatios] = useState<number[]>([]);
  const [msgBoxes, setMsgBoxes] = useState<Record<string, MeasuredTranscriptBox>>({});
  const [windowSlice, setWindowSlice] = useState<TranscriptTurnWindow>({
    start: 0,
    end: 0,
    anchorTopPx: COMPACT_EDGE_PADDING,
    centerIndex: 0,
  });

  useEffect(() => {
    try {
      setMinimapCollapsed(
        window.localStorage.getItem(MINIMAP_COLLAPSE_STORAGE_KEY) === "1"
      );
    } catch {
      // Ignore storage access errors
    }
  }, []);

  const toggleMinimapCollapsed = useCallback(() => {
    setMinimapCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(MINIMAP_COLLAPSE_STORAGE_KEY, next ? "1" : "0");
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  }, []);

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

  const syncThumbAndLens = useCallback(() => {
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

    const totalH = Math.max(1, el.scrollHeight);
    const lensHeightPct = Math.min(100, (el.clientHeight / totalH) * 100);
    const lensTopPct = Math.min(
      Math.max(0, 100 - lensHeightPct),
      (el.scrollTop / totalH) * 100
    );

    if (lensFillRef.current) {
      lensFillRef.current.style.height = `${lensHeightPct}%`;
      lensFillRef.current.style.top = `${lensTopPct}%`;
    }
    if (lensFrameRef.current) {
      lensFrameRef.current.style.height = `${lensHeightPct}%`;
      lensFrameRef.current.style.top = `${lensTopPct}%`;
    }
  }, [scrollContainerRef]);

  const measurePositions = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;

    const parentEl = el.parentElement;
    if (parentEl) {
      const nextWidth = parentEl.clientWidth;
      setContainerWidth((prev) => (prev === nextWidth ? prev : nextWidth));
    }

    const clientH = el.clientHeight;
    const totalH = Math.max(el.scrollHeight, clientH, 1);
    containerHeightRef.current = clientH;
    setContainerHeight((prev) => (prev === clientH ? prev : clientH));

    const containerTop = el.getBoundingClientRect().top;
    const currentScrollTop = el.scrollTop;

    const nextBoxes: Record<string, MeasuredTranscriptBox> = {};
    const msgNodes = el.querySelectorAll<HTMLElement>("[data-transcript-msg]");
    msgNodes.forEach((node) => {
      const key = node.dataset.transcriptMsg;
      if (!key) return;
      const rect = node.getBoundingClientRect();
      const top = Math.max(0, rect.top - containerTop + currentScrollTop);
      const height = Math.max(16, rect.height);
      const topPct = Math.min(97, Math.max(0.5, (top / totalH) * 100));
      const heightPct = Math.min(100 - topPct, (height / totalH) * 100);
      nextBoxes[key] = {
        topPct,
        heightPct,
        topRatio: Math.min(0.97, Math.max(0.02, top / totalH)),
      };
    });
    setMsgBoxes((prev) => {
      const prevKeys = Object.keys(prev);
      const nextKeys = Object.keys(nextBoxes);
      if (
        prevKeys.length === nextKeys.length &&
        nextKeys.every((k) => {
          const a = prev[k];
          const b = nextBoxes[k];
          return (
            a &&
            b &&
            Math.abs(a.topPct - b.topPct) < 0.05 &&
            Math.abs(a.heightPct - b.heightPct) < 0.05 &&
            Math.abs(a.topRatio - b.topRatio) < 0.004
          );
        })
      ) {
        return prev;
      }
      return nextBoxes;
    });

    const turnNodes = el.querySelectorAll<HTMLElement>("[data-transcript-turn]");
    const byTurn = new Map<number, number>();
    turnNodes.forEach((node) => {
      const turnNum = Number(node.dataset.transcriptTurn);
      if (!Number.isFinite(turnNum)) return;
      const top = node.getBoundingClientRect().top - containerTop + currentScrollTop;
      const ratio = Math.min(0.97, Math.max(0.02, top / totalH));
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

    syncThumbAndLens();
  }, [scrollContainerRef, syncThumbAndLens]);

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
        rowStep: COMPACT_ROW_STEP,
        edgePadding: COMPACT_EDGE_PADDING,
      });

      setWindowSlice((prev) => {
        if (
          prev.start === next.start &&
          prev.end === next.end &&
          prev.centerIndex === next.centerIndex
        ) {
          return prev;
        }
        return next;
      });
    },
    [scrollContainerRef]
  );

  // Attach ResizeObserver (viewport + parent + inner content children), MutationObserver, and passive scroll listener once per case
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;

    const scheduler = createThrottledMeasureScheduler({
      onMeasure: measurePositions,
    });
    schedulerRef.current = scheduler;

    const observers = attachTranscriptScrollObservers({
      el,
      onScheduleMeasure: () => scheduler.schedule(false),
      onScroll: syncThumbAndLens,
    });
    observersRef.current = observers;

    scheduler.schedule(true);

    return () => {
      observers.dispose();
      scheduler.dispose();
      if (observersRef.current === observers) {
        observersRef.current = null;
      }
      if (schedulerRef.current === scheduler) {
        schedulerRef.current = null;
      }
    };
  }, [caseKey, measurePositions, scrollContainerRef, syncThumbAndLens]);

  // Re-measure when turns, filtered results, or expanded expectation drawers change
  useEffect(() => {
    observersRef.current?.syncObservedTargets();
    const lengthChanged = prevTurnsLengthRef.current !== turns.length;
    const expandedChanged = prevExpandedTurnsRef.current !== expandedTurns;
    prevTurnsLengthRef.current = turns.length;
    prevExpandedTurnsRef.current = expandedTurns;
    schedulerRef.current?.schedule(lengthChanged || expandedChanged);
  }, [turns, expandedTurns]);

  // Sync thumb & lens when scrollable flips true or mode switches
  useEffect(() => {
    if (isFinePointer && isScrollable) {
      syncThumbAndLens();
    }
  }, [isFinePointer, isScrollable, containerWidth, minimapCollapsed, syncThumbAndLens]);

  useEffect(() => {
    isRevealedRef.current = false;
    setIsRevealed(false);
  }, [caseKey]);

  const showMinimap =
    isFinePointer &&
    isScrollable &&
    containerWidth >= MINIMAP_WIDTH_THRESHOLD &&
    !minimapCollapsed;

  const showCompactTrack = isFinePointer && isScrollable && !showMinimap;

  // Measure mounted minimap canvas height so isDenseMinimap & skeleton lines recalculate accurately
  useEffect(() => {
    if (!showMinimap) {
      setMinimapCanvasHeight((prev) => (prev === 0 ? prev : 0));
      return;
    }
    const canvas = minimapCanvasRef.current;
    if (!canvas) return;

    const syncCanvasHeight = () => {
      const nextHeight = canvas.clientHeight;
      setMinimapCanvasHeight((prev) =>
        prev === nextHeight ? prev : nextHeight
      );
    };

    syncCanvasHeight();

    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(syncCanvasHeight);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [showMinimap, caseKey]);

  // Measure mounted compact track height for Mode 2 aligned pill layout
  useEffect(() => {
    if (!showCompactTrack) {
      setTrackHeightState((prev) => (prev === 0 ? prev : 0));
      return;
    }
    const track = trackRef.current;
    if (!track) return;

    const syncTrackHeight = () => {
      const nextHeight = track.clientHeight;
      setTrackHeightState((prev) => (prev === nextHeight ? prev : nextHeight));
    };

    syncTrackHeight();

    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(syncTrackHeight);
    observer.observe(track);
    return () => observer.disconnect();
  }, [showCompactTrack, caseKey]);

  // Proximity detection on parent transcript wrapper when in compact edge mode
  useEffect(() => {
    if (!isFinePointer || showMinimap) return;
    const scrollEl = scrollContainerRef.current;
    const parentEl = scrollEl?.parentElement;
    if (!parentEl) return;

    const onMouseMove = (e: MouseEvent) => {
      if (isDraggingRef.current) return;
      if (labelsColRef.current?.contains(e.target as Node)) {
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
        schedulerRef.current?.markMeasured();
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
    showMinimap,
    measurePositions,
    scrollContainerRef,
    updateWindowFromClientY,
  ]);

  const scrollFromTrackClientY = useCallback(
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
      syncThumbAndLens();
      updateWindowFromClientY(clientY);
    },
    [scrollContainerRef, syncThumbAndLens, updateWindowFromClientY]
  );

  const scrollFromMinimapClientY = useCallback(
    (clientY: number) => {
      const el = scrollContainerRef.current;
      const canvas = minimapCanvasRef.current;
      if (!el || !canvas) return;
      const rect = canvas.getBoundingClientRect();
      const pct = Math.min(
        1,
        Math.max(0, (clientY - rect.top) / Math.max(1, rect.height))
      );
      const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
      el.scrollTop = pct * maxScroll;
      syncThumbAndLens();
    },
    [scrollContainerRef, syncThumbAndLens]
  );

  useEffect(() => {
    if (!isDragging) return;
    const onMove = (e: MouseEvent) => scrollFromTrackClientY(e.clientY);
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
  }, [isDragging, scrollFromTrackClientY]);

  useEffect(() => {
    if (!isDraggingMinimap) return;
    const onMove = (e: MouseEvent) => scrollFromMinimapClientY(e.clientY);
    const onUp = () => {
      isDraggingMinimapRef.current = false;
      setIsDraggingMinimap(false);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [isDraggingMinimap, scrollFromMinimapClientY]);

  if (!isFinePointer || !isScrollable) {
    return null;
  }

  // =========================================================================
  // MODE 1: Wide Layout -> Translucent Chatbot-Block Minimap Overlay (V2)
  // =========================================================================
  if (showMinimap) {
    const canvasHeight = resolveMinimapCanvasHeight(
      minimapCanvasHeight,
      containerHeight
    );
    const isDenseMinimap = minimapEntries.length * 18 > canvasHeight;

    return (
      <aside
        aria-label="Transcript minimap"
        className="pointer-events-auto absolute top-2.5 right-2.5 bottom-2.5 z-20 flex w-44 flex-col overflow-hidden rounded-xl border border-bea-border/80 bg-bea-card/75 shadow-lg backdrop-blur-md select-none"
      >
        <div className="flex items-center justify-between gap-1.5 border-b border-bea-border/70 bg-bea-canvas/45 px-2.5 py-1.5">
          <span className="text-[10px] font-bold tracking-wider text-bea-text-secondary uppercase">
            Minimap
          </span>
          <button
            type="button"
            onClick={toggleMinimapCollapsed}
            title="Collapse minimap to compact edge scroller"
            aria-label="Collapse minimap"
            className="inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded text-bea-text-secondary transition hover:bg-bea-border/50 hover:text-bea-text-strong"
          >
            <PanelRightClose className="size-3.5" aria-hidden="true" />
          </button>
        </div>

        <div
          ref={minimapCanvasRef}
          onMouseDown={(e) => {
            if ((e.target as HTMLElement).closest("[data-mm-block]")) return;
            e.preventDefault();
            isDraggingMinimapRef.current = true;
            setIsDraggingMinimap(true);
            scrollFromMinimapClientY(e.clientY);
          }}
          className="relative min-h-0 flex-1 cursor-pointer overflow-hidden"
        >
          {/* Translucent viewport lens (no single current-message highlight) */}
          <div
            ref={lensFillRef}
            aria-hidden="true"
            className="pointer-events-none absolute right-1 left-1 z-1 rounded-md bg-bea-text-strong/10"
          />
          <div
            ref={lensFrameRef}
            aria-hidden="true"
            className={`pointer-events-none absolute right-1 left-1 z-3 rounded-md border transition-colors ${
              isDraggingMinimap
                ? "border-bea-text-strong/75"
                : "border-bea-text-secondary/50"
            }`}
          />

          {minimapEntries.map((entry, idx) => {
            const box = msgBoxes[entry.key];
            const fallbackTopPct =
              minimapEntries.length > 0
                ? (idx / minimapEntries.length) * 94 + 1
                : 1;
            const fallbackHeightPct =
              minimapEntries.length > 0
                ? Math.max(2, 92 / minimapEntries.length)
                : 10;
            const topPct = box ? box.topPct : fallbackTopPct;
            const heightPct = box ? box.heightPct : fallbackHeightPct;
            const approxPx =
              (heightPct / 100) * canvasHeight - (isDenseMinimap ? 2 : 4);
            const showText = !isDenseMinimap || approxPx >= 15;
            const skeletonLines = showText
              ? Math.max(0, Math.min(4, Math.floor((approxPx - 18) / 6)))
              : 0;
            const statusDotClass =
              entry.role === "assistant"
                ? getEvalStatusDotClass(entry.status)
                : null;

            return (
              <button
                key={entry.key}
                data-mm-block="1"
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onScrollToTurn(entry.turnNumber, entry.key);
                }}
                title={`${
                  entry.role === "user" ? "User" : "Assistant"
                } · Turn ${entry.turnNumber}${
                  entry.role === "assistant" && entry.status !== "NONE"
                    ? ` (${entry.status})`
                    : ""
                }: ${entry.snippet}`}
                style={{
                  top: `calc(${topPct}% + ${isDenseMinimap ? 1 : 2}px)`,
                  height: isDenseMinimap
                    ? `max(4px, calc(${heightPct}% - 2px))`
                    : `max(16px, calc(${heightPct}% - 4px))`,
                }}
                className={`absolute z-2 flex cursor-pointer flex-col justify-start gap-0.5 overflow-hidden border transition hover:border-bea-text-strong/60 hover:opacity-100 ${
                  showText ? "rounded-md px-1.5 py-0.5" : "rounded-xs px-1 py-0"
                } ${
                  entry.role === "user"
                    ? "right-2 w-[66%] rounded-tr-xs border-bea-border/80 bg-bea-canvas/90 text-right font-medium text-bea-text-strong"
                    : "left-2 w-[78%] rounded-tl-xs border-bea-border/75 bg-bea-card/95 text-left text-bea-text-secondary"
                }`}
              >
                {showText && (
                  <span
                    className={`block truncate text-[9.5px] leading-tight ${
                      statusDotClass ? "pr-2.5" : ""
                    }`}
                  >
                    {entry.snippet}
                  </span>
                )}
                {skeletonLines > 0 &&
                  Array.from({ length: skeletonLines }).map((_, lineIdx) => (
                    <span
                      key={lineIdx}
                      aria-hidden="true"
                      style={{
                        width: lineIdx === skeletonLines - 1 ? "54%" : "86%",
                      }}
                      className={`block h-[2.5px] shrink-0 rounded-xs bg-bea-text-secondary/25 ${
                        entry.role === "user" ? "ml-auto" : ""
                      }`}
                    />
                  ))}
                {statusDotClass && (
                  <span
                    aria-label={`Eval status: ${entry.status}`}
                    className={`absolute top-1.5 right-1.5 z-3 size-1.5 rounded-full ${statusDotClass}`}
                  />
                )}
              </button>
            );
          })}
        </div>
      </aside>
    );
  }

  // =========================================================================
  // MODE 2: Narrow / Collapsed -> Compact Edge-Aligned Proximity Scroller
  // =========================================================================
  const visibleWindowTurns =
    isRevealed && turns.length > 0
      ? turns.slice(windowSlice.start, windowSlice.end)
      : [];

  const trackHeight =
    trackHeightState > 0
      ? trackHeightState
      : Math.max(120, containerHeight - 16);

  const visibleRatios = visibleWindowTurns.map(
    (_, offsetIdx) => tickRatios[windowSlice.start + offsetIdx] ?? 0
  );

  const alignedYs = computeAlignedTranscriptPositions(
    visibleRatios,
    trackHeight,
    COMPACT_ROW_STEP,
    COMPACT_EDGE_PADDING
  );

  const canExpandMinimap =
    containerWidth >= MINIMAP_WIDTH_THRESHOLD && minimapCollapsed;

  return (
    <>
      {canExpandMinimap && (
        <button
          type="button"
          onClick={toggleMinimapCollapsed}
          title="Expand transcript minimap"
          aria-label="Expand minimap"
          className="pointer-events-auto absolute top-2.5 right-5 z-20 inline-flex min-h-[28px] cursor-pointer items-center justify-center gap-1.5 rounded-md border border-bea-border/80 bg-bea-card/85 px-2 text-xs font-semibold leading-none text-bea-text-secondary shadow-xs backdrop-blur-xs transition hover:border-bea-text-strong/50 hover:text-bea-text-strong"
        >
          <PanelLeftOpen className="size-3.5 shrink-0" aria-hidden="true" />
          <span>Minimap</span>
        </button>
      )}

      {/* Subtle right-edge gradient scrim shown only when proximity labels reveal */}
      <div
        aria-hidden="true"
        className={`pointer-events-none absolute inset-y-0 right-0 z-15 w-40 transition-opacity duration-150 ${
          isRevealed ? "opacity-95" : "opacity-0"
        }`}
        style={{
          background:
            "linear-gradient(to left, var(--bea-canvas-bg) 68%, transparent)",
        }}
      />

      <nav
        aria-label="Turn navigation scrollbar"
        className="pointer-events-none absolute inset-y-2 right-2 z-20 flex items-stretch"
      >
        {/* Edge-aligned compact turn pills */}
        <div
          ref={labelsColRef}
          className={`relative h-full w-36 transition-opacity duration-150 ${
            isRevealed
              ? "pointer-events-auto opacity-100"
              : "pointer-events-none opacity-0"
          }`}
        >
          {visibleWindowTurns.map((turn, offsetIdx) => {
            const rev = turn.eval_review || turn.uat_review;
            const st = (rev?.status || "PENDING").toUpperCase();
            const dotClass = getEvalStatusDotClass(st);
            const topPx = alignedYs[offsetIdx] ?? COMPACT_EDGE_PADDING;
            return (
              <div
                key={turn.turn}
                style={{ top: `${topPx}px` }}
                className="absolute right-0 flex h-[18px] max-w-full -translate-y-1/2 items-center justify-end"
              >
                <button
                  type="button"
                  onClick={() => {
                    isRevealedRef.current = false;
                    setIsRevealed(false);
                    onScrollToTurn(turn.turn);
                  }}
                  title={`Turn ${turn.turn} (${st}): ${turn.question}`}
                  className="flex h-[18px] max-w-[134px] cursor-pointer items-center justify-end gap-1 rounded border border-bea-border/80 bg-bea-card/95 px-1.5 text-right text-[10.5px] leading-none text-bea-text-primary shadow-2xs transition-colors hover:border-bea-text-strong/55 hover:text-bea-text-strong"
                >
                  <span className="shrink-0 font-mono text-[9.5px] text-bea-text-secondary">
                    #{turn.turn}
                  </span>
                  <span className="truncate">{turn.question}</span>
                  {dotClass && (
                    <span
                      aria-hidden="true"
                      className={`size-1.5 shrink-0 rounded-full ${dotClass}`}
                    />
                  )}
                </button>
                <span
                  aria-hidden="true"
                  className="h-px w-1.5 shrink-0 bg-bea-border/80"
                />
              </div>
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
              const rectH = track.getBoundingClientRect().height;
              dragGrabOffsetRef.current =
                (rectH * (thumbHeightPctRef.current / 100)) / 2;
              scrollFromTrackClientY(e.clientY);
            }
            isDraggingRef.current = true;
            isRevealedRef.current = true;
            setIsDragging(true);
            setIsRevealed(true);
          }}
          title="Drag or click to scroll transcript; approach right edge to jump to turns"
          className={`pointer-events-auto relative w-1.5 shrink-0 cursor-pointer rounded-xs border border-bea-border/50 bg-bea-border/30 transition-opacity duration-150 before:absolute before:-inset-x-2 before:inset-y-0 before:content-[''] ${
            isRevealed || isDragging ? "opacity-100" : "opacity-55 hover:opacity-100"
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
                className={`pointer-events-none absolute right-0 left-0 -translate-y-1/2 rounded-xs ${getEvalTickClass(
                  st
                )}`}
              />
            );
          })}
          <div
            ref={thumbRef}
            className={`pointer-events-none absolute -right-px -left-px rounded-xs transition-colors ${
              isRevealed || isDragging
                ? "bg-bea-text-strong/65"
                : "bg-bea-text-secondary/50"
            }`}
          />
        </div>
      </nav>
    </>
  );
});

