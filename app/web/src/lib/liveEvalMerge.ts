import { caseRunKey, type EvalRunSnapshot } from "./evalRunStore.ts";
import type {
  EvalCaseDetail,
  EvalCaseIteration,
  EvalCaseProgress,
  EvalCaseSummary,
  EvalLiveCaseResultEntry,
  EvalLiveTurnState,
  EvalSummaryStats,
  EvalTurnResult,
} from "./types.ts";

export interface LiveMergedEvalCaseSummary extends EvalCaseSummary {
  liveProgress?: EvalCaseProgress | null;
}

function findEntryCaseInsensitive<T>(
  record: Record<string, T>,
  caseId: string
): T | undefined {
  if (Object.prototype.hasOwnProperty.call(record, caseId)) {
    return record[caseId];
  }
  const lower = caseId.toLowerCase();
  for (const [key, val] of Object.entries(record)) {
    if (key.toLowerCase() === lower) {
      return val;
    }
  }
  return undefined;
}

function collectRunIndicesForCase(
  detail: EvalCaseDetail,
  liveSnapshot: EvalRunSnapshot,
  liveResult?: EvalLiveCaseResultEntry
): number[] {
  const cidLower = detail.id.toLowerCase();
  const runSet = new Set<number>();

  for (const it of detail.iterations || []) {
    if (typeof it.run_index === "number") {
      runSet.add(it.run_index);
    }
  }
  for (const it of liveResult?.iterations || []) {
    if (typeof it.run_index === "number") {
      runSet.add(it.run_index);
    }
  }
  for (const prog of Object.values(liveSnapshot.caseProgressByKey)) {
    if (prog.case_id.toLowerCase() === cidLower) {
      runSet.add(prog.run_index);
    }
  }
  for (const tMap of Object.values(liveSnapshot.liveTurnsByKey)) {
    const first = Object.values(tMap)[0];
    if (first && first.case_id.toLowerCase() === cidLower) {
      runSet.add(first.run_index);
    }
  }
  return Array.from(runSet).sort((a, b) => a - b);
}

function findProgressForCaseRun(
  liveSnapshot: EvalRunSnapshot,
  caseId: string,
  runIndex: number
): EvalCaseProgress | undefined {
  const exact = liveSnapshot.caseProgressByKey[caseRunKey(caseId, runIndex)];
  if (exact) return exact;
  const lower = caseId.toLowerCase();
  return Object.values(liveSnapshot.caseProgressByKey).find(
    (p) => p.case_id.toLowerCase() === lower && p.run_index === runIndex
  );
}

function findLiveTurnsForCaseRun(
  liveSnapshot: EvalRunSnapshot,
  caseId: string,
  runIndex: number
): Record<number, EvalLiveTurnState> | undefined {
  const exact = liveSnapshot.liveTurnsByKey[caseRunKey(caseId, runIndex)];
  if (exact) return exact;
  const lower = caseId.toLowerCase();
  for (const tMap of Object.values(liveSnapshot.liveTurnsByKey)) {
    const first = Object.values(tMap)[0];
    if (
      first &&
      first.case_id.toLowerCase() === lower &&
      first.run_index === runIndex
    ) {
      return tMap;
    }
  }
  return undefined;
}

export function formatCaseProgressBadge(
  progress: EvalCaseProgress | null | undefined
): string {
  if (!progress) return "";
  const stage = (progress.stage || "").toLowerCase();
  let stageText = "Running";
  if (stage === "running_turn") {
    const cur = progress.current_turn || 1;
    const total = progress.total_turns;
    stageText = total ? `T${cur}/${total}` : `T${cur}`;
  } else if (stage === "creating_session") {
    stageText = "Setup";
  } else if (stage === "inspecting_artifacts") {
    stageText = "Inspect";
  } else if (stage === "judging") {
    stageText = "Judging";
  } else if (stage === "started") {
    stageText = "Starting";
  }

  if ((progress.total_runs || 1) > 1) {
    return `R${progress.run_index} · ${stageText}`;
  }
  return stageText;
}

