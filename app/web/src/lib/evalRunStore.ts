import type {
  EvalCaseProgress,
  EvalJobMeta,
  EvalJobSseEvent,
  EvalLiveCaseResultEntry,
  EvalLiveTurnState,
  EvalSummaryStats,
  ToolEvent,
} from "./types.ts";

export const DEFAULT_EVAL_RUN_FLUSH_MS = 80;

export type EvalLiveJobStatus =
  | "idle"
  | "running"
  | "completed"
  | "failed"
  | "cancelled"
  | "interrupted";

export interface EvalCompletedCaseNotice {
  caseId: string;
  runIndex: number;
  nonce: number;
}

export interface EvalRunSnapshot {
  jobId: string | null;
  suiteId: string | null;
  runName: string;
  runNumber: number;
  status: EvalLiveJobStatus;
  runsRequested: number;
  caseIdsFilter: string;
  triggeredBy: string;
  totalCases: number;
  totalIterations: number;
  completedIterations: number;
  startedAt: number | null;
  finishedAt: number | null;
  summary: EvalSummaryStats | null;
  caseProgressByKey: Record<string, EvalCaseProgress>;
  caseProgressByCase: Record<string, EvalCaseProgress>;
  liveTurnsByKey: Record<string, Record<number, EvalLiveTurnState>>;
  caseResultsById: Record<string, EvalLiveCaseResultEntry>;
  lastCompletedCase: EvalCompletedCaseNotice | null;
  errorMessage: string | null;
  bannerDismissed: boolean;
}

export interface EvalRunStoreOptions {
  flushMs?: number;
}

export interface EvalRunStore {
  getSnapshot: () => EvalRunSnapshot;
  subscribe: (listener: () => void) => () => void;
  setStarting: (params: {
    jobId?: string | null;
    suiteId: string;
    runName?: string;
    runNumber?: number;
    runsRequested?: number;
    caseIdsFilter?: string;
    triggeredBy?: string;
    totalCases?: number;
  }) => void;
  seedFromMeta: (meta: EvalJobMeta | null | undefined) => void;
  applyEvent: (ev: EvalJobSseEvent) => void;
  dismissBanner: () => void;
  flush: () => void;
  reset: () => void;
  dispose: () => void;
}

export function caseRunKey(caseId: string, runIndex: number): string {
  return `${caseId}::${runIndex}`;
}

export function normalizeRunStatus(status?: string | null): EvalLiveJobStatus {
  const s = (status || "").toLowerCase();
  if (
    s === "running" ||
    s === "completed" ||
    s === "failed" ||
    s === "cancelled" ||
    s === "interrupted"
  ) {
    return s;
  }
  return "idle";
}

function stagePriority(stage?: string | null): number {
  const s = (stage || "").toLowerCase();
  if (s === "running_turn") return 4;
  if (s === "inspecting_artifacts") return 3;
  if (s === "judging") return 2;
  if (s === "creating_session" || s === "started") return 1;
  return 0;
}

function computeCaseProgressByCase(
  byKey: Record<string, EvalCaseProgress>
): Record<string, EvalCaseProgress> {
  const byCase: Record<string, EvalCaseProgress> = {};
  for (const prog of Object.values(byKey)) {
    const existing = byCase[prog.case_id];
    if (!existing) {
      byCase[prog.case_id] = prog;
      continue;
    }
    const nextPri = stagePriority(prog.stage);
    const curPri = stagePriority(existing.stage);
    if (
      nextPri > curPri ||
      (nextPri === curPri && prog.run_index < existing.run_index)
    ) {
      byCase[prog.case_id] = prog;
    }
  }
  return byCase;
}

function resolveRunNameLabel(
  name?: string | null,
  runNumber?: number | null,
  fallback = ""
): string {
  const clean = (name || "").trim();
  if (clean) return clean;
  if (typeof runNumber === "number" && runNumber > 0) {
    return `Run ${runNumber}`;
  }
  return fallback;
}

