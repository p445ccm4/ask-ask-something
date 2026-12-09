import assert from "node:assert/strict";
import test from "node:test";
import { formatCaseTotalScoreLabel, formatScoreUnit } from "./caseScoreDisplay.ts";

test("formatScoreUnit preserves one decimal for integers and trims extra zeros", () => {
  assert.equal(formatScoreUnit(2), "2.0");
  assert.equal(formatScoreUnit(0), "0.0");
  assert.equal(formatScoreUnit(1.5), "1.5");
  assert.equal(formatScoreUnit(1.25), "1.25");
  assert.equal(formatScoreUnit(1.500001), "1.5");
});

test("formatCaseTotalScoreLabel sums turn scores directly without rounding drift", () => {
  assert.equal(
    formatCaseTotalScoreLabel({
      normalizedScore: 0.75,
      turnCount: 2,
      turnScores: [1, 0.5],
    }),
    "1.5/2.0"
  );

  assert.equal(
    formatCaseTotalScoreLabel({
      normalizedScore: 1,
      turnCount: 2,
      turnScores: [1, 1],
    }),
    "2.0/2.0"
  );

  assert.equal(
    formatCaseTotalScoreLabel({
      normalizedScore: 0.67,
      turnCount: 3,
      turnScores: [1, 1, 0],
    }),
    "2.0/3.0"
  );
});

test("formatCaseTotalScoreLabel uses normalizedScore * turnCount for multi-run mean or summary fallback", () => {
  assert.equal(
    formatCaseTotalScoreLabel({
      normalizedScore: 0.75,
      turnCount: 2,
      turnScores: [1, 1],
      isMultiRunMean: true,
    }),
    "1.5/2.0"
  );

  assert.equal(
    formatCaseTotalScoreLabel({
      normalizedScore: 0.5,
      turnCount: 2,
    }),
    "1.0/2.0"
  );
});

test("formatCaseTotalScoreLabel falls back safely when turnCount is unknown or score is missing", () => {
  assert.equal(
    formatCaseTotalScoreLabel({
      normalizedScore: 0.75,
      turnCount: 0,
    }),
    "0.75/1.0"
  );

  assert.equal(
    formatCaseTotalScoreLabel({
      normalizedScore: undefined,
      turnCount: 2,
    }),
    null
  );
});
