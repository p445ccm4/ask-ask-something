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