export function getLiveCaseProgressPct(
  progress: EvalCaseProgress | null | undefined
): number {
  if (!progress) return 0;
  const stage = (progress.stage || "").toLowerCase();
  if (stage === "started") return 6;
  if (stage === "creating_session") return 12;
  if (stage === "running_turn") {
    const cur = Math.max(1, progress.current_turn || 1);
    const total = Math.max(cur, progress.total_turns || 1);
    return Math.min(78, 16 + Math.round((cur / total) * 62));
  }
  if (stage === "inspecting_artifacts") return 85;
  if (stage === "judging") return 93;
  return 18;
}

export interface LiveCaseActivityInfo {
  pct: number;
  subtitle: string;
  reviewingTurnsCount: number;
  startedAt: number | null;
}

export function getLiveCaseActivityInfo(
  liveSnapshot: EvalRunSnapshot,
  caseId: string,
  progress: EvalCaseProgress | null | undefined,
  fallbackTurns?: readonly EvalTurnResult[]
): LiveCaseActivityInfo {
  if (!progress) {
    return {
      pct: 0,
      subtitle: "",
      reviewingTurnsCount: 0,
      startedAt: null,
    };
  }
  const pct = getLiveCaseProgressPct(progress);
  const tMap = findLiveTurnsForCaseRun(
    liveSnapshot,
    caseId,
    progress.run_index
  );
  const turns: EvalLiveTurnState[] = tMap
    ? Object.values(tMap).sort((a, b) => a.turn - b.turn)
    : (fallbackTurns || []).map((t) => ({
        case_id: caseId,
        run_index: progress.run_index,
        turn: t.turn,
        question: t.question,
        text: t.raw_response?.text || "",
        sources: t.raw_response?.sources || [],
        tool_events: t.raw_response?.tool_events || [],
        eval_review: t.eval_review ?? null,
        streaming: Boolean(t.streaming),
        reviewing: Boolean(t.reviewing),
      }));
  const reviewingTurnsCount = turns.filter((t) => Boolean(t.reviewing)).length;

  const activeTurn =
    (progress.current_turn && tMap ? tMap[progress.current_turn] : undefined) ??
    (progress.current_turn
      ? turns.find((t) => t.turn === progress.current_turn)
      : undefined) ??
    turns.find((t) => t.streaming) ??
    turns[turns.length - 1];

  const stage = (progress.stage || "").toLowerCase();
  let subtitle = "Starting case...";

  if (stage === "creating_session") {
    subtitle = "Creating agent session...";
  } else if (stage === "inspecting_artifacts") {
    subtitle = "Inspecting session & artifacts...";
  } else if (stage === "judging") {
    subtitle =
      reviewingTurnsCount > 1
        ? `AI reviewing ${reviewingTurnsCount} turns...`
        : "AI reviewing responses...";
  } else if (activeTurn) {
    const toolEvents = activeTurn.tool_events || [];
    const lastTool =
      toolEvents.length > 0 ? toolEvents[toolEvents.length - 1] : undefined;
    const lastToolAny = lastTool as
      | (typeof lastTool & {
          status?: string;
          kind?: string;
          tool_name?: string;
        })
      | undefined;
    const isToolRunning =
      Boolean(lastTool) &&
      activeTurn.streaming &&
      String(lastToolAny?.status || "").toLowerCase() !== "done" &&
      String(lastTool?.type || "").toLowerCase() !== "tool_result" &&
      String(lastToolAny?.kind || "").toLowerCase() !== "tool_result";

    if (isToolRunning && lastTool) {
      const toolLabel = String(
        lastTool.name || lastToolAny?.tool_name || "tool"
      );
      subtitle = `Running tool: ${toolLabel}`;
    } else if (activeTurn.text && activeTurn.text.trim()) {
      const lines = activeTurn.text
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      const tail = (lines[lines.length - 1] || "").replace(/\s+/g, " ");
      subtitle = tail.length > 72 ? `${tail.slice(0, 71)}...` : tail;
    } else if (activeTurn.reviewing) {
      subtitle = `AI reviewing Turn ${activeTurn.turn}...`;
    } else {
      subtitle = "Waiting for agent response...";
    }
  } else if (stage === "running_turn") {
    subtitle = "Waiting for agent response...";
  }

  return {
    pct,
    subtitle,
    reviewingTurnsCount,
    startedAt: progress.started_at ?? null,
  };
}

