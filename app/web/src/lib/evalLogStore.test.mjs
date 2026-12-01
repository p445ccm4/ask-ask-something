import assert from "node:assert/strict";
import test from "node:test";
import {
  capLogLines,
  createEvalLogStore,
  MAX_EVAL_LOG_LINES,
} from "./evalLogStore.ts";

test("capLogLines retains tail lines up to maxLines and tracks truncated count", () => {
  const short = capLogLines(["a", "b"], 5);
  assert.deepEqual(short, {
    lines: ["a", "b"],
    truncatedCount: 0,
    totalCount: 2,
  });

  const many = Array.from({ length: MAX_EVAL_LOG_LINES + 25 }, (_, i) => `line-${i}`);
  const capped = capLogLines(many);
  assert.equal(capped.lines.length, MAX_EVAL_LOG_LINES);
  assert.equal(capped.truncatedCount, 25);
  assert.equal(capped.totalCount, MAX_EVAL_LOG_LINES + 25);
  assert.equal(capped.lines[0], "line-25");
  assert.equal(capped.lines[capped.lines.length - 1], `line-${MAX_EVAL_LOG_LINES + 24}`);
});

test("createEvalLogStore batches pushed lines on timer and notifies subscribers once per batch", async () => {
  const store = createEvalLogStore({ flushMs: 30, maxLines: 100 });
  let notifications = 0;
  const unsub = store.subscribe(() => {
    notifications += 1;
  });

  store.push("line-1");
  store.push("line-2");
  store.push("line-3");

  // Not yet flushed synchronously
  assert.equal(notifications, 0);
  assert.equal(store.getSnapshot().lines.length, 0);

  await new Promise((resolve) => setTimeout(resolve, 60));

  assert.equal(notifications, 1);
  assert.deepEqual(store.getSnapshot(), {
    lines: ["line-1", "line-2", "line-3"],
    truncatedCount: 0,
    totalCount: 3,
  });

  unsub();
  store.dispose();
});

test("createEvalLogStore flushes immediately on pushImmediate and enforces rolling tail cap", async () => {
  const store = createEvalLogStore({ flushMs: 50, maxLines: 4 });
  let notifications = 0;
  store.subscribe(() => {
    notifications += 1;
  });

  store.push("l1");
  store.push("l2");
  store.push("l3");
  // Immediate flush (simulating done/error/cancel) should coalesce pending + terminal line
  store.pushImmediate("Finished (completed, exit=0).");

  assert.equal(notifications, 1);
  assert.deepEqual(store.getSnapshot(), {
    lines: ["l1", "l2", "l3", "Finished (completed, exit=0)."],
    truncatedCount: 0,
    totalCount: 4,
  });

  // No extra notification after timer window elapses
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(notifications, 1);

  // Pushing past maxLines drops oldest lines
  store.push("l4");
  store.push("l5");
  store.flush();
  assert.equal(notifications, 2);
  assert.deepEqual(store.getSnapshot(), {
    lines: ["l3", "Finished (completed, exit=0).", "l4", "l5"],
    truncatedCount: 2,
    totalCount: 6,
  });

  // Pending lines cleared on reset
  store.push("stale-line");
  store.reset(["Restarted"]);
  assert.equal(notifications, 3);
  assert.deepEqual(store.getSnapshot(), {
    lines: ["Restarted"],
    truncatedCount: 0,
    totalCount: 1,
  });

  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(notifications, 3);
  store.dispose();
});
