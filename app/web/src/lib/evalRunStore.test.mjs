import assert from "node:assert/strict";
import test from "node:test";
import { caseRunKey, createEvalRunStore } from "./evalRunStore.ts";

test("createEvalRunStore handles snapshot replay and offset-idempotent turn_delta", () => {
  const store = createEvalRunStore({ flushMs: 0 });
  let updates = 0;
  store.subscribe(() => {
    updates += 1;
  });

  store.applyEvent({
    type: "snapshot",
    job_id: "eval_123",
    suite_id: "suite_1",
    status: "running",
    runs_requested: 2,
    case_ids_filter: "TC_01",
    total_cases: 1,
    total_iterations: 2,
    completed_iterations: 0,
    started_at: 1000,
    finished_at: null,
    summary: {
      total_cases: 1,
      evaluated_cases: 0,
      pass_count: 0,
      partial_count: 0,
      fail_count: 0,
      total_score: 0,
      score_pct: 0,
      failing_ids: [],
    },
    active_cases: [
      {
        case_id: "TC_01",
        run_index: 1,
        total_runs: 2,
        case_index: 1,
        total_cases: 1,
        stage: "running_turn",
        current_turn: 1,
        total_turns: 2,
        started_at: 1001,
      },
    ],
    live_turns: [
      {
        case_id: "TC_01",
        run_index: 1,
        turn: 1,
        question: "Hello?",
        text: "Hello world",
        sources: ["doc.md"],
        tool_events: [],
        streaming: true,
      },
    ],
    case_results: [],
  });

  assert.equal(updates, 1);
  assert.equal(store.getSnapshot().liveTurnsByKey[caseRunKey("TC_01", 1)][1].text, "Hello world");

  // Duplicate delta already included in snapshot (offset=6, delta="world" => 6+5=11 <= 11)
  store.applyEvent({
    type: "turn_delta",
    case_id: "TC_01",
    run_index: 1,
    turn: 1,
    delta: "world",
    offset: 6,
  });
  assert.equal(store.getSnapshot().liveTurnsByKey[caseRunKey("TC_01", 1)][1].text, "Hello world");

  // Partially overlapping delta (offset=6, delta="world!!!" => appends only "!!!")
  store.applyEvent({
    type: "turn_delta",
    case_id: "TC_01",
    run_index: 1,
    turn: 1,
    delta: "world!!!",
    offset: 6,
  });
  assert.equal(store.getSnapshot().liveTurnsByKey[caseRunKey("TC_01", 1)][1].text, "Hello world!!!");

  // Purely new delta
  store.applyEvent({
    type: "turn_delta",
    case_id: "TC_01",
    run_index: 1,
    turn: 1,
    delta: " More.",
    offset: 14,
  });
  assert.equal(
    store.getSnapshot().liveTurnsByKey[caseRunKey("TC_01", 1)][1].text,
    "Hello world!!! More."
  );
  store.dispose();
});

