import assert from "node:assert/strict";
import test from "node:test";
import { createEvalRunStore } from "./evalRunStore.ts";
import {
  applySelectedCaseFallbackProgress,
  deriveLiveProgressFromDetail,
  formatCaseProgressBadge,
  getLiveCaseActivityInfo,
  getLiveCaseProgressPct,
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
      stage: "creating_session",
      current_turn: 0,
      total_turns: 4,
    }),
    "Setup"
  );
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
      run_index: 1,
      total_runs: 1,
      case_index: 1,
      total_cases: 5,
      stage: "inspecting_artifacts",
      current_turn: 4,
      total_turns: 4,
    }),
    "Inspect"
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
      notes: "Missing slide",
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
      notes: "Missing slide",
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
      notes: "Old pass",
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
      notes: "Old pass",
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
    eval_review: { status: "PENDING", score: 0, notes: "" },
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

test("getLiveCaseActivityInfo and mergeLiveCaseDetail track tool calls, snippets, and per-turn reviewing state", () => {
  const store = createEvalRunStore({ flushMs: 0 });
  store.setStarting({
    jobId: "eval_act",
    suiteId: "suite_1",
    runsRequested: 1,
    totalCases: 1,
  });
  store.applyEvent({
    type: "case_progress",
    case_id: "TC_ACT",
    run_index: 1,
    total_runs: 1,
    case_index: 1,
    total_cases: 1,
    stage: "started",
    current_turn: 0,
    total_turns: 2,
    started_at: 1200,
  });
  store.applyEvent({
    type: "case_progress",
    case_id: "TC_ACT",
    run_index: 1,
    total_runs: 1,
    case_index: 1,
    total_cases: 1,
    stage: "running_turn",
    current_turn: 1,
    total_turns: 2,
  });
  store.applyEvent({
    type: "turn_started",
    case_id: "TC_ACT",
    run_index: 1,
    turn: 1,
    total_turns: 2,
    question: "Generate deck",
  });
  store.applyEvent({
    type: "turn_tool_event",
    case_id: "TC_ACT",
    run_index: 1,
    turn: 1,
    event: { type: "tool_call", name: "export_pptx", status: "running" },
  });

  const prog1 = store.getSnapshot().caseProgressByCase["TC_ACT"];
  assert.equal(getLiveCaseProgressPct(prog1), 47);
  const act1 = getLiveCaseActivityInfo(store.getSnapshot(), "TC_ACT", prog1);
  assert.equal(act1.subtitle, "Running tool: export_pptx");
  assert.equal(act1.startedAt, 1200);

  // Turn 1 finishes & starts background review while Turn 2 streams text
  store.applyEvent({
    type: "turn_completed",
    case_id: "TC_ACT",
    run_index: 1,
    turn: 1,
    text: "Draft outline ready.",
    sources: [],
    tool_events: [],
    eval_review: { status: "PENDING_REVIEW", score: 0, notes: "" },
    reviewing: true,
  });
  store.applyEvent({
    type: "case_progress",
    case_id: "TC_ACT",
    run_index: 1,
    total_runs: 1,
    case_index: 1,
    total_cases: 1,
    stage: "running_turn",
    current_turn: 2,
    total_turns: 2,
  });
  store.applyEvent({
    type: "turn_started",
    case_id: "TC_ACT",
    run_index: 1,
    turn: 2,
    total_turns: 2,
    question: "Polish slide 2",
  });
  store.applyEvent({
    type: "turn_delta",
    case_id: "TC_ACT",
    run_index: 1,
    turn: 2,
    delta: "First line\nUpdated visual hierarchy on slide 2",
    offset: 0,
  });

  const prog2 = store.getSnapshot().caseProgressByCase["TC_ACT"];
  const act2 = getLiveCaseActivityInfo(store.getSnapshot(), "TC_ACT", prog2);
  assert.equal(act2.pct, 78);
  assert.equal(act2.subtitle, "Updated visual hierarchy on slide 2");
  assert.equal(act2.reviewingTurnsCount, 1);

  const detail = mergeLiveCaseDetail(
    {
      id: "TC_ACT",
      suite_id: "suite_1",
      sort_order: 1,
      turn_count: 2,
      tags: [],
      eval_review: { status: "PENDING", score: 0, notes: "" },
      turns: [
        {
          turn: 1,
          question: "Generate deck",
          expected: "Outline",
          eval_review: { status: "FAIL", score: 0, notes: "Old job fail" },
        },
        { turn: 2, question: "Polish slide 2", expected: "Polish" },
      ],
      job_id: "eval_old",
      updated_at: null,
      iterations: [],
    },
    store.getSnapshot(),
    true
  );
  assert.equal(detail?.turns[0].reviewing, true);
  assert.equal(detail?.turns[1].reviewing, false);
  assert.equal(detail?.turns[1].streaming, true);
  store.dispose();
});