function emptySnapshot(): EvalRunSnapshot {
  return Object.freeze({
    jobId: null,
    suiteId: null,
    runName: "",
    runNumber: 0,
    status: "idle" as const,
    runsRequested: 1,
    caseIdsFilter: "",
    triggeredBy: "",
    totalCases: 0,
    totalIterations: 0,
    completedIterations: 0,
    startedAt: null,
    finishedAt: null,
    summary: null,
    caseProgressByKey: {},
    caseProgressByCase: {},
    liveTurnsByKey: {},
    caseResultsById: {},
    lastCompletedCase: null,
    errorMessage: null,
    bannerDismissed: false,
  });
}

function defaultLiveTurn(
  caseId: string,
  runIndex: number,
  turn: number
): EvalLiveTurnState {
  return {
    case_id: caseId,
    run_index: runIndex,
    turn,
    question: "",
    expected: "",
    expected_answer: "",
    expected_behavior: "",
    attachments: [],
    text: "",
    sources: [],
    tool_events: [],
    error: null,
    eval_review: null,
    streaming: true,
    reviewing: false,
  };
}

export function createEvalRunStore(
  options: EvalRunStoreOptions = {}
): EvalRunStore {
  const safeFlushMs =
    typeof options.flushMs === "number" &&
    Number.isFinite(options.flushMs) &&
    options.flushMs >= 0
      ? options.flushMs
      : DEFAULT_EVAL_RUN_FLUSH_MS;

  let state: EvalRunSnapshot = emptySnapshot();
  let publishedSnapshot: EvalRunSnapshot = state;
  let dirty = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let completedNonce = 0;
  const listeners = new Set<() => void>();

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const notifyListeners = () => {
    for (const listener of Array.from(listeners)) {
      listener();
    }
  };

  const flush = () => {
    clearTimer();
    if (!dirty) return;
    dirty = false;
    publishedSnapshot = Object.freeze({ ...state });
    notifyListeners();
  };

  const schedulePublish = (immediate: boolean) => {
    dirty = true;
    if (immediate || safeFlushMs === 0) {
      flush();
      return;
    }
    if (timer === null) {
      timer = setTimeout(() => {
        timer = null;
        flush();
      }, safeFlushMs);
    }
  };

  const setStarting: EvalRunStore["setStarting"] = ({
    jobId = null,
    suiteId,
    runName = "",
    runNumber = 0,
    runsRequested = 1,
    caseIdsFilter = "",
    triggeredBy = "",
    totalCases = 0,
  }) => {
    const runs = Math.max(1, Math.floor(runsRequested || 1));
    state = {
      jobId,
      suiteId,
      runName: resolveRunNameLabel(runName, runNumber),
      runNumber: runNumber || 0,
      status: "running",
      runsRequested: runs,
      caseIdsFilter,
      triggeredBy: triggeredBy.trim(),
      totalCases,
      totalIterations: totalCases * runs,
      completedIterations: 0,
      startedAt: Date.now() / 1000,
      finishedAt: null,
      summary: null,
      caseProgressByKey: {},
      caseProgressByCase: {},
      liveTurnsByKey: {},
      caseResultsById: {},
      lastCompletedCase: null,
      errorMessage: null,
      bannerDismissed: false,
    };
    schedulePublish(true);
  };

  const seedFromMeta: EvalRunStore["seedFromMeta"] = (meta) => {
    if (!meta) return;
    if (state.jobId === meta.job_id && state.status === "running") {
      // Avoid clobbering richer SSE state already streaming for the same job.
      return;
    }
    state = {
      ...emptySnapshot(),
      jobId: meta.job_id,
      suiteId: meta.suite_id,
      runName: resolveRunNameLabel(meta.name, meta.run_number),
      runNumber: meta.run_number || 0,
      status: normalizeRunStatus(meta.status),
      runsRequested: Math.max(1, meta.runs_requested || 1),
      caseIdsFilter: meta.case_ids_filter || "",
      triggeredBy: meta.triggered_by || "",
      totalCases: meta.total_cases || 0,
      totalIterations: meta.total_iterations || 0,
      completedIterations: meta.completed_iterations || 0,
      startedAt: meta.started_at ?? null,
      finishedAt: meta.finished_at ?? null,
      bannerDismissed: false,
    };
    schedulePublish(true);
  };

  const applyEvent: EvalRunStore["applyEvent"] = (ev) => {
    switch (ev.type) {
      case "snapshot": {
        const nextProgressByKey: Record<string, EvalCaseProgress> = {};
        for (const prog of ev.active_cases || []) {
          nextProgressByKey[caseRunKey(prog.case_id, prog.run_index)] = prog;
        }
        const nextLiveTurns: Record<
          string,
          Record<number, EvalLiveTurnState>
        > = {};
        for (const lt of ev.live_turns || []) {
          const key = caseRunKey(lt.case_id, lt.run_index);
          const map = nextLiveTurns[key]
            ? { ...nextLiveTurns[key] }
            : {};
          map[lt.turn] = {
            ...lt,
            sources: Array.isArray(lt.sources) ? [...lt.sources] : [],
            tool_events: Array.isArray(lt.tool_events)
              ? [...lt.tool_events]
              : [],
            streaming: Boolean(lt.streaming),
            reviewing: Boolean(lt.reviewing),
          };
          nextLiveTurns[key] = map;
        }
        const nextResults: Record<string, EvalLiveCaseResultEntry> = {};
        for (const entry of ev.case_results || []) {
          nextResults[entry.case_id] = {
            case_id: entry.case_id,
            case_summary: entry.case_summary,
            iterations: Array.isArray(entry.iterations)
              ? [...entry.iterations].sort((a, b) => a.run_index - b.run_index)
              : [],
          };
        }
        const nextStatus = normalizeRunStatus(ev.status);
        const sameJob = state.jobId === ev.job_id;
        const resolvedNum = ev.run_number ?? (sameJob ? state.runNumber : 0) ?? 0;
        const resolvedName = resolveRunNameLabel(
          ev.name,
          resolvedNum,
          sameJob ? state.runName : ""
        );
        state = {
          jobId: ev.job_id,
          suiteId: ev.suite_id,
          runName: resolvedName,
          runNumber: resolvedNum,
          status: nextStatus,
          runsRequested: Math.max(1, ev.runs_requested || 1),
          caseIdsFilter: ev.case_ids_filter || "",
          triggeredBy: ev.triggered_by ?? state.triggeredBy ?? "",
          totalCases: ev.total_cases || 0,
          totalIterations: ev.total_iterations || 0,
          completedIterations: ev.completed_iterations || 0,
          startedAt: ev.started_at ?? null,
          finishedAt: ev.finished_at ?? null,
          summary: ev.summary || null,
          caseProgressByKey: nextProgressByKey,
          caseProgressByCase: computeCaseProgressByCase(nextProgressByKey),
          liveTurnsByKey: nextLiveTurns,
          caseResultsById: nextResults,
          lastCompletedCase: state.lastCompletedCase,
          errorMessage:
            nextStatus === "failed" && state.jobId === ev.job_id
              ? state.errorMessage
              : null,
          bannerDismissed: nextStatus === "running" ? false : state.bannerDismissed,
        };
        schedulePublish(true);
        return;
      }

      case "case_progress": {
        const key = caseRunKey(ev.case_id, ev.run_index);
        const prevProg = state.caseProgressByKey[key];
        const prog: EvalCaseProgress = {
          case_id: ev.case_id,
          run_index: ev.run_index,
          total_runs: ev.total_runs,
          case_index: ev.case_index,
          total_cases: ev.total_cases,
          stage: ev.stage,
          current_turn: ev.current_turn ?? null,
          total_turns: ev.total_turns ?? null,
          started_at: ev.started_at ?? prevProg?.started_at ?? null,
        };
        const nextByKey = {
          ...state.caseProgressByKey,
          [key]: prog,
        };
        state = {
          ...state,
          totalCases: ev.total_cases || state.totalCases,
          totalIterations:
            (ev.total_cases || state.totalCases) *
            Math.max(1, ev.total_runs || state.runsRequested),
          caseProgressByKey: nextByKey,
          caseProgressByCase: computeCaseProgressByCase(nextByKey),
        };
        schedulePublish(false);
        return;
      }

      case "turn_started": {
        const key = caseRunKey(ev.case_id, ev.run_index);
        const prevMap = state.liveTurnsByKey[key] || {};
        const nextTurn: EvalLiveTurnState = {
          case_id: ev.case_id,
          run_index: ev.run_index,
          turn: ev.turn,
          question: ev.question || "",
          expected: ev.expected ?? "",
          expected_answer: ev.expected_answer ?? "",
          expected_behavior: ev.expected_behavior ?? "",
          attachments: ev.attachments ? [...ev.attachments] : [],
          text: "",
          sources: [],
          tool_events: [],
          error: null,
          eval_review: null,
          streaming: true,
          reviewing: false,
        };
        state = {
          ...state,
          liveTurnsByKey: {
            ...state.liveTurnsByKey,
            [key]: {
              ...prevMap,
              [ev.turn]: nextTurn,
            },
          },
        };
        schedulePublish(false);
        return;
      }

      case "turn_reset": {
        const key = caseRunKey(ev.case_id, ev.run_index);
        const prevMap = state.liveTurnsByKey[key] || {};
        const existing =
          prevMap[ev.turn] ||
          defaultLiveTurn(ev.case_id, ev.run_index, ev.turn);
        state = {
          ...state,
          liveTurnsByKey: {
            ...state.liveTurnsByKey,
            [key]: {
              ...prevMap,
              [ev.turn]: {
                ...existing,
                text: "",
                sources: [],
                tool_events: [],
                error: null,
                streaming: true,
                reviewing: false,
              },
            },
          },
        };
        schedulePublish(false);
        return;
      }

      case "turn_delta": {
        if (!ev.delta) return;
        const key = caseRunKey(ev.case_id, ev.run_index);
        const prevMap = state.liveTurnsByKey[key] || {};
        const existing =
          prevMap[ev.turn] ||
          defaultLiveTurn(ev.case_id, ev.run_index, ev.turn);
        const curText = existing.text || "";
        const offset =
          typeof ev.offset === "number" && ev.offset >= 0
            ? ev.offset
            : curText.length;

        let nextText = curText;
        if (curText.length >= offset + ev.delta.length) {
          // Already reflected in snapshot replay; ignore duplicate chunk.
          return;
        } else if (curText.length > offset) {
          nextText = curText + ev.delta.slice(curText.length - offset);
        } else {
          nextText = curText + ev.delta;
        }

        state = {
          ...state,
          liveTurnsByKey: {
            ...state.liveTurnsByKey,
            [key]: {
              ...prevMap,
              [ev.turn]: {
                ...existing,
                text: nextText,
                streaming: true,
              },
            },
          },
        };
        schedulePublish(false);
        return;
      }

      case "turn_tool_event": {
        const key = caseRunKey(ev.case_id, ev.run_index);
        const prevMap = state.liveTurnsByKey[key] || {};
        const existing =
          prevMap[ev.turn] ||
          defaultLiveTurn(ev.case_id, ev.run_index, ev.turn);
        const prevEvents: ToolEvent[] = existing.tool_events || [];
        state = {
          ...state,
          liveTurnsByKey: {
            ...state.liveTurnsByKey,
            [key]: {
              ...prevMap,
              [ev.turn]: {
                ...existing,
                tool_events: [...prevEvents, ev.event],
                streaming: true,
              },
            },
          },
        };
        schedulePublish(false);
        return;
      }

      case "turn_sources": {
        const key = caseRunKey(ev.case_id, ev.run_index);
        const prevMap = state.liveTurnsByKey[key] || {};
        const existing =
          prevMap[ev.turn] ||
          defaultLiveTurn(ev.case_id, ev.run_index, ev.turn);
        state = {
          ...state,
          liveTurnsByKey: {
            ...state.liveTurnsByKey,
            [key]: {
              ...prevMap,
              [ev.turn]: {
                ...existing,
                sources: [...(ev.sources || [])],
              },
            },
          },
        };
        schedulePublish(false);
        return;
      }

      case "turn_completed": {
        const key = caseRunKey(ev.case_id, ev.run_index);
        const prevMap = state.liveTurnsByKey[key] || {};
        const existing =
          prevMap[ev.turn] ||
          defaultLiveTurn(ev.case_id, ev.run_index, ev.turn);
        state = {
          ...state,
          liveTurnsByKey: {
            ...state.liveTurnsByKey,
            [key]: {
              ...prevMap,
              [ev.turn]: {
                ...existing,
                text: ev.text ?? existing.text,
                sources: Array.isArray(ev.sources)
                  ? [...ev.sources]
                  : existing.sources,
                tool_events: Array.isArray(ev.tool_events)
                  ? [...ev.tool_events]
                  : existing.tool_events,
                error: ev.error ?? null,
                eval_review: ev.eval_review ?? existing.eval_review,
                streaming: false,
                reviewing:
                  typeof ev.reviewing === "boolean"
                    ? ev.reviewing
                    : Boolean(existing.reviewing),
              },
            },
          },
        };
        schedulePublish(false);
        return;
      }

      case "turn_review_started": {
        const key = caseRunKey(ev.case_id, ev.run_index);
        const prevMap = state.liveTurnsByKey[key] || {};
        const existing =
          prevMap[ev.turn] ||
          defaultLiveTurn(ev.case_id, ev.run_index, ev.turn);
        state = {
          ...state,
          liveTurnsByKey: {
            ...state.liveTurnsByKey,
            [key]: {
              ...prevMap,
              [ev.turn]: {
                ...existing,
                streaming: false,
                reviewing: true,
              },
            },
          },
        };
        schedulePublish(false);
        return;
      }

      case "turn_reviewed": {
        const key = caseRunKey(ev.case_id, ev.run_index);
        const prevMap = state.liveTurnsByKey[key] || {};
        const existing =
          prevMap[ev.turn] ||
          defaultLiveTurn(ev.case_id, ev.run_index, ev.turn);
        state = {
          ...state,
          liveTurnsByKey: {
            ...state.liveTurnsByKey,
            [key]: {
              ...prevMap,
              [ev.turn]: {
                ...existing,
                eval_review: ev.eval_review ?? existing.eval_review,
                streaming: false,
                reviewing: false,
              },
            },
          },
        };
        schedulePublish(true);
        return;
      }

      case "case_result": {
        const key = caseRunKey(ev.case_id, ev.run_index);
        const nextProgressByKey = { ...state.caseProgressByKey };
        delete nextProgressByKey[key];
        const nextLiveTurnsByKey = { ...state.liveTurnsByKey };
        delete nextLiveTurnsByKey[key];

        const prevEntry = state.caseResultsById[ev.case_id];
        const prevIters = prevEntry ? prevEntry.iterations : [];
        const nextIters = prevIters.filter(
          (it) => it.run_index !== ev.run_index
        );
        nextIters.push(ev.iteration_review);
        nextIters.sort((a, b) => a.run_index - b.run_index);

        state = {
          ...state,
          completedIterations: ev.completed_iterations,
          summary: ev.summary || state.summary,
          caseProgressByKey: nextProgressByKey,
          caseProgressByCase: computeCaseProgressByCase(nextProgressByKey),
          liveTurnsByKey: nextLiveTurnsByKey,
          caseResultsById: {
            ...state.caseResultsById,
            [ev.case_id]: {
              case_id: ev.case_id,
              case_summary: ev.case_summary,
              iterations: nextIters,
            },
          },
          lastCompletedCase: {
            caseId: ev.case_id,
            runIndex: ev.run_index,
            nonce: ++completedNonce,
          },
        };
        schedulePublish(true);
        return;
      }

      case "done": {
        const nextStatus = normalizeRunStatus(ev.status);
        state = {
          ...state,
          status: nextStatus,
          finishedAt: state.finishedAt ?? Date.now() / 1000,
          summary: ev.summary || state.summary,
          errorMessage: nextStatus === "completed" ? null : state.errorMessage,
          caseProgressByKey: {},
          caseProgressByCase: {},
          liveTurnsByKey: {},
        };
        schedulePublish(true);
        return;
      }

      case "error": {
        const msg = String(
          ev.detail || ev.message || ev.line || "Test run failed"
        ).trim();
        state = {
          ...state,
          errorMessage: msg || "Test run failed",
        };
        schedulePublish(true);
        return;
      }

      case "log":
      default:
        return;
    }
  };

  const dismissBanner = () => {
    if (state.bannerDismissed) return;
    state = { ...state, bannerDismissed: true };
    schedulePublish(true);
  };

  const reset = () => {
    clearTimer();
    dirty = false;
    state = emptySnapshot();
    publishedSnapshot = state;
    notifyListeners();
  };

  const dispose = () => {
    clearTimer();
  };

  const getSnapshot = () => publishedSnapshot;

  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  return {
    getSnapshot,
    subscribe,
    setStarting,
    seedFromMeta,
    applyEvent,
    dismissBanner,
    flush,
    reset,
    dispose,
  };
}
