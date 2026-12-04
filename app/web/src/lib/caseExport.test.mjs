import assert from "node:assert/strict";
import test from "node:test";
import {
  buildCaseExportJson,
  buildCaseTranscriptMarkdown,
  sanitizeFilenamePart,
} from "./caseExport.ts";

test("sanitizeFilenamePart cleans unsafe filename characters", () => {
  assert.equal(sanitizeFilenamePart("CASE/001: test"), "CASE_001_test");
  assert.equal(sanitizeFilenamePart("  "), "case");
});

test("buildCaseTranscriptMarkdown includes status, turns, sources, and expectations", () => {
  const md = buildCaseTranscriptMarkdown(
    {
      id: "HR-01",
      suite_id: "s1",
      sort_order: 0,
      turn_count: 1,
      tags: [],
      eval_review: { status: "PASS", score: 1, comment: "Exact match" },
      turns: [
        {
          turn: 1,
          question: "How many annual leave days?",
          expected_answer: "18 days",
          expected_behavior: "Cite policy",
          raw_response: {
            text: "Employees receive 18 days of annual leave.",
            sources: ["hr_policy.pdf"],
          },
          eval_review: { status: "PASS", score: 1 },
        },
      ],
      job_id: "eval_abc",
      updated_at: 1700000000,
    },
    { env: "dev", suiteName: "HR Suite", runIndex: 2 }
  );

  assert.match(md, /# Eval Case: HR-01/);
  assert.match(md, /PASS \(1\)/);
  assert.match(md, /Iteration\*\*: R2/);
  assert.match(md, /Employees receive 18 days/);
  assert.match(md, /`hr_policy\.pdf`/);
  assert.match(md, /### Expectation\n18 days\n\nCite policy/);
});

test("buildCaseTranscriptMarkdown prefers unified expected when provided", () => {
  const md = buildCaseTranscriptMarkdown({
    id: "HR-02",
    suite_id: "s1",
    sort_order: 0,
    turn_count: 1,
    tags: [],
    eval_review: { status: "PENDING" },
    turns: [
      {
        turn: 1,
        question: "Q?",
        expected: "Unified expectation text",
        expected_answer: "Old answer",
      },
    ],
    job_id: null,
    updated_at: null,
  });
  assert.match(md, /### Expectation\nUnified expectation text/);
  assert.doesNotMatch(md, /Old answer/);
});

test("buildCaseExportJson produces valid JSON with case metadata and turns", () => {
  const jsonStr = buildCaseExportJson(
    {
      id: "HR-01",
      suite_id: "s1",
      sort_order: 0,
      turn_count: 1,
      tags: [],
      eval_review: { status: "PARTIAL", score: 0.5 },
      turns: [{ turn: 1, question: "Q1" }],
      job_id: "eval_1",
      updated_at: 1700000000,
    },
    { env: "uat", suiteName: "HR" }
  );
  const parsed = JSON.parse(jsonStr);
  assert.equal(parsed.case_id, "HR-01");
  assert.equal(parsed.env, "uat");
  assert.equal(parsed.eval_review.score, 0.5);
  assert.equal(parsed.turns.length, 1);
});
