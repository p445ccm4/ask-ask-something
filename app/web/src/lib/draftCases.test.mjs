import assert from "node:assert/strict";
import test from "node:test";
import {
  countDraftMissingExpectations,
  createDraftCase,
  filterDraftCases,
  mergeDraftTurnsForApi,
  nextDraftCaseId,
  suggestPromoteCaseId,
} from "./draftCases.ts";

test("nextDraftCaseId picks lowest unused DRAFT-N avoiding drafts and saved cases", () => {
  assert.equal(nextDraftCaseId([], []), "DRAFT-1");
  assert.equal(
    nextDraftCaseId([{ draftId: "DRAFT-1" }], [{ id: "DRAFT-2" }]),
    "DRAFT-3"
  );
  assert.equal(
    nextDraftCaseId([{ draftId: "draft-2" }], [{ id: "CASE-1" }]),
    "DRAFT-1"
  );
});

test("createDraftCase initializes an empty live-chat draft record", () => {
  const d = createDraftCase([], [{ id: "C-1" }], 12345);
  assert.equal(d.draftId, "DRAFT-1");
  assert.deepEqual(d.turns, []);
  assert.deepEqual(d.draftExpectations, {});
  assert.deepEqual(d.expandedTurns, {});
  assert.deepEqual(d.pendingAttachments, []);
  assert.equal(d.sessionId, null);
  assert.equal(d.streaming, false);
  assert.equal(d.judging, false);
  assert.equal(d.review, null);
  assert.equal(d.createdAt, 12345);
});

test("suggestPromoteCaseId increments highest PG-NNN case ID", () => {
  assert.equal(suggestPromoteCaseId([]), "PG-001");
  assert.equal(
    suggestPromoteCaseId([{ id: "CASE-10" }, { id: "PG-003" }, { id: "pg-12" }]),
    "PG-013"
  );
});

test("countDraftMissingExpectations and mergeDraftTurnsForApi reflect edited expectations and attachments", () => {
  const draft = {
    turns: [
      {
        turn: 1,
        question: "Summarize brief.pdf",
        expected: "",
        attachments: [{ name: "brief.pdf", fixture_id: "fx_123" }],
        raw_response: { text: "Summary here", sources: [] },
      },
      {
        turn: 2,
        question: "Any risks?",
        expected: "List 2 risks",
        raw_response: { text: "Risk A and B", sources: [] },
      },
    ],
    draftExpectations: {
      1: "  Must summarize Q4 targets  ",
    },
  };

  assert.equal(countDraftMissingExpectations(draft), 0);

  const missingDraft = {
    ...draft,
    draftExpectations: { 1: "   " },
  };
  assert.equal(countDraftMissingExpectations(missingDraft), 1);

  const merged = mergeDraftTurnsForApi(draft);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].expected, "Must summarize Q4 targets");
  assert.deepEqual(merged[0].attachments, [{ name: "brief.pdf", fixture_id: "fx_123" }]);
  assert.equal(merged[1].expected, "List 2 risks");
  assert.equal("attachments" in merged[1], false);
});

test("filterDraftCases matches draftId, turn question, expectation, or judge comment", () => {
  const d1 = {
    ...createDraftCase([], [], 1),
    draftId: "DRAFT-1",
    turns: [
      {
        turn: 1,
        question: "How many annual leave days?",
        expected: "18 days",
      },
    ],
  };
  const d2 = {
    ...createDraftCase([d1], [], 2),
    draftId: "DRAFT-2",
    turns: [
      {
        turn: 1,
        question: "Build Q4 deck",
        expected: "Export pptx",
      },
    ],
    review: { status: "FAIL", score: 0, comment: "Missing chart" },
  };

  assert.equal(filterDraftCases([d1, d2], "").length, 2);
  assert.deepEqual(
    filterDraftCases([d1, d2], "annual").map((d) => d.draftId),
    ["DRAFT-1"]
  );
  assert.deepEqual(
    filterDraftCases([d1, d2], "missing chart").map((d) => d.draftId),
    ["DRAFT-2"]
  );
  assert.deepEqual(
    filterDraftCases([d1, d2], "draft-2").map((d) => d.draftId),
    ["DRAFT-2"]
  );
});