test("createEvalRunStore coalesces high-frequency turn deltas and clears active state on case_result & done", async () => {
  const store = createEvalRunStore({ flushMs: 30 });
  let updates = 0;
  store.subscribe(() => {
    updates += 1;
  });

  store.setStarting({
    jobId: "eval_abc",
    suiteId: "suite_a",
    runsRequested: 2,
    totalCases: 2,
  });
  assert.equal(updates, 1);
  assert.equal(store.getSnapshot().status, "running");

  store.applyEvent({
    type: "turn_started",
    case_id: "TC_02",
    run_index: 1,
    turn: 1,
    total_turns: 1,
    question: "Make slides",
  });
  store.applyEvent({
    type: "turn_delta",
    case_id: "TC_02",
    run_index: 1,
    turn: 1,
    delta: "Part 1 ",
    offset: 0,
  });
  store.applyEvent({
    type: "turn_delta",
    case_id: "TC_02",
    run_index: 1,
    turn: 1,
    delta: "Part 2",
    offset: 7,
  });

  // Not yet flushed
  assert.equal(updates, 1);

  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(updates, 2);
  assert.equal(
    store.getSnapshot().liveTurnsByKey[caseRunKey("TC_02", 1)][1].text,
    "Part 1 Part 2"
  );

  // Retry reset clears turn text
  store.applyEvent({
    type: "turn_reset",
    case_id: "TC_02",
    run_index: 1,
    turn: 1,
  });
  store.flush();
  assert.equal(store.getSnapshot().liveTurnsByKey[caseRunKey("TC_02", 1)][1].text, "");

  // Case result clears active case/turns and notifies immediately
  store.applyEvent({
    type: "case_result",
    case_id: "TC_02",
    run_index: 1,
    total_runs: 2,
    completed_iterations: 1,
    case_summary: {
      status: "PASS",
      score: 1,
      notes: "OK",
      runs_count: 1,
      run_pass_count: 1,
      run_partial_count: 0,
      run_fail_count: 0,
      mean_score: 1,
      stddev_score: 0,
      is_flaky: false,
      updated_at: 2000,
    },
    iteration_review: {
      case_id: "TC_02",
      run_index: 1,
      status: "PASS",
      score: 1,
      notes: "OK",
      updated_at: 2000,
    },
    summary: {
      total_cases: 2,
      evaluated_cases: 1,
      pass_count: 1,
      partial_count: 0,
      fail_count: 0,
      total_score: 1,
      score_pct: 100,
      failing_ids: [],
    },
  });

  const afterResult = store.getSnapshot();
  assert.equal(afterResult.completedIterations, 1);
  assert.equal(afterResult.liveTurnsByKey[caseRunKey("TC_02", 1)], undefined);
  assert.equal(afterResult.caseResultsById["TC_02"].case_summary.status, "PASS");
  assert.equal(afterResult.lastCompletedCase?.caseId, "TC_02");

  // Done transitions status cleanly
  store.applyEvent({
    type: "done",
    status: "completed",
    exit_code: 0,
    suite_id: "suite_a",
  });
  assert.equal(store.getSnapshot().status, "completed");
  assert.equal(Object.keys(store.getSnapshot().caseProgressByKey).length, 0);
  store.dispose();
});

test("createEvalRunStore prioritizes multi-run active stage per case", () => {
  const store = createEvalRunStore({ flushMs: 0 });
  store.applyEvent({
    type: "case_progress",
    case_id: "TC_1",
    run_index: 1,
    total_runs: 3,
    case_index: 1,
    total_cases: 1,
    stage: "judging",
    current_turn: 2,
    total_turns: 2,
  });
  store.applyEvent({
    type: "case_progress",
    case_id: "TC_1",
    run_index: 2,
    total_runs: 3,
    case_index: 1,
    total_cases: 1,
    stage: "running_turn",
    current_turn: 1,
    total_turns: 2,
  });

  const prog = store.getSnapshot().caseProgressByCase["TC_1"];
  assert.equal(prog.stage, "running_turn");
  assert.equal(prog.run_index, 2);
  store.dispose();
});

