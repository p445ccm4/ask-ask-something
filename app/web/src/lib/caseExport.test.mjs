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

test("buildCaseTranscriptMarkdown includes attachments, tool_calls, assertions, and PPTX artifacts", () => {
  const md = buildCaseTranscriptMarkdown({
    id: "PPT-01",
    suite_id: "s_ppt",
    sort_order: 0,
    turn_count: 1,
    tags: ["pptx"],
    eval_review: { status: "PASS", score: 1 },
    turns: [
      {
        turn: 1,
        question: "Generate a Q3 strategy deck from the brief.",
        attachments: [
          {
            name: "q3_brief.pdf",
            mime_type: "application/pdf",
            fixture_id: "fx_123",
            url: "/api/eval/fixtures/fx_123",
          },
        ],
        raw_response: {
          text: "Here is your presentation.",
          tool_calls: [{ name: "export_presentation_pptx", author: "ppt_agent" }],
          assertion_results: {
            passed_all: true,
            passed_count: 1,
            total_count: 1,
            checks: [
              { name: "require_pptx", passed: true, detail: "PPTX artifact present." },
            ],
          },
          artifacts: [
            {
              kind: "pptx",
              filename: "q3_deck.pptx",
              url: "/api/eval/artifacts/s_ppt/r1/q3_deck.pptx",
              pptx_inspection: {
                slide_count: 8,
                slide_width_in: 13.33,
                slide_height_in: 7.5,
                aspect_ratio: "16:9",
                fonts: ["Arial"],
                media_count: 2,
                charts_count: 1,
                tables_count: 0,
                qa_warnings: ["Slide 4: text extends slightly"],
                overlap_count: 0,
                slides: [],
              },
            },
          ],
        },
        eval_review: { status: "PASS", score: 1 },
      },
    ],
    job_id: "eval_ppt_1",
    updated_at: 1700000000,
  });

  assert.match(md, /\*\*Attachments:\*\*/);
  assert.match(md, /`q3_brief\.pdf`/);
  assert.match(md, /\*\*Tool Calls \(1\):\*\*/);
  assert.match(md, /`export_presentation_pptx`/);
  assert.match(md, /Deterministic Assertions \(1\/1 passed\)/);
  assert.match(md, /`q3_deck\.pptx` \(pptx, 8 slides, 16:9, warnings: 1\)/);
  assert.match(md, /Warning: Slide 4: text extends slightly/);
});
