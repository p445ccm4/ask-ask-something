import assert from "node:assert/strict";
import test from "node:test";
import {
  buildTranscriptMinimapEntries,
  computeAlignedTranscriptPositions,
  computeTranscriptThumbMetrics,
  computeTranscriptTurnWindow,
  findActiveTranscriptTurnIndex,
} from "./turnScrollerWindow.ts";

test("buildTranscriptMinimapEntries emits user/assistant snippets and eval statuses", () => {
  const entries = buildTranscriptMinimapEntries(
    [
      {
        turn: 1,
        question: "How many days of annual leave do permanent employees get per year?",
        raw_response: {
          text: "Permanent employees receive 18 days of paid annual leave every year.",
        },
        eval_review: { status: "PASS" },
      },
      {
        turn: 2,
        question: "What if I resign mid-year?",
        raw_response: { error: "Gateway timeout" },
        uat_review: { status: "FAIL" },
      },
      {
        turn: 3,
        question: "Any carryover limit?",
      },
    ],
    34
  );

  assert.equal(entries.length, 6);
  assert.equal(entries[0].key, "1-u");
  assert.equal(entries[0].role, "user");
  assert.equal(entries[0].status, "NONE");
  assert.ok(entries[0].snippet.length <= 34);
  assert.ok(entries[0].snippet.endsWith("…"));

  assert.equal(entries[1].key, "1-a");
  assert.equal(entries[1].role, "assistant");
  assert.equal(entries[1].status, "PASS");

  assert.equal(entries[3].key, "2-a");
  assert.equal(entries[3].status, "FAIL");
  assert.equal(entries[3].snippet, "Error: Gateway timeout");

  assert.equal(entries[5].key, "3-a");
  assert.equal(entries[5].status, "PENDING");
  assert.equal(entries[5].snippet, "Not evaluated yet");
});

test("computeAlignedTranscriptPositions preserves sparse heights and separates clusters", () => {
  const sparse = computeAlignedTranscriptPositions([0.1, 0.5, 0.85], 400, 20, 12);
  assert.deepEqual(sparse, [40, 200, 340]);

  const clustered = computeAlignedTranscriptPositions(
    [0.5, 0.505, 0.51],
    400,
    20,
    12
  );
  assert.equal(clustered[0], 200);
  assert.equal(clustered[1], 220);
  assert.equal(clustered[2], 240);
});

test("computeTranscriptTurnWindow slices dense transcripts without bottom clamping", () => {
  const ratios = Array.from({ length: 24 }, (_, i) => i / 24);
  const containerHeight = 360;
  const rowStep = 24;
  const edgePadding = 8;

  const mid = computeTranscriptTurnWindow({
    ratios,
    cursorRatio: 0.5,
    containerHeight,
    maxVisible: 10,
    rowStep,
    edgePadding,
  });
  assert.equal(mid.end - mid.start, 10);
  assert.ok(mid.anchorTopPx >= edgePadding);
  assert.ok(mid.anchorTopPx + 10 * rowStep <= containerHeight - edgePadding);

  const bottom = computeTranscriptTurnWindow({
    ratios,
    cursorRatio: 0.99,
    containerHeight,
    maxVisible: 10,
    rowStep,
    edgePadding,
  });
  assert.equal(bottom.start, 14);
  assert.equal(bottom.end, 24);
  assert.ok(bottom.anchorTopPx + 10 * rowStep <= containerHeight - edgePadding);
});

test("computeTranscriptThumbMetrics handles unscrollable and min-clamped bounds", () => {
  assert.deepEqual(computeTranscriptThumbMetrics(0, 500, 500), {
    scrollable: false,
    thumbHeightPct: 100,
    thumbTopPct: 0,
  });

  const tiny = computeTranscriptThumbMetrics(4000, 5000, 200, 14);
  assert.equal(tiny.scrollable, true);
  assert.equal(tiny.thumbHeightPct, 14);
  assert.ok(Math.abs(tiny.thumbTopPct - (4000 / 4800) * 86) < 1e-6);
});

test("findActiveTranscriptTurnIndex returns latest turn above probe offset", () => {
  const ratios = [0.02, 0.3, 0.65];
  assert.equal(findActiveTranscriptTurnIndex(ratios, 0, 1000, 48), 0);
  assert.equal(findActiveTranscriptTurnIndex(ratios, 280, 1000, 48), 1);
  assert.equal(findActiveTranscriptTurnIndex(ratios, 620, 1000, 48), 2);
});