test("createEvalRunStore tracks triggeredBy across setStarting, seedFromMeta, and SSE snapshot", () => {
  const store = createEvalRunStore({ flushMs: 0 });
  assert.equal(store.getSnapshot().triggeredBy, "");

  store.setStarting({
    jobId: "eval_1",
    suiteId: "suite_a",
    triggeredBy: "alice",
  });
  assert.equal(store.getSnapshot().triggeredBy, "alice");

  store.applyEvent({
    type: "snapshot",
    job_id: "eval_1",
    suite_id: "suite_a",
    status: "running",
    runs_requested: 1,
    case_ids_filter: "",
    triggered_by: "alice",
    total_cases: 1,
    total_iterations: 1,
    completed_iterations: 0,
    started_at: 1000,
    finished_at: null,
    summary: {
      total_cases: 1,
      evaluated_cases: 0,
      pass_count: 0,
      partial_count: 0,
      fail_count: 0,
      total_score: 0,
      score_pct: 0,
      failing_ids: [],
    },
    active_cases: [],
    live_turns: [],
    case_results: [],
  });
  assert.equal(store.getSnapshot().triggeredBy, "alice");

  store.seedFromMeta({
    job_id: "eval_2",
    suite_id: "suite_a",
    status: "running",
    runs_requested: 1,
    case_ids_filter: "TC_1",
    triggered_by: "bob",
    total_cases: 1,
    total_iterations: 1,
    completed_iterations: 0,
    started_at: 2000,
    finished_at: null,
    active_cases_count: 1,
  });
  assert.equal(store.getSnapshot().jobId, "eval_2");
  assert.equal(store.getSnapshot().triggeredBy, "bob");
  store.dispose();
});

test("createEvalRunStore tracks runName and runNumber across setStarting, seedFromMeta, and SSE snapshot", () => {
  const store = createEvalRunStore({ flushMs: 0 });
  assert.equal(store.getSnapshot().runName, "");
  assert.equal(store.getSnapshot().runNumber, 0);

  store.setStarting({
    jobId: "eval_10",
    suiteId: "suite_a",
    runName: "Alice · Prompt v2",
    runNumber: 4,
  });
  assert.equal(store.getSnapshot().runName, "Alice · Prompt v2");
  assert.equal(store.getSnapshot().runNumber, 4);

  store.applyEvent({
    type: "snapshot",
    job_id: "eval_10",
    suite_id: "suite_a",
    name: "Alice · Prompt v2",
    run_number: 4,
    status: "running",
    runs_requested: 1,
    case_ids_filter: "",
    total_cases: 1,
    total_iterations: 1,
    completed_iterations: 0,
    started_at: 1000,
    finished_at: null,
    summary: {
      total_cases: 1,
      evaluated_cases: 0,
      pass_count: 0,
      partial_count: 0,
      fail_count: 0,
      total_score: 0,
      score_pct: 0,
      failing_ids: [],
    },
    active_cases: [],
    live_turns: [],
    case_results: [],
  });
  assert.equal(store.getSnapshot().runName, "Alice · Prompt v2");
  assert.equal(store.getSnapshot().runNumber, 4);

  store.seedFromMeta({
    job_id: "eval_11",
    suite_id: "suite_a",
    name: "",
    run_number: 5,
    status: "running",
    runs_requested: 1,
    case_ids_filter: "TC_1",
    total_cases: 1,
    total_iterations: 1,
    completed_iterations: 0,
    started_at: 2000,
    finished_at: null,
    active_cases_count: 1,
  });
  assert.equal(store.getSnapshot().runName, "Run 5");
  assert.equal(store.getSnapshot().runNumber, 5);
  store.dispose();
});

