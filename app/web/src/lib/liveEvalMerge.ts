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

    if (liveProgress) {
      return {
        ...c,
        liveProgress,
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
        bt.eval_review ?? { status: "PENDING", score: 0, notes: "" },
      expectation_edited: false,
      streaming: Boolean(lt.streaming),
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

  const liveResult = findEntryCaseInsensitive(
    liveSnapshot.caseResultsById,
    detail.id
  );
  const runIndices = collectRunIndicesForCase(detail, liveSnapshot, liveResult);
  if (runIndices.length === 0 && !liveResult) {
    return detail;
  }

  const baseTurns = detail.turns || [];
  const existingByRun = new Map<number, EvalCaseIteration>();
  for (const it of detail.iterations || []) {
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
    ...detail,
    job_id: liveSnapshot.jobId ?? detail.job_id,
    has_edited_expectations: nextSummary ? false : detail.has_edited_expectations,
    eval_review: nextSummary
      ? {
          status: nextSummary.status,
          score: nextSummary.score ?? 0,
          notes: nextSummary.notes,
        }
      : detail.eval_review,
    runs_count: nextSummary?.runs_count ?? detail.runs_count,
    run_pass_count: nextSummary?.run_pass_count ?? detail.run_pass_count,
    run_partial_count:
      nextSummary?.run_partial_count ?? detail.run_partial_count,
    run_fail_count: nextSummary?.run_fail_count ?? detail.run_fail_count,
    mean_score: nextSummary?.mean_score ?? detail.mean_score,
    stddev_score: nextSummary?.stddev_score ?? detail.stddev_score,
    is_flaky: nextSummary?.is_flaky ?? detail.is_flaky,
    updated_at: nextSummary?.updated_at ?? detail.updated_at,
    iterations:
      mergedIterations.length > 0 ? mergedIterations : detail.iterations,
    turns:
      mergedIterations.length > 0 ? mergedIterations[0].turns : detail.turns,
  };
}
