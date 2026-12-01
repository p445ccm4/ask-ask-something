export interface TranscriptTurnWindow {
  start: number;
  end: number;
  anchorTopPx: number;
  centerIndex: number;
}

export interface TranscriptThumbMetrics {
  scrollable: boolean;
  thumbHeightPct: number;
  thumbTopPct: number;
}

/**
 * Computes scroll thumb dimensions and top percentage clamped safely to [0, 100].
 */
export function computeTranscriptThumbMetrics(
  scrollTop: number,
  scrollHeight: number,
  clientHeight: number,
  minThumbPct = 14
): TranscriptThumbMetrics {
  if (scrollHeight <= 0 || clientHeight <= 0) {
    return { scrollable: false, thumbHeightPct: 100, thumbTopPct: 0 };
  }
  const maxScroll = Math.max(0, scrollHeight - clientHeight);
  const scrollable = maxScroll > 4;
  if (!scrollable) {
    return { scrollable: false, thumbHeightPct: 100, thumbTopPct: 0 };
  }

  const ratio = Math.min(1, Math.max(0, scrollTop / maxScroll));
  const rawPct = (clientHeight / scrollHeight) * 100;
  const thumbHeightPct = Math.min(100, Math.max(minThumbPct, rawPct));
  const thumbTopPct = ratio * (100 - thumbHeightPct);

  return { scrollable, thumbHeightPct, thumbTopPct };
}

/**
 * Finds the array index into `ratios` corresponding to the active visible turn.
 */
export function findActiveTranscriptTurnIndex(
  ratios: readonly number[],
  scrollTop: number,
  scrollHeight: number,
  probeOffsetPx = 48
): number {
  if (ratios.length === 0 || scrollHeight <= 0) return 0;
  const probeRatio = Math.min(
    1,
    Math.max(0, (scrollTop + probeOffsetPx) / scrollHeight)
  );
  let active = 0;
  for (let i = 0; i < ratios.length; i++) {
    if (ratios[i] <= probeRatio) {
      active = i;
    } else {
      break;
    }
  }
  return active;
}

export type EvalMinimapStatus = "NONE" | "PASS" | "PARTIAL" | "FAIL" | "PENDING";

export interface TranscriptMinimapEntry {
  key: string;
  turnNumber: number;
  role: "user" | "assistant";
  snippet: string;
  status: EvalMinimapStatus;
}

export interface EvalTurnMinimapInput {
  turn: number;
  question: string;
  raw_response?: {
    text?: string;
    error?: string;
  };
  eval_review?: { status?: string };
  uat_review?: { status?: string };
}

function summarizeTranscriptText(
  raw: string | undefined | null,
  fallback: string,
  maxLen: number
): string {
  const collapsed = (raw || "").replace(/\s+/g, " ").trim();
  if (!collapsed) return fallback;
  return collapsed.length > maxLen
    ? `${collapsed.slice(0, maxLen - 1)}…`
    : collapsed;
}

function normalizeEvalStatus(status?: string): EvalMinimapStatus {
  const upper = (status || "PENDING").toUpperCase();
  if (upper === "PASS" || upper === "PARTIAL" || upper === "FAIL") {
    return upper;
  }
  return "PENDING";
}

/**
 * Extracts per-message entries (both user question and assistant response)
 * for the V2 chatbot-layout block minimap with short ~34-char snippets.
 */
export function buildTranscriptMinimapEntries(
  turns: readonly EvalTurnMinimapInput[],
  maxSnippetChars = 34
): TranscriptMinimapEntry[] {
  const entries: TranscriptMinimapEntry[] = [];

  for (const turn of turns) {
    entries.push({
      key: `${turn.turn}-u`,
      turnNumber: turn.turn,
      role: "user",
      snippet: summarizeTranscriptText(
        turn.question,
        `Turn ${turn.turn}`,
        maxSnippetChars
      ),
      status: "NONE",
    });

    const rev = turn.eval_review || turn.uat_review;
    const status = normalizeEvalStatus(rev?.status);
    const assistantText = turn.raw_response?.text?.trim()
      ? turn.raw_response.text
      : turn.raw_response?.error
      ? `Error: ${turn.raw_response.error}`
      : "";

    entries.push({
      key: `${turn.turn}-a`,
      turnNumber: turn.turn,
      role: "assistant",
      snippet: summarizeTranscriptText(
        assistantText,
        "Not evaluated yet",
        maxSnippetChars
      ),
      status,
    });
  }

  return entries;
}

/**
 * Computes a collision-free sliding window of turn labels anchored near the
 * cursor's vertical fraction so dense multi-turn transcripts never clamp/stack.
 */
