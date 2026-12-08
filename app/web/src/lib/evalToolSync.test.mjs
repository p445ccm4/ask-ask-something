import assert from "node:assert/strict";
import test from "node:test";
import {
  extractSuiteSyncFromToolEvent,
  shouldPollLiveEvalJobOnEvent,
} from "./evalToolSync.ts";

test("extractSuiteSyncFromToolEvent extracts suiteId from import_xlsx_suite result", () => {
  const sync = extractSuiteSyncFromToolEvent({
    type: "tool_result",
    name: "import_xlsx_suite",
    result: JSON.stringify({
      ok: true,
      suite_id: "ask-hr-dev__uat__random-sheet",
      suite_name: "random_sheet",
      imported_cases: 12,
    }),
  });
  assert.deepEqual(sync, {
    suiteId: "ask-hr-dev__uat__random-sheet",
    jobId: undefined,
    env: undefined,
    navigateToSuite: true,
  });
});

test("extractSuiteSyncFromToolEvent extracts suiteId and jobId from truncated run_eval_check JSON", () => {
  const truncatedJson =
    '{"project_id": "ask-hr-dev", "env": "uat", "suite_id": "ask-hr-dev__uat__s1", "job_id": "eval_abc12345", "runs_requested": 100, "logs_tail": "' +
    "x".repeat(7950);
  const sync = extractSuiteSyncFromToolEvent({
    type: "tool_result",
    name: "run_eval_check",
    result: truncatedJson,
  });
  assert.deepEqual(sync, {
    suiteId: "ask-hr-dev__uat__s1",
    jobId: "eval_abc12345",
    env: "uat",
    navigateToSuite: true,
  });
});

test("extractSuiteSyncFromToolEvent ignores failed or unrelated tool events", () => {
  assert.equal(
    extractSuiteSyncFromToolEvent({
      type: "tool_result",
      name: "import_xlsx_suite",
      error: "File not found",
      result: "",
    }),
    null
  );
  assert.equal(
    extractSuiteSyncFromToolEvent({
      type: "tool_result",
      name: "view_file",
      result: '{"suite_id": "ignored"}',
    }),
    null
  );
});

test("shouldPollLiveEvalJobOnEvent triggers on run_eval_check tool_call and approved approval_resolved", () => {
  assert.equal(
    shouldPollLiveEvalJobOnEvent({
      type: "tool_call",
      name: "run_eval_check",
      args: { case_ids: "3.01-HRBP", runs: 100 },
    }),
    true
  );
  assert.equal(
    shouldPollLiveEvalJobOnEvent({
      type: "approval_resolved",
      approved: true,
    }),
    true
  );
  assert.equal(
    shouldPollLiveEvalJobOnEvent({
      type: "approval_resolved",
      approved: false,
    }),
    false
  );
});