export function getLiveSummaryOrFallback(
  liveSnapshot: EvalRunSnapshot,
  overviewSummary: EvalSummaryStats | null | undefined,
  isViewingLiveRun: boolean
): EvalSummaryStats | null {
  if (!isViewingLiveRun) {
    return overviewSummary ?? null;
  }
  if (liveSnapshot.summary) {
    return liveSnapshot.summary;
  }
  if (
    overviewSummary?.job_id &&
    liveSnapshot.jobId &&
    overviewSummary.job_id === liveSnapshot.jobId
  ) {
    return overviewSummary;
  }
  // Initial starting state before SSE snapshot arrives: show clean zeroed stats
  // instead of flashing the prior completed run's metrics.
  const totalCases =
    liveSnapshot.totalCases || overviewSummary?.total_cases || 0;
  return {
    job_id: liveSnapshot.jobId,
    total_cases: totalCases,
    evaluated_cases: 0,
    pass_count: 0,
    partial_count: 0,
    fail_count: 0,
    flaky_count: 0,
    total_score: 0,
    score_pct: 0,
    mean_score_pct: 0,
    stddev_score_pct: 0,
    pass_at_k_count: 0,
    pass_at_k_pct: 0,
    pass_all_k_count: 0,
    pass_all_k_pct: 0,
    runs_requested: liveSnapshot.runsRequested || 1,
    completed_runs: 0,
    completed_iterations: 0,
    per_run: [],
    failing_ids: [],
    updated_at: null,
  };
}

export function deriveLiveProgressFromDetail(
  detail: EvalCaseDetail | null | undefined,
  selectedIterRun: number | null,
  liveStatus: string,
  totalCasesHint = 0,
  runsRequestedHint = 1
): EvalCaseProgress | null {
  if (!detail || (liveStatus || "").toLowerCase() !== "running") {
    return null;
  }
  const iters = detail.iterations || [];
  const activeIter =
    selectedIterRun !== null
      ? iters.find((it) => it.run_index === selectedIterRun) || iters[0] || null
      : iters[0] || null;
  const turns = activeIter?.turns || detail.turns || [];
  const streamingTurn = turns.find((t) => Boolean(t.streaming));
  const reviewingTurn = turns.find((t) => Boolean(t.reviewing));
  const iterStatus = (
    activeIter?.status ||
    detail.eval_review?.status ||
    "PENDING"
  ).toUpperCase();
  const hasActiveStage = Boolean(activeIter?.live_stage);
  const isAlreadyFinal =
    (iterStatus === "PASS" || iterStatus === "PARTIAL" || iterStatus === "FAIL") &&
    !hasActiveStage &&
    !streamingTurn &&
    !reviewingTurn;
  if (isAlreadyFinal) {
    return null;
  }

  const runIndex = activeIter?.run_index || 1;
  const totalRuns = Math.max(1, runsRequestedHint || iters.length || 1);
  const totalTurns =
    activeIter?.total_turns ?? detail.turn_count ?? (turns.length || null);
  const startedAt = activeIter?.started_at ?? null;

  if (activeIter?.live_stage) {
    return {
      case_id: detail.id,
      run_index: runIndex,
      total_runs: totalRuns,
      case_index: Math.max(0, (detail.sort_order || 1) - 1),
      total_cases: totalCasesHint,
      stage: activeIter.live_stage,
      current_turn: activeIter.current_turn ?? streamingTurn?.turn ?? null,
      total_turns: totalTurns,
      started_at: startedAt,
    };
  }

  if (streamingTurn) {
    return {
      case_id: detail.id,
      run_index: runIndex,
      total_runs: totalRuns,
      case_index: Math.max(0, (detail.sort_order || 1) - 1),
      total_cases: totalCasesHint,
      stage: "running_turn",
      current_turn: streamingTurn.turn,
      total_turns: totalTurns,
      started_at: startedAt,
    };
  }

  if (reviewingTurn) {
    return {
      case_id: detail.id,
      run_index: runIndex,
      total_runs: totalRuns,
      case_index: Math.max(0, (detail.sort_order || 1) - 1),
      total_cases: totalCasesHint,
      stage: "judging",
      current_turn: reviewingTurn.turn,
      total_turns: totalTurns,
      started_at: startedAt,
    };
  }

  return null;
}