export function computeTranscriptTurnWindow(opts: {
  ratios: readonly number[];
  cursorRatio: number;
  containerHeight: number;
  maxVisible?: number;
  rowStep?: number;
  edgePadding?: number;
}): TranscriptTurnWindow {
  const {
    ratios,
    cursorRatio,
    containerHeight,
    maxVisible = 10,
    rowStep = 20,
    edgePadding = 12,
  } = opts;

  const count = ratios.length;
  if (count === 0) {
    return { start: 0, end: 0, anchorTopPx: edgePadding, centerIndex: 0 };
  }

  const clampedCursor = Math.min(1, Math.max(0, cursorRatio));
  let centerIndex = 0;
  let bestDist = Infinity;
  for (let i = 0; i < count; i++) {
    const dist = Math.abs(ratios[i] - clampedCursor);
    if (dist < bestDist) {
      bestDist = dist;
      centerIndex = i;
    }
  }

  const usableHeight = Math.max(rowStep, containerHeight - edgePadding * 2);
  const fitLimit = Math.max(1, Math.floor(usableHeight / rowStep));
  const windowSize = Math.min(count, maxVisible, fitLimit);

  const half = Math.floor(windowSize / 2);
  let start = Math.max(0, centerIndex - half);
  const end = Math.min(count, start + windowSize);
  start = Math.max(0, end - windowSize);

  const sliceCount = end - start;
  const blockHeight = sliceCount * rowStep;
  const maxAnchorTop = Math.max(
    edgePadding,
    containerHeight - blockHeight - edgePadding
  );
  const desiredTop = clampedCursor * containerHeight - blockHeight / 2;
  const anchorTopPx = Math.min(maxAnchorTop, Math.max(edgePadding, desiredTop));

  return { start, end, anchorTopPx, centerIndex };
}

/**
 * Places compact pills at their exact track tick heights (`ratio * containerHeight`)
 * and nudges neighbors apart only when adjacent ticks sit closer than `minStep`.
 */
export function computeAlignedTranscriptPositions(
  ratios: readonly number[],
  containerHeight: number,
  minStep = 20,
  edgePadding = 12
): number[] {
  const n = ratios.length;
  if (n === 0) return [];

  const topBound = edgePadding;
  const botBound = Math.max(topBound, containerHeight - edgePadding);
  const ys = ratios.map((r) =>
    Math.min(botBound, Math.max(topBound, r * containerHeight))
  );

  for (let i = 1; i < n; i++) {
    if (ys[i] - ys[i - 1] < minStep) {
      ys[i] = ys[i - 1] + minStep;
    }
  }

  if (ys[n - 1] > botBound) {
    ys[n - 1] = botBound;
    for (let i = n - 2; i >= 0; i--) {
      if (ys[i + 1] - ys[i] < minStep) {
        ys[i] = ys[i + 1] - minStep;
      }
    }
  }

  return ys.map((y) => Math.min(botBound, Math.max(topBound, y)));
}

/**
 * Resolves the minimap canvas height in pixels, falling back to container
 * height minus header/inset chrome before the mounted canvas has been measured.
 */
export function resolveMinimapCanvasHeight(
  measuredCanvasHeight: number,
  containerHeight: number
): number {
  const raw =
    measuredCanvasHeight > 0 ? measuredCanvasHeight : containerHeight - 44;
  return Math.max(180, raw);
}

