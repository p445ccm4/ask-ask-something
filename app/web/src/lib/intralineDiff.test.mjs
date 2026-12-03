import assert from "node:assert/strict";
import test from "node:test";
import {
  computeDiffLines,
  computeIntralineSegments,
  tokenizeDiffLine,
} from "./intralineDiff.ts";

test("tokenizeDiffLine splits identifiers, whitespace, and punctuation", () => {
  assert.deepEqual(tokenizeDiffLine("const x = 42;"), [
    "const",
    " ",
    "x",
    " ",
    "=",
    " ",
    "42",
    ";",
  ]);
});

test("computeIntralineSegments highlights only changed tokens and merges contiguous changes", () => {
  const { oldSegments, newSegments } = computeIntralineSegments(
    '  model = "gemini-2.0-flash", temperature=0.2',
    '  model = "gemini-2.5-pro", temperature=0.2'
  );

  assert.deepEqual(oldSegments, [
    { text: '  model = "gemini-2.', changed: false },
    { text: "0", changed: true },
    { text: "-", changed: false },
    { text: "flash", changed: true },
    { text: '", temperature=0.2', changed: false },
  ]);
  assert.deepEqual(newSegments, [
    { text: '  model = "gemini-2.', changed: false },
    { text: "5", changed: true },
    { text: "-", changed: false },
    { text: "pro", changed: true },
    { text: '", temperature=0.2', changed: false },
  ]);

  const merged = computeIntralineSegments(
    "return computeValue(alpha, beta);",
    "return computeValue(alpha, gamma + delta);"
  );
  assert.deepEqual(merged.oldSegments, [
    { text: "return computeValue(alpha, ", changed: false },
    { text: "beta", changed: true },
    { text: ");", changed: false },
  ]);
  assert.deepEqual(merged.newSegments, [
    { text: "return computeValue(alpha, ", changed: false },
    { text: "gamma + delta", changed: true },
    { text: ");", changed: false },
  ]);
});

test("computeDiffLines pairs matching del/add blocks and skips headers/unmatched blocks", () => {
  const diff = [
    "diff --git a/src/app.ts b/src/app.ts",
    "--- a/src/app.ts",
    "+++ b/src/app.ts",
    "@@ -1,3 +1,4 @@",
    " const unchanged = true;",
    "-const count = 1;",
    "+const count = 2;",
    "+const addedOnly = 3;",
  ].join("\n");

  const lines = computeDiffLines(diff);
  assert.equal(lines[0].kind, "meta");
  assert.equal(lines[3].kind, "hunk");
  assert.equal(lines[4].kind, "context");
  assert.equal(lines[5].kind, "del");
  assert.equal(lines[6].kind, "add");
  assert.equal(lines[7].kind, "add");

  // Unmatched del(1) vs add(2) should not highlight intraline changes
  assert.deepEqual(lines[5].segments, [{ text: "const count = 1;", changed: false }]);

  const matchedDiff = [
    "@@ -1,2 +1,2 @@",
    "-const count = 1;",
    "+const count = 2;",
  ].join("\n");
  const matchedLines = computeDiffLines(matchedDiff);
  assert.deepEqual(matchedLines[1].segments, [
    { text: "const count = ", changed: false },
    { text: "1", changed: true },
    { text: ";", changed: false },
  ]);
  assert.deepEqual(matchedLines[2].segments, [
    { text: "const count = ", changed: false },
    { text: "2", changed: true },
    { text: ";", changed: false },
  ]);
});

test("computeIntralineSegments skips intraline diff on excessively long lines", () => {
  const longA = "a".repeat(600);
  const longB = "a".repeat(599) + "b";
  const { oldSegments, newSegments } = computeIntralineSegments(longA, longB);
  assert.deepEqual(oldSegments, [{ text: longA, changed: false }]);
  assert.deepEqual(newSegments, [{ text: longB, changed: false }]);
});