export function applySelectedCaseFallbackProgress(
  cases: readonly LiveMergedEvalCaseSummary[],
  selectedCaseId: string,
  fallbackProgress: EvalCaseProgress | null | undefined,
  isViewingLiveRun: boolean
): LiveMergedEvalCaseSummary[] {
  if (!isViewingLiveRun || !selectedCaseId || !fallbackProgress) {
    return cases as LiveMergedEvalCaseSummary[];
  }
  const targetLower = selectedCaseId.toLowerCase();
  let changed = false;
  const next = cases.map((c) => {
    if (c.id.toLowerCase() !== targetLower) {
      return c;
    }
    if (c.liveProgress || (c.status || "PENDING").toUpperCase() !== "PENDING") {
      return c;
    }
    changed = true;
    return {
      ...c,
      liveProgress: fallbackProgress,
    };
  });
  return changed ? next : (cases as LiveMergedEvalCaseSummary[]);
}

export function mergeLiveCases(
  cases: readonly EvalCaseSummary[],
  liveSnapshot: EvalRunSnapshot,
  isViewingLiveRun: boolean
): LiveMergedEvalCaseSummary[] {
  if (!isViewingLiveRun) {
    return cases as LiveMergedEvalCaseSummary[];
  }

  const activeJobId = liveSnapshot.jobId;
  return cases.map((c) => {
    const liveResult = findEntryCaseInsensitive(
      liveSnapshot.caseResultsById,
      c.id
    );
    const liveProgress = findEntryCaseInsensitive(
      liveSnapshot.caseProgressByCase,
      c.id
    );

    if (liveResult) {
      const cs = liveResult.case_summary;
      return {
        ...c,
        job_id: activeJobId ?? c.job_id,
        status: cs.status,
        score: cs.score,
        notes: cs.notes,
        runs_count: cs.runs_count,
        run_pass_count: cs.run_pass_count,
        run_partial_count: cs.run_partial_count,
        run_fail_count: cs.run_fail_count,
        mean_score: cs.mean_score,
        stddev_score: cs.stddev_score,
        is_flaky: cs.is_flaky,
        updated_at: cs.updated_at ?? c.updated_at,
        has_edited_expectations: false,
        liveProgress: liveProgress ?? null,
      };
    }

    // While page re-fetch for job_id=activeJobId is still in flight, avoid
    // displaying stale PASS/FAIL badges from an older job_id.
    const isStaleOtherJob = Boolean(activeJobId && c.job_id !== activeJobId);
    if (isStaleOtherJob) {
      return {
        ...c,
        job_id: activeJobId,
        status: "PENDING",
        score: null,
        notes: "",
        runs_count: 0,
        run_pass_count: 0,
        run_partial_count: 0,
        run_fail_count: 0,
        mean_score: null,
        stddev_score: 0,
        is_flaky: false,
        has_edited_expectations: false,
        liveProgress: liveProgress ?? null,
      };
    }

    const effectiveProgress = liveProgress ?? c.live_progress ?? null;
    if (effectiveProgress) {
      return {
        ...c,
        liveProgress: effectiveProgress,
      };
    }

    return c;
  });
}

