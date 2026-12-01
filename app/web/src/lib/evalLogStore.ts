export const MAX_EVAL_LOG_LINES = 1000;
export const DEFAULT_EVAL_LOG_FLUSH_MS = 80;

export interface CappedLogLinesResult {
  lines: string[];
  truncatedCount: number;
  totalCount: number;
}

export interface EvalLogStoreOptions {
  flushMs?: number;
  maxLines?: number;
}

export interface EvalLogStore {
  getSnapshot: () => CappedLogLinesResult;
  subscribe: (listener: () => void) => () => void;
  push: (line: string) => void;
  pushImmediate: (line: string) => void;
  flush: () => void;
  reset: (initialLines?: readonly string[]) => void;
  dispose: () => void;
}

const EMPTY_LOG_SNAPSHOT: CappedLogLinesResult = Object.freeze({
  lines: [],
  truncatedCount: 0,
  totalCount: 0,
});

export function capLogLines(
  lines: readonly string[],
  maxLines: number = MAX_EVAL_LOG_LINES
): CappedLogLinesResult {
  const safeMax =
    Number.isFinite(maxLines) && maxLines > 0
      ? Math.floor(maxLines)
      : MAX_EVAL_LOG_LINES;
  const totalCount = lines.length;
  if (totalCount === 0) {
    return EMPTY_LOG_SNAPSHOT;
  }
  if (totalCount <= safeMax) {
    return {
      lines: Array.from(lines),
      truncatedCount: 0,
      totalCount,
    };
  }
  const truncatedCount = totalCount - safeMax;
  return {
    lines: lines.slice(truncatedCount),
    truncatedCount,
    totalCount,
  };
}

export function createEvalLogStore(
  options: EvalLogStoreOptions = {}
): EvalLogStore {
  const safeFlushMs =
    typeof options.flushMs === "number" &&
    Number.isFinite(options.flushMs) &&
    options.flushMs >= 0
      ? options.flushMs
      : DEFAULT_EVAL_LOG_FLUSH_MS;
  const safeMaxLines =
    typeof options.maxLines === "number" &&
    Number.isFinite(options.maxLines) &&
    options.maxLines > 0
      ? Math.floor(options.maxLines)
      : MAX_EVAL_LOG_LINES;

  let snapshot: CappedLogLinesResult = EMPTY_LOG_SNAPSHOT;
  let pending: string[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  const listeners = new Set<() => void>();

  const clearFlushTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const notify = () => {
    for (const listener of Array.from(listeners)) {
      listener();
    }
  };

  const flush = () => {
    clearFlushTimer();
    if (pending.length === 0) return;

    const incoming = pending;
    pending = [];

    const totalCount = snapshot.totalCount + incoming.length;
    const combinedLength = snapshot.lines.length + incoming.length;

    let nextLines: string[];
    let nextTruncatedCount: number;

    if (combinedLength <= safeMaxLines) {
      nextLines = [...snapshot.lines, ...incoming];
      nextTruncatedCount = snapshot.truncatedCount;
    } else if (incoming.length >= safeMaxLines) {
      nextLines = incoming.slice(incoming.length - safeMaxLines);
      nextTruncatedCount = totalCount - safeMaxLines;
    } else {
      const keepFromSnapshot = safeMaxLines - incoming.length;
      const droppedFromSnapshot = snapshot.lines.length - keepFromSnapshot;
      nextLines = [...snapshot.lines.slice(droppedFromSnapshot), ...incoming];
      nextTruncatedCount = snapshot.truncatedCount + droppedFromSnapshot;
    }

    snapshot = {
      lines: nextLines,
      truncatedCount: nextTruncatedCount,
      totalCount,
    };
    notify();
  };

  const push = (line: string) => {
    pending.push(line);
    if (timer === null) {
      timer = setTimeout(() => {
        timer = null;
        flush();
      }, safeFlushMs);
    }
  };

  const pushImmediate = (line: string) => {
    pending.push(line);
    flush();
  };

  const reset = (initialLines: readonly string[] = []) => {
    clearFlushTimer();
    pending = [];
    if (
      initialLines.length === 0 &&
      snapshot.totalCount === 0 &&
      snapshot.lines.length === 0 &&
      snapshot.truncatedCount === 0
    ) {
      return;
    }
    snapshot = capLogLines(initialLines, safeMaxLines);
    notify();
  };

  const dispose = () => {
    clearFlushTimer();
    pending = [];
  };

  const getSnapshot = () => snapshot;

  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  return {
    getSnapshot,
    subscribe,
    push,
    pushImmediate,
    flush,
    reset,
    dispose,
  };
}
