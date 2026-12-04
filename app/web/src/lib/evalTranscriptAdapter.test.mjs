import assert from "node:assert/strict";
import test from "node:test";
import {
  countMissingExpectations,
  getTurnExpectation,
  turnsToChatMessages,
} from "./evalTranscriptAdapter.ts";

test("getTurnExpectation prefers explicit expected and merges legacy fields", () => {
  assert.equal(
    getTurnExpectation({
      turn: 1,
      question: "Q",
      expected_answer: "A",
      expected_behavior: "B",
    }),
    "A\n\nB"
  );
  assert.equal(
    getTurnExpectation({
      turn: 1,
      question: "Q",
      expected: "",
      expected_answer: "Legacy A",
    }),
    ""
  );
  assert.equal(
    getTurnExpectation({
      turn: 1,
      question: "Q",
      expected: "Unified E",
      expected_answer: "Legacy A",
    }),
    "Unified E"
  );
});

test("countMissingExpectations counts blank or whitespace-only turns", () => {
  const count = countMissingExpectations([
    { turn: 1, question: "Q1", expected: "Good" },
    { turn: 2, question: "Q2", expected: "   " },
    { turn: 3, question: "Q3" },
    { turn: 4, question: "Q4", expected_behavior: "Calls tool" },
  ]);
  assert.equal(count, 2);
});

test("turnsToChatMessages maps alternating user/assistant ChatMessage items with tool_events", () => {
  const { messages, metaByMsgIndex } = turnsToChatMessages([
    {
      turn: 1,
      question: "Find Q4 deck",
      expected: "Should call search tool",
      raw_response: {
        text: "Found deck at https://example.com/a。",
        sources: ["deck.pdf"],
        tool_events: [
          { type: "tool_call", name: "search", args: { q: "Q4" } },
          { type: "tool_result", name: "search", result: "1 hit" },
        ],
      },
    },
    {
      turn: 2,
      question: "Summarize slide 1",
      expected: "",
      streaming: true,
      raw_response: { text: "Summarizing..." },
    },
  ]);

  assert.equal(messages.length, 4);
  assert.equal(messages[0].role, "user");
  assert.equal(messages[0].content, "Find Q4 deck");
  assert.equal(messages[1].role, "assistant");
  assert.match(messages[1].content, /<https:\/\/example\.com\/a>。/);
  assert.equal(messages[1].tool_events?.length, 2);
  assert.equal(messages[3].streaming, true);
  assert.equal(messages[3].content, "Summarizing...");
  assert.equal(metaByMsgIndex[1].turnNumber, 1);
  assert.equal(metaByMsgIndex[2].turnNumber, 2);
});
