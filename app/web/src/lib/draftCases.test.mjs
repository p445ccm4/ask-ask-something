import assert from "node:assert/strict";
import test from "node:test";
import {
  extractInlineUriAttachments,
  findActiveAtMention,
  mergeUniqueAttachments,
  parseUriAttachment,
} from "./attachmentMentions.ts";
import {
  countDraftMissingExpectations,
  createDraftCase,
  createDraftFromCase,
  filterDraftCases,
  hasCompletedAgentResponse,
  mergeDraftTurnsForApi,
  nextDraftCaseId,
  removeTurnFromDraft,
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
  assert.deepEqual(d.tags, []);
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

test("filterDraftCases matches draftId, tags, turn question, expectation, or judge notes", () => {
  const d1 = {
    ...createDraftCase([], [], 1),
    draftId: "DRAFT-1",
    tags: ["multimodal"],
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
    review: { status: "FAIL", score: 0, notes: "Missing chart" },
  };

  assert.equal(filterDraftCases([d1, d2], "").length, 2);
  assert.deepEqual(
    filterDraftCases([d1, d2], "annual").map((d) => d.draftId),
    ["DRAFT-1"]
  );
  assert.deepEqual(
    filterDraftCases([d1, d2], "multi").map((d) => d.draftId),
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

test("attachmentMentions detects @query, parses gs:// URIs, extracts inline URIs, and deduplicates", () => {
  assert.deepEqual(findActiveAtMention("Use @brief", 10), {
    start: 4,
    end: 10,
    query: "brief",
  });
  assert.deepEqual(findActiveAtMention("@gs://bkt/f.pdf", 15), {
    start: 0,
    end: 15,
    query: "gs://bkt/f.pdf",
  });
  assert.equal(findActiveAtMention("foo@bar", 7), null);
  assert.equal(findActiveAtMention("Use @brief done", 15), null);

  assert.deepEqual(parseUriAttachment("@gs://my-bucket/path/brief.pdf"), {
    name: "brief.pdf",
    gcs_uri: "gs://my-bucket/path/brief.pdf",
  });
  assert.equal(parseUriAttachment("not-a-uri"), null);

  const extracted = extractInlineUriAttachments(
    "Summarize @gs://bucket/deck.pptx for me"
  );
  assert.equal(extracted.cleanedText, "Summarize for me");
  assert.deepEqual(extracted.extracted, [
    { name: "deck.pptx", gcs_uri: "gs://bucket/deck.pptx" },
  ]);

  const merged = mergeUniqueAttachments(
    [{ name: "brief.pdf", fixture_id: "fx_1" }],
    [
      { name: "brief.pdf", fixture_id: "fx_1" },
      { name: "deck.pptx", gcs_uri: "gs://bucket/deck.pptx" },
      { name: "deck.pptx", gcs_uri: "gs://bucket/deck.pptx" },
    ]
  );
  assert.equal(merged.length, 2);
});

test("removeTurnFromDraft deletes target turn and renumbers remaining expectations", () => {
  const draft = {
    ...createDraftCase([], [], 1),
    turns: [
      { turn: 3, question: "Follow up A", expected: "" },
      { turn: 4, question: "Follow up B", expected: "" },
      { turn: 5, question: "Follow up C", expected: "" },
    ],
    draftExpectations: { 3: "Exp A", 4: "Exp B", 5: "Exp C" },
    expandedTurns: { 3: false, 4: true, 5: true },
    review: { status: "PASS", score: 1 },
  };
  const updated = removeTurnFromDraft(draft, 4, 3);
  assert.deepEqual(
    updated.turns.map((t) => [t.turn, t.question]),
    [
      [3, "Follow up A"],
      [4, "Follow up C"],
    ]
  );
  assert.deepEqual(updated.draftExpectations, { 3: "Exp A", 4: "Exp C" });
  assert.deepEqual(updated.expandedTurns, { 3: false, 4: true });
  assert.equal(updated.review, null);
});

test("createDraftFromCase clones turns, tags, and expectations while clearing review and session", () => {
  const forked = createDraftFromCase(
    { id: "CASE-01", tags: ["smoke", "hr"] },
    [
      {
        turn: 1,
        question: "How many days?",
        expected: "18 days",
        attachments: [{ name: "policy.pdf", fixture_id: "fx_1" }],
        raw_response: { text: "18 days.", sources: ["policy.pdf"] },
        eval_review: { status: "PASS", score: 1, notes: "Exact" },
      },
      {
        turn: 2,
        question: "Carryover?",
        expected_answer: "5 days",
        expected_behavior: "Cite section 3",
        raw_response: { text: "Up to 5 days.", sources: [] },
      },
    ],
    [{ draftId: "DRAFT-1" }],
    [{ id: "CASE-01" }],
    99999
  );

  assert.equal(forked.draftId, "DRAFT-2");
  assert.equal(forked.sourceCaseId, "CASE-01");
  assert.deepEqual(forked.tags, ["smoke", "hr"]);
  assert.equal(forked.sessionId, null);
  assert.equal(forked.review, null);
  assert.equal(forked.createdAt, 99999);
  assert.deepEqual(forked.draftExpectations, {
    1: "18 days",
    2: "5 days\n\nCite section 3",
  });
  assert.equal(forked.turns[0].eval_review, undefined);
  assert.equal(forked.turns[0].raw_response?.text, "18 days.");
  assert.deepEqual(forked.turns[0].attachments, [
    { name: "policy.pdf", fixture_id: "fx_1" },
  ]);
});

test("hasCompletedAgentResponse enforces agent response presence and error-free state", () => {
  assert.equal(
    hasCompletedAgentResponse({
      streaming: false,
      raw_response: { text: "Hello", sources: [] },
    }),
    true
  );
  assert.equal(
    hasCompletedAgentResponse({
      streaming: true,
      raw_response: { text: "Partial", sources: [] },
    }),
    false
  );
  assert.equal(
    hasCompletedAgentResponse({
      streaming: false,
      error: "Request aborted",
      raw_response: { text: "", sources: [] },
    }),
    false
  );
  assert.equal(
    hasCompletedAgentResponse({
      streaming: false,
      raw_response: { text: "", sources: [], error: "Agent error" },
    }),
    false
  );
  assert.equal(
    hasCompletedAgentResponse({
      streaming: false,
      raw_response: undefined,
    }),
    false
  );
});
