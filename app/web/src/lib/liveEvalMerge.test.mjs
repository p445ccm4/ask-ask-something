import assert from "node:assert/strict";
import test from "node:test";
import { createEvalRunStore } from "./evalRunStore.ts";
import {
  formatCaseProgressBadge,
  getLiveSummaryOrFallback,
  mergeLiveCaseDetail,
  mergeLiveCases,
} from "./liveEvalMerge.ts";

test("formatCaseProgressBadge formats single-run and multi-run badges", () => {
  assert.equal(
    formatCaseProgressBadge({
      case_id: "TC_1",
      run_index: 1,
      total_runs: 1,
      case_index: 1,
      total_cases: 5,
      stage: "running_turn",
      current_turn: 2,
      total_turns: 4,
    }),
    "T2/4"
  );
  assert.equal(
    formatCaseProgressBadge({
      case_id: "TC_1",
      run_index: 2,
      total_runs: 5,
      case_index: 1,
      total_cases: 5,
      stage: "judging",
      current_turn: 4,
      total_turns: 4,
    }),
    "R2 · Judging"
  );
});

test("mergeLiveCases resets stale prior-job cases and overlays live progress & results", () => {
  const store = createEvalRunStore({ flushMs: 0 });
  store.setStarting({
    jobId: "eval_new",
    suiteId: "suite_1",
    runsRequested: 1,
    totalCases: 2,
  });
  store.applyEvent({
    type: "case_progress",
    case_id: "TC_1",
    run_index: 1,
    total_runs: 1,
    case_index: 1,
    total_cases: 2,
    stage: "running_turn",
    current_turn: 1,
    total_turns: 2,
  });
  store.applyEvent({
    type: "case_result",
    case_id: "TC_2",
    run_index: 1,
    total_runs: 1,
    completed_iterations: 1,
    case_summary: {
      status: "FAIL",
      score: 0.25,
      comment: "Missing slide",
      runs_count: 1,
      run_pass_count: 0,
      run_partial_count: 0,
      run_fail_count: 1,
      mean_score: 0.25,
      stddev_score: 0,
      is_flaky: false,
      updated_at: 2000,
    },
    iteration_review: {
      case_id: "TC_2",
      run_index: 1,
      status: "FAIL",
      score: 0.25,
      comment: "Missing slide",
      updated_at: 2000,
    },
    summary: {
      total_cases: 2,
      evaluated_cases: 1,
      pass_count: 0,
      partial_count: 0,
      fail_count: 1,
      total_score: 0.25,
      score_pct: 25,
      failing_ids: ["TC_2"],
    },
  });

  const staleCases = [
    {
      id: "TC_1",
      sort_order: 1,
      first_question: "Q1",
      turn_count: 2,
      tags: [],
      status: "PASS",
      score: 1,
      comment: "Old pass",
      updated_at: 100,
      job_id: "eval_old",
    },
    {
      id: "TC_2",
      sort_order: 2,
      first_question: "Q2",
      turn_count: 1,
      tags: [],
      status: "PASS",
      score: 1,
      comment: "Old pass",
      updated_at: 100,
      job_id: "eval_old",
    },
  ];

  const merged = mergeLiveCases(staleCases, store.getSnapshot(), true);
  assert.equal(merged[0].status, "PENDING");
  assert.equal(merged[0].score, null);
  assert.equal(merged[0].liveProgress?.stage, "running_turn");
  assert.equal(merged[1].status, "FAIL");
  assert.equal(merged[1].score, 0.25);

  // When not viewing live run (e.g. viewing prior results), untouched
  const prior = mergeLiveCases(staleCases, store.getSnapshot(), false);
  assert.equal(prior[0].status, "PASS");
  assert.equal(prior[1].status, "PASS");
  store.dispose();
});

test("mergeLiveCaseDetail synthesizes dynamic multi-run iterations and streaming turns", () => {
  const store = createEvalRunStore({ flushMs: 0 });
  store.setStarting({
    jobId: "eval_new",
    suiteId: "suite_1",
    runsRequested: 2,
    totalCases: 1,
  });
  store.applyEvent({
    type: "case_progress",
    case_id: "TC_1",
    run_index: 1,
    total_runs: 2,
    case_index: 1,
    total_cases: 1,
    stage: "running_turn",
    current_turn: 1,
    total_turns: 2,
  });
  store.applyEvent({
    type: "turn_started",
    case_id: "TC_1",
    run_index: 1,
    turn: 1,
    total_turns: 2,
    question: "First prompt",
  });
  store.applyEvent({
    type: "turn_delta",
    case_id: "TC_1",
    run_index: 1,
    turn: 1,
    delta: "Live token stream",
    offset: 0,
  });

  const baseDetail = {
    id: "TC_1",
    suite_id: "suite_1",
    sort_order: 1,
    turn_count: 2,
    tags: [],
    eval_review: { status: "PENDING", score: 0, comment: "" },
    turns: [
      { turn: 1, question: "First prompt", expected: "Exp 1" },
      { turn: 2, question: "Second prompt", expected: "Exp 2" },
    ],
    job_id: "eval_new",
    updated_at: null,
    iterations: [],
  };

  const merged = mergeLiveCaseDetail(baseDetail, store.getSnapshot(), true);
  assert.ok(merged);
  assert.equal(merged.iterations?.length, 1);
  assert.equal(merged.iterations?.[0].run_index, 1);
  assert.equal(merged.iterations?.[0].live_stage, "running_turn");
  assert.equal(merged.iterations?.[0].turns[0].raw_response?.text, "Live token stream");
  assert.equal(merged.iterations?.[0].turns[0].streaming, true);
  assert.equal(merged.turns[0].raw_response?.text, "Live token stream");

  const zeroSummary = getLiveSummaryOrFallback(
    store.getSnapshot(),
    {
      total_cases: 1,
      evaluated_cases: 1,
      pass_count: 1,
      partial_count: 0,
      fail_count: 0,
      total_score: 1,
      score_pct: 100,
      failing_ids: [],
    },
    true
  );
  assert.equal(zeroSummary?.evaluated_cases, 0);
  assert.equal(zeroSummary?.pass_count, 0);
  store.dispose();
});
