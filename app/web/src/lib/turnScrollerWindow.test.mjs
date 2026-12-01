import assert from "node:assert/strict";
import test from "node:test";
import {
  attachTranscriptScrollObservers,
  buildTranscriptMinimapEntries,
  computeAlignedTranscriptPositions,
  computeTranscriptThumbMetrics,
  computeTranscriptTurnWindow,
  createThrottledMeasureScheduler,
  findActiveTranscriptTurnIndex,
  resolveMinimapCanvasHeight,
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

test("resolveMinimapCanvasHeight uses container fallback before mount and measured height after mount", () => {
  assert.equal(resolveMinimapCanvasHeight(0, 600), 556);
  assert.equal(resolveMinimapCanvasHeight(0, 120), 180);
  assert.equal(resolveMinimapCanvasHeight(412, 600), 412);
  assert.equal(resolveMinimapCanvasHeight(140, 600), 180);
});

test("attachTranscriptScrollObservers observes all inner turn children and handles mutations and disposal", () => {
  const observed = new Set();
  const unobserved = [];
  let resizeCb = null;
  let mutationCb = null;
  let mutationObservedTarget = null;
  let mutationObservedOptions = null;
  let resizeDisconnected = false;
  let mutationDisconnected = false;
  const scrollListeners = new Set();
  const rafQueue = new Map();
  let nextRafId = 1;

  const parentEl = { tagName: "DIV", id: "parent" };
  const turn1 = { tagName: "DIV", id: "turn-1" };
  const turn2 = { tagName: "DIV", id: "turn-2" };
  const turn3 = { tagName: "DIV", id: "turn-3" };
  const el = {
    parentElement: parentEl,
    children: [turn1, turn2],
    addEventListener(type, fn) {
      if (type === "scroll") scrollListeners.add(fn);
    },
    removeEventListener(type, fn) {
      if (type === "scroll") scrollListeners.delete(fn);
    },
  };

  let scheduleCount = 0;
  let scrollCount = 0;

  const handle = attachTranscriptScrollObservers({
    el,
    onScheduleMeasure: () => {
      scheduleCount += 1;
    },
    onScroll: () => {
      scrollCount += 1;
    },
    createResizeObserver: (cb) => {
      resizeCb = cb;
      return {
        observe(target) {
          observed.add(target);
        },
        unobserve(target) {
          observed.delete(target);
          unobserved.push(target);
        },
        disconnect() {
          resizeDisconnected = true;
          observed.clear();
        },
      };
    },
    createMutationObserver: (cb) => {
      mutationCb = cb;
      return {
        observe(target, opts) {
          mutationObservedTarget = target;
          mutationObservedOptions = opts;
        },
        disconnect() {
          mutationDisconnected = true;
        },
      };
    },
    scheduleRaf: (cb) => {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    },
    cancelRaf: (id) => {
      rafQueue.delete(id);
    },
  });

  // Observes scroll viewport, parent wrapper, AND every inner turn child
  assert.equal(observed.has(el), true);
  assert.equal(observed.has(parentEl), true);
  assert.equal(observed.has(turn1), true);
  assert.equal(observed.has(turn2), true);
  assert.equal(mutationObservedTarget, el);
  assert.deepEqual(mutationObservedOptions, { childList: true });

  // Inner child resize (e.g. delayed KaTeX / Mermaid render) triggers re-measure
  resizeCb();
  assert.equal(scheduleCount, 1);

  // Filter / turn-list mutation swaps observed children and triggers re-measure
  el.children = [turn2, turn3];
  mutationCb();
  assert.deepEqual(unobserved, [turn1]);
  assert.equal(observed.has(turn1), false);
  assert.equal(observed.has(turn2), true);
  assert.equal(observed.has(turn3), true);
  assert.equal(scheduleCount, 2);

  // Scroll events coalesce into a single RAF
  for (const fn of scrollListeners) {
    fn();
    fn();
  }
  assert.equal(rafQueue.size, 1);
  for (const [id, cb] of rafQueue) {
    rafQueue.delete(id);
    cb();
  }
  assert.equal(scrollCount, 1);

  // Dispose cleans up both observers, scroll listener, and pending RAF
  for (const fn of scrollListeners) fn();
  assert.equal(rafQueue.size, 1);
  handle.dispose();
  assert.equal(resizeDisconnected, true);
  assert.equal(mutationDisconnected, true);
  assert.equal(scrollListeners.size, 0);
  assert.equal(rafQueue.size, 0);
});

test("createThrottledMeasureScheduler throttles bursts and guarantees trailing measurement", () => {
  let currentTime = 100;
  let measureCount = 0;
  let nextRafId = 1;
  let nextTimerId = 1;
  const rafs = new Map();
  const timers = new Map();

  const scheduler = createThrottledMeasureScheduler({
    throttleMs: 80,
    now: () => currentTime,
    onMeasure: () => {
      measureCount += 1;
    },
    scheduleRaf: (cb) => {
      const id = nextRafId++;
      rafs.set(id, cb);
      return id;
    },
    cancelRaf: (id) => {
      rafs.delete(id);
    },
    setTimer: (cb, ms) => {
      const id = nextTimerId++;
      timers.set(id, { cb, ms });
      return id;
    },
    clearTimer: (id) => {
      timers.delete(id);
    },
  });

  const flushRafs = () => {
    for (const [id, cb] of [...rafs.entries()]) {
      rafs.delete(id);
      cb();
    }
  };

  scheduler.schedule(false);
  assert.equal(rafs.size, 1);
  flushRafs();
  assert.equal(measureCount, 1);

  currentTime = 120;
  scheduler.schedule(false);
  scheduler.schedule(false);
  assert.equal(rafs.size, 0);
  assert.equal(timers.size, 1);
  const [{ ms }] = [...timers.values()];
  assert.equal(ms, 60);

  currentTime = 130;
  scheduler.schedule(true);
  assert.equal(timers.size, 0);
  assert.equal(rafs.size, 1);
  flushRafs();
  assert.equal(measureCount, 2);

  currentTime = 150;
  scheduler.schedule(false);
  assert.equal(timers.size, 1);
  const [[tid, entry]] = [...timers.entries()];
  timers.delete(tid);
  currentTime = 210;
  entry.cb();
  assert.equal(rafs.size, 1);
  flushRafs();
  assert.equal(measureCount, 3);

  currentTime = 220;
  scheduler.schedule(false);
  assert.equal(timers.size, 1);
  scheduler.markMeasured();
  assert.equal(timers.size, 0);

  scheduler.dispose();
  currentTime = 500;
  scheduler.schedule(true);
  assert.equal(rafs.size, 0);
});