test("mergeLiveCaseDetail strips stale prior-job answers when inspecting a Queued case during an active run", () => {
  const store = createEvalRunStore({ flushMs: 0 });
  store.setStarting({
    jobId: "eval_new",
    suiteId: "suite_1",
    runsRequested: 1,
    totalCases: 2,
  });

  const queuedDetail = mergeLiveCaseDetail(
    {
      id: "TC_QUEUED",
      suite_id: "suite_1",
      sort_order: 2,
      turn_count: 1,
      tags: [],
      eval_review: { status: "PASS", score: 1, notes: "Old pass" },
      turns: [
        {
          turn: 1,
          question: "Explain solar",
          expected: "Covers solar",
          raw_response: { text: "Old response", sources: [] },
          eval_review: { status: "PASS", score: 1, notes: "Old pass" },
        },
      ],
      job_id: "eval_old",
      updated_at: 1000,
      iterations: [
        {
          run_index: 1,
          status: "PASS",
          score: 1,
          notes: "Old pass",
          turns: [],
        },
      ],
    },
    store.getSnapshot(),
    true
  );

  assert.equal(queuedDetail?.job_id, "eval_new");
  assert.equal(queuedDetail?.eval_review.status, "PENDING");
  assert.equal(queuedDetail?.turns[0].raw_response, undefined);
  assert.equal(queuedDetail?.turns[0].eval_review, undefined);
  assert.equal(queuedDetail?.iterations?.length, 0);
  store.dispose();
});

