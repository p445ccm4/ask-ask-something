import assert from "node:assert/strict";
import test from "node:test";
import {
  computeTranscriptThumbMetrics,
  computeTranscriptTurnWindow,
  findActiveTranscriptTurnIndex,
} from "./turnScrollerWindow.ts";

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