test("createEvalRunStore handles turn_review_started, turn_reviewed, snapshot reviewing, and preserves started_at", () => {
  const store = createEvalRunStore({ flushMs: 0 });
  store.setStarting({
    jobId: "eval_rev",
    suiteId: "suite_rev",
    runsRequested: 2,
    totalCases: 1,
  });

  store.applyEvent({
    type: "case_progress",
    case_id: "TC_9",
    run_index: 1,
    total_runs: 2,
    case_index: 1,
    total_cases: 1,
    stage: "started",
    current_turn: 0,
    total_turns: 2,
    started_at: 5000,
  });
  store.applyEvent({
    type: "case_progress",
    case_id: "TC_9",
    run_index: 1,
    total_runs: 2,
    case_index: 1,
    total_cases: 1,
    stage: "creating_session",
    current_turn: 0,
    total_turns: 2,
  });
  assert.equal(
    store.getSnapshot().caseProgressByKey[caseRunKey("TC_9", 1)].started_at,
    5000
  );

  // Turn 1 completes with overlapping review started immediately
  store.applyEvent({
    type: "turn_started",
    case_id: "TC_9",
    run_index: 1,
    turn: 1,
    total_turns: 2,
    question: "Q1?",
  });
  store.applyEvent({
    type: "turn_completed",
    case_id: "TC_9",
    run_index: 1,
    turn: 1,
    text: "A1",
    sources: [],
    tool_events: [],
    eval_review: { status: "PENDING_REVIEW", score: 0, notes: "" },
    reviewing: true,
  });

  let t1 = store.getSnapshot().liveTurnsByKey[caseRunKey("TC_9", 1)][1];
  assert.equal(t1.streaming, false);
  assert.equal(t1.reviewing, true);

  // Turn 2 completes while held for session inspection, then review starts explicitly
  store.applyEvent({
    type: "turn_started",
    case_id: "TC_9",
    run_index: 1,
    turn: 2,
    total_turns: 2,
    question: "Q2?",
  });
  store.applyEvent({
    type: "turn_completed",
    case_id: "TC_9",
    run_index: 1,
    turn: 2,
    text: "A2",
    sources: [],
    tool_events: [],
    eval_review: { status: "PENDING_REVIEW", score: 0, notes: "" },
    reviewing: false,
  });
  store.applyEvent({
    type: "case_progress",
    case_id: "TC_9",
    run_index: 1,
    total_runs: 2,
    case_index: 1,
    total_cases: 1,
    stage: "inspecting_artifacts",
    current_turn: 2,
    total_turns: 2,
  });
  store.applyEvent({
    type: "case_progress",
    case_id: "TC_9",
    run_index: 2,
    total_runs: 2,
    case_index: 1,
    total_cases: 1,
    stage: "creating_session",
    current_turn: 0,
    total_turns: 2,
  });
  // inspecting_artifacts (pri 3) outranks creating_session (pri 1)
  assert.equal(
    store.getSnapshot().caseProgressByCase["TC_9"].stage,
    "inspecting_artifacts"
  );

  store.applyEvent({
    type: "turn_review_started",
    case_id: "TC_9",
    run_index: 1,
    turn: 2,
  });
  assert.equal(
    store.getSnapshot().liveTurnsByKey[caseRunKey("TC_9", 1)][2].reviewing,
    true
  );

  store.applyEvent({
    type: "turn_reviewed",
    case_id: "TC_9",
    run_index: 1,
    turn: 1,
    eval_review: { status: "PASS", score: 1, notes: "Turn 1 verified" },
  });
  t1 = store.getSnapshot().liveTurnsByKey[caseRunKey("TC_9", 1)][1];
  assert.equal(t1.reviewing, false);
  assert.equal(t1.eval_review?.status, "PASS");

  // Reconnect snapshot preserves reviewing flag
  store.applyEvent({
    type: "snapshot",
    job_id: "eval_rev",
    suite_id: "suite_rev",
    status: "running",
    runs_requested: 2,
    case_ids_filter: "",
    total_cases: 1,
    total_iterations: 2,
    completed_iterations: 0,
    started_at: 5000,
    finished_at: null,
    summary: {
      total_cases: 1,
      evaluated_cases: 0,
      pass_count: 0,
      partial_count: 0,
      fail_count: 0,
      total_score: 0,
      score_pct: 0,
      failing_ids: [],
    },
    active_cases: [],
    live_turns: [
      {
        case_id: "TC_9",
        run_index: 1,
        turn: 2,
        question: "Q2?",
        text: "A2",
        sources: [],
        tool_events: [],
        streaming: false,
        reviewing: true,
      },
    ],
    case_results: [],
  });
  assert.equal(
    store.getSnapshot().liveTurnsByKey[caseRunKey("TC_9", 1)][2].reviewing,
    true
  );
  store.dispose();
});