export interface ThrottledMeasureSchedulerOptions {
  onMeasure: () => void;
  throttleMs?: number;
  now?: () => number;
  scheduleRaf?: (cb: () => void) => number;
  cancelRaf?: (id: number) => void;
  setTimer?: (cb: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (id: ReturnType<typeof setTimeout>) => void;
}

export interface ThrottledMeasureScheduler {
  schedule: (immediate?: boolean) => void;
  markMeasured: () => void;
  dispose: () => void;
}

/**
 * Coalesces DOM measurement calls into animation frames and throttles rapid
 * streaming bursts while guaranteeing a trailing measurement after the last event.
 */
export function createThrottledMeasureScheduler(
  options: ThrottledMeasureSchedulerOptions
): ThrottledMeasureScheduler {
  const throttleMs = options.throttleMs ?? 80;
  const now =
    options.now ??
    (() => (typeof performance !== "undefined" ? performance.now() : Date.now()));
  const scheduleRaf =
    options.scheduleRaf ?? ((cb: () => void) => requestAnimationFrame(cb));
  const cancelRaf =
    options.cancelRaf ?? ((id: number) => cancelAnimationFrame(id));
  const setTimer =
    options.setTimer ??
    ((cb: () => void, ms: number) => setTimeout(cb, ms));
  const clearTimer =
    options.clearTimer ?? ((id: ReturnType<typeof setTimeout>) => clearTimeout(id));

  let rafId: number | null = null;
  let timerId: ReturnType<typeof setTimeout> | null = null;
  let lastRunAt = -Infinity;
  let disposed = false;

  const run = () => {
    rafId = null;
    if (disposed) return;
    lastRunAt = now();
    options.onMeasure();
  };

  return {
    schedule(immediate = false) {
      if (disposed) return;
      if (immediate) {
        if (timerId !== null) {
          clearTimer(timerId);
          timerId = null;
        }
        if (rafId === null) {
          rafId = scheduleRaf(run);
        }
        return;
      }

      if (rafId !== null) return;
      const elapsed = now() - lastRunAt;
      if (elapsed >= throttleMs) {
        rafId = scheduleRaf(run);
        return;
      }

      if (timerId === null) {
        const delay = Math.max(0, throttleMs - elapsed);
        timerId = setTimer(() => {
          timerId = null;
          if (!disposed && rafId === null) {
            rafId = scheduleRaf(run);
          }
        }, delay);
      }
    },
    markMeasured() {
      if (disposed) return;
      if (timerId !== null) {
        clearTimer(timerId);
        timerId = null;
      }
      if (rafId !== null) {
        cancelRaf(rafId);
        rafId = null;
      }
      lastRunAt = now();
    },
    dispose() {
      disposed = true;
      if (timerId !== null) {
        clearTimer(timerId);
        timerId = null;
      }
      if (rafId !== null) {
        cancelRaf(rafId);
        rafId = null;
      }
    },
  };
}

export interface ResizeObserverLike {
  observe: (target: Element) => void;
  unobserve?: (target: Element) => void;
  disconnect: () => void;
}

export interface MutationObserverLike {
  observe: (target: Node, options?: { childList?: boolean }) => void;
  disconnect: () => void;
}

export interface ObservableTranscriptContainer {
  parentElement: Element | null;
  children?: ArrayLike<Element> | Iterable<Element> | null;
  firstElementChild?: Element | null;
  addEventListener: (
    type: "scroll",
    listener: () => void,
    options?: { passive?: boolean }
  ) => void;
  removeEventListener: (type: "scroll", listener: () => void) => void;
}

export interface AttachTranscriptObserversOptions {
  el: ObservableTranscriptContainer;
  onScheduleMeasure: () => void;
  onScroll: () => void;
  createResizeObserver?: (callback: () => void) => ResizeObserverLike | null;
  createMutationObserver?: (callback: () => void) => MutationObserverLike | null;
  scheduleRaf?: (cb: () => void) => number;
  cancelRaf?: (id: number) => void;
}

function getInnerTranscriptTargets(el: ObservableTranscriptContainer): Element[] {
  if (el.children) {
    return Array.from(el.children);
  }
  return el.firstElementChild ? [el.firstElementChild] : [];
}

/**
 * Observes the scroll viewport, its parent wrapper, and all inner transcript
 * content children (`el.children` / `el.firstElementChild`) via ResizeObserver
 * plus childList MutationObserver so async KaTeX/Mermaid renders, streaming
 * growth, and filter updates re-measure boxes and scrollability reliably.
 */
export function attachTranscriptScrollObservers(
  options: AttachTranscriptObserversOptions
): { syncObservedTargets: () => void; dispose: () => void } {
  const { el, onScheduleMeasure, onScroll } = options;
  const scheduleRaf =
    options.scheduleRaf ?? ((cb: () => void) => requestAnimationFrame(cb));
  const cancelRaf =
    options.cancelRaf ?? ((id: number) => cancelAnimationFrame(id));
  const createResizeObserver =
    options.createResizeObserver ??
    ((cb: () => void) =>
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(cb) : null);
  const createMutationObserver =
    options.createMutationObserver ??
    ((cb: () => void) =>
      typeof MutationObserver !== "undefined" ? new MutationObserver(cb) : null);

  let observedParent: Element | null = el.parentElement;
  const observedChildren = new Set<Element>(getInnerTranscriptTargets(el));
  let scrollRafId: number | null = null;

  function syncObservedTargets() {
    if (!observer) return;
    const nextParent = el.parentElement;
    if (nextParent !== observedParent) {
      if (observedParent && observer.unobserve) {
        observer.unobserve(observedParent);
      }
      observedParent = nextParent;
      if (observedParent) observer.observe(observedParent);
    }

    const nextChildren = new Set(getInnerTranscriptTargets(el));
    for (const prevChild of Array.from(observedChildren)) {
      if (!nextChildren.has(prevChild)) {
        if (observer.unobserve) {
          observer.unobserve(prevChild);
        }
        observedChildren.delete(prevChild);
      }
    }
    for (const nextChild of nextChildren) {
      if (!observedChildren.has(nextChild)) {
        observer.observe(nextChild);
        observedChildren.add(nextChild);
      }
    }
  }

  const observer = createResizeObserver(() => {
    syncObservedTargets();
    onScheduleMeasure();
  });

  if (observer) {
    observer.observe(el as unknown as Element);
    if (observedParent) observer.observe(observedParent);
    for (const child of observedChildren) {
      observer.observe(child);
    }
  }

  const mutationObserver = createMutationObserver(() => {
    syncObservedTargets();
    onScheduleMeasure();
  });
  if (mutationObserver) {
    mutationObserver.observe(el as unknown as Node, { childList: true });
  }

  const handleScroll = () => {
    if (scrollRafId !== null) return;
    scrollRafId = scheduleRaf(() => {
      scrollRafId = null;
      onScroll();
    });
  };
  el.addEventListener("scroll", handleScroll, { passive: true });

  return {
    syncObservedTargets,
    dispose: () => {
      observer?.disconnect();
      mutationObserver?.disconnect();
      el.removeEventListener("scroll", handleScroll);
      if (scrollRafId !== null) {
        cancelRaf(scrollRafId);
        scrollRafId = null;
      }
    },
  };
}