function mergeTurnsWithLiveMap(
  baseTurns: readonly EvalTurnResult[],
  liveMap: Record<number, EvalLiveTurnState> | undefined
): EvalTurnResult[] {
  if (!liveMap || Object.keys(liveMap).length === 0) {
    return baseTurns.map((t) => ({ ...t }));
  }

  const merged: EvalTurnResult[] = [];
  const seenTurns = new Set<number>();

  baseTurns.forEach((bt, idx) => {
    const tNum = bt.turn || idx + 1;
    seenTurns.add(tNum);
    const lt = liveMap[tNum];
    if (!lt) {
      merged.push({ ...bt });
      return;
    }
    merged.push({
      ...bt,
      turn: tNum,
      question: lt.question || bt.question,
      expected:
        typeof lt.expected === "string" && lt.expected
          ? lt.expected
          : bt.expected,
      expected_answer: lt.expected_answer || bt.expected_answer,
      expected_behavior: lt.expected_behavior || bt.expected_behavior,
      attachments:
        lt.attachments && lt.attachments.length > 0
          ? lt.attachments
          : bt.attachments,
      raw_response: {
        ...(bt.raw_response || {}),
        text: lt.text || "",
        sources: lt.sources ? [...lt.sources] : [],
        tool_events: lt.tool_events ? [...lt.tool_events] : [],
        ...(lt.error ? { error: lt.error } : {}),
      },
      eval_review:
        lt.eval_review ??
        (lt.streaming || lt.reviewing
          ? { status: "PENDING", score: 0, notes: "" }
          : bt.eval_review ?? { status: "PENDING", score: 0, notes: "" }),
      expectation_edited: false,
      streaming: Boolean(lt.streaming),
      reviewing: Boolean(lt.reviewing),
    });
  });

  const extraTurnNums = Object.keys(liveMap)
    .map((k) => Number(k))
    .filter((n) => Number.isFinite(n) && !seenTurns.has(n))
    .sort((a, b) => a - b);

  for (const tNum of extraTurnNums) {
    const lt = liveMap[tNum];
    merged.push({
      turn: tNum,
      question: lt.question || "",
      expected: lt.expected || "",
      expected_answer: lt.expected_answer || "",
      expected_behavior: lt.expected_behavior || "",
      attachments: lt.attachments ? [...lt.attachments] : [],
      raw_response: {
        text: lt.text || "",
        sources: lt.sources ? [...lt.sources] : [],
        tool_events: lt.tool_events ? [...lt.tool_events] : [],
        ...(lt.error ? { error: lt.error } : {}),
      },
      eval_review: lt.eval_review ?? {
        status: "PENDING",
        score: 0,
        notes: "",
      },
      expectation_edited: false,
      streaming: Boolean(lt.streaming),
      reviewing: Boolean(lt.reviewing),
    });
  }

  return merged;
}