test("mergeLiveCases picks up backend REST live_progress fallback when SSE caseProgressByCase is empty", () => {
  const store = createEvalRunStore({ flushMs: 0 });
  store.setStarting({
    jobId: "eval_rest",
    suiteId: "suite_1",
    runsRequested: 1,
    totalCases: 2,
  });

  const restProg = {
    case_id: "SCEN-02",
    run_index: 1,
    total_runs: 1,
    case_index: 1,
    total_cases: 2,
    stage: "running_turn",
    current_turn: 2,
    total_turns: 4,
    started_at: 1700,
  };

  const cases = [
    {
      id: "SCEN-01",
      sort_order: 1,
      first_question: "Q1",
      turn_count: 3,
      tags: [],
      status: "PENDING",
      score: null,
      notes: "",
      updated_at: null,
      job_id: "eval_old",
      live_progress: { ...restProg, case_id: "SCEN-01" },
    },
    {
      id: "SCEN-02",
      sort_order: 2,
      first_question: "Q2",
      turn_count: 4,
      tags: [],
      status: "PENDING",
      score: null,
      notes: "",
      updated_at: null,
      job_id: "eval_rest",
      live_progress: restProg,
    },
  ];

  const merged = mergeLiveCases(cases, store.getSnapshot(), true);
  // Stale prior job case must not leak old live_progress
  assert.equal(merged[0].liveProgress ?? null, null);
  // Current job's REST live_progress must surface on sidebar card
  assert.equal(merged[1].liveProgress?.stage, "running_turn");
  assert.equal(merged[1].liveProgress?.current_turn, 2);

  // If overview.summary already belongs to eval_rest, preserve it instead of flashing zeros
  const liveOverviewSummary = getLiveSummaryOrFallback(
    store.getSnapshot(),
    {
      job_id: "eval_rest",
      total_cases: 2,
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
  assert.equal(liveOverviewSummary?.evaluated_cases, 1);
  assert.equal(liveOverviewSummary?.pass_count, 1);
  store.dispose();
});

test("deriveLiveProgressFromDetail & applySelectedCaseFallbackProgress prevent Queued vs Streaming split-brain", () => {
  const detail = {
    id: "SCEN-02",
    suite_id: "suite_1",
    sort_order: 2,
    turn_count: 4,
    tags: [],
    eval_review: { status: "PENDING", score: 0, notes: "" },
    job_id: "eval_530f",
    updated_at: null,
    turns: [],
    iterations: [
      {
        run_index: 1,
        status: "PENDING",
        score: 0,
        notes: "",
        eval_review: { status: "PENDING", score: 0, notes: "" },
        live_stage: null,
        current_turn: null,
        total_turns: 4,
        started_at: 1800,
        turns: [
          {
            turn: 1,
            question: "Turn 1",
            expected: "Exp 1",
            streaming: false,
            reviewing: true,
            raw_response: { text: "Storyline done", sources: [] },
          },
          {
            turn: 2,
            question: "Turn 2",
            expected: "Exp 2",
            streaming: true,
            reviewing: false,
            raw_response: { text: "", sources: [] },
          },
        ],
      },
    ],
  };

  // Non-live view -> null
  assert.equal(deriveLiveProgressFromDetail(detail, 1, "idle", 2), null);

  // Live running view -> derives running_turn at turn 2 from active turn states even when live_stage is omitted
  const derived = deriveLiveProgressFromDetail(detail, 1, "running", 8);
  assert.ok(derived);
  assert.equal(derived.case_id, "SCEN-02");
  assert.equal(derived.run_index, 1);
  assert.equal(derived.stage, "running_turn");
  assert.equal(derived.current_turn, 2);
  assert.equal(derived.total_turns, 4);
  assert.equal(derived.started_at, 1800);

  // Apply fallback to sidebar cards so SCEN-02 cannot show Queued while detail is Streaming
  const baseCases = [
    {
      id: "SCEN-01",
      sort_order: 1,
      first_question: "Q1",
      turn_count: 3,
      tags: [],
      status: "PENDING",
      score: null,
      notes: "",
      updated_at: null,
      job_id: "eval_530f",
    },
    {
      id: "SCEN-02",
      sort_order: 2,
      first_question: "Q2",
      turn_count: 4,
      tags: [],
      status: "PENDING",
      score: null,
      notes: "",
      updated_at: null,
      job_id: "eval_530f",
    },
  ];
  const synced = applySelectedCaseFallbackProgress(
    baseCases,
    "SCEN-02",
    derived,
    true
  );
  assert.equal(synced[0].liveProgress ?? null, null);
  assert.equal(synced[1].liveProgress?.stage, "running_turn");
  assert.equal(synced[1].liveProgress?.current_turn, 2);

  // When only reviewing turns remain (streaming=false, reviewing=true), derive judging stage
  const reviewingDetail = {
    ...detail,
    iterations: [
      {
        ...detail.iterations[0],
        turns: [
          {
            turn: 1,
            question: "Turn 1",
            expected: "Exp 1",
            streaming: false,
            reviewing: true,
            raw_response: { text: "Done", sources: [] },
          },
        ],
      },
    ],
  };
  const derivedReview = deriveLiveProgressFromDetail(
    reviewingDetail,
    1,
    "running",
    8
  );
  assert.equal(derivedReview?.stage, "judging");
  assert.equal(derivedReview?.current_turn, 1);
});