export function mergeLiveCaseDetail(
  detail: EvalCaseDetail | null,
  liveSnapshot: EvalRunSnapshot,
  isViewingLiveRun: boolean
): EvalCaseDetail | null {
  if (!detail || !isViewingLiveRun) {
    return detail;
  }

  const isStaleOtherJobDetail = Boolean(
    liveSnapshot.jobId &&
      detail.job_id &&
      detail.job_id !== liveSnapshot.jobId
  );
  const effectiveDetail: EvalCaseDetail = isStaleOtherJobDetail
    ? {
        ...detail,
        job_id: liveSnapshot.jobId,
        eval_review: { status: "PENDING", score: 0, notes: "" },
        runs_count: 0,
        run_pass_count: 0,
        run_partial_count: 0,
        run_fail_count: 0,
        mean_score: null,
        stddev_score: 0,
        is_flaky: false,
        iterations: [],
        turns: (detail.turns || []).map((t) => ({
          turn: t.turn,
          question: t.question,
          expected: t.expected,
          expected_answer: t.expected_answer,
          expected_behavior: t.expected_behavior,
          attachments: t.attachments,
          expectation_edited: false,
        })),
      }
    : detail;

  const liveResult = findEntryCaseInsensitive(
    liveSnapshot.caseResultsById,
    effectiveDetail.id
  );
  const runIndices = collectRunIndicesForCase(
    effectiveDetail,
    liveSnapshot,
    liveResult
  );
  if (runIndices.length === 0 && !liveResult) {
    return effectiveDetail;
  }

  const baseTurns = effectiveDetail.turns || [];
  const existingByRun = new Map<number, EvalCaseIteration>();
  for (const it of effectiveDetail.iterations || []) {
    existingByRun.set(it.run_index, it);
  }
  const liveIterByRun = new Map(
    (liveResult?.iterations || []).map((it) => [it.run_index, it])
  );

  const mergedIterations: EvalCaseIteration[] = [];

  for (const rIdx of runIndices) {
    const existing = existingByRun.get(rIdx);
    const liveIter = liveIterByRun.get(rIdx);
    const liveTurnMap = findLiveTurnsForCaseRun(liveSnapshot, detail.id, rIdx);
    const activeProg = findProgressForCaseRun(liveSnapshot, detail.id, rIdx);

    if (liveTurnMap || activeProg) {
      const seedTurns = existing?.turns?.length ? existing.turns : baseTurns;
      const mergedTurns = mergeTurnsWithLiveMap(seedTurns, liveTurnMap);
      const review = liveIter
        ? {
            status: liveIter.status,
            score: liveIter.score,
            notes: liveIter.notes,
          }
        : existing?.eval_review || { status: "PENDING", score: 0, notes: "" };

      mergedIterations.push({
        run_index: rIdx,
        status: liveIter?.status || existing?.status || "PENDING",
        score: liveIter?.score ?? existing?.score ?? 0,
        notes: liveIter?.notes ?? existing?.notes ?? "",
        eval_review: review,
        turns: mergedTurns,
        updated_at: liveIter?.updated_at ?? existing?.updated_at ?? null,
        live_stage: activeProg?.stage ?? existing?.live_stage ?? null,
        current_turn:
          activeProg?.current_turn ?? existing?.current_turn ?? null,
        total_turns:
          activeProg?.total_turns ?? existing?.total_turns ?? mergedTurns.length,
      });
    } else if (existing) {
      if (liveIter && existing.status === "PENDING") {
        mergedIterations.push({
          ...existing,
          status: liveIter.status,
          score: liveIter.score,
          notes: liveIter.notes,
          eval_review: {
            status: liveIter.status,
            score: liveIter.score,
            notes: liveIter.notes,
          },
          updated_at: liveIter.updated_at,
        });
      } else {
        mergedIterations.push(existing);
      }
    } else if (liveIter) {
      mergedIterations.push({
        run_index: rIdx,
        status: liveIter.status,
        score: liveIter.score,
        notes: liveIter.notes,
        eval_review: {
          status: liveIter.status,
          score: liveIter.score,
          notes: liveIter.notes,
        },
        turns: baseTurns.map((t) => ({ ...t })),
        updated_at: liveIter.updated_at,
        live_stage: null,
        current_turn: null,
        total_turns: baseTurns.length,
      });
    }
  }

  const nextSummary = liveResult?.case_summary;
  return {
    ...effectiveDetail,
    job_id: liveSnapshot.jobId ?? effectiveDetail.job_id,
    has_edited_expectations: nextSummary
      ? false
      : effectiveDetail.has_edited_expectations,
    eval_review: nextSummary
      ? {
          status: nextSummary.status,
          score: nextSummary.score ?? 0,
          notes: nextSummary.notes,
        }
      : effectiveDetail.eval_review,
    runs_count: nextSummary?.runs_count ?? effectiveDetail.runs_count,
    run_pass_count:
      nextSummary?.run_pass_count ?? effectiveDetail.run_pass_count,
    run_partial_count:
      nextSummary?.run_partial_count ?? effectiveDetail.run_partial_count,
    run_fail_count:
      nextSummary?.run_fail_count ?? effectiveDetail.run_fail_count,
    mean_score: nextSummary?.mean_score ?? effectiveDetail.mean_score,
    stddev_score: nextSummary?.stddev_score ?? effectiveDetail.stddev_score,
    is_flaky: nextSummary?.is_flaky ?? effectiveDetail.is_flaky,
    updated_at: nextSummary?.updated_at ?? effectiveDetail.updated_at,
    iterations:
      mergedIterations.length > 0
        ? mergedIterations
        : effectiveDetail.iterations,
    turns:
      mergedIterations.length > 0
        ? mergedIterations[0].turns
        : effectiveDetail.turns,
  };
}
