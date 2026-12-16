import assert from "node:assert/strict";
import test from "node:test";
import {
  CONCURRENCY_PRESETS,
  DEFAULT_EVAL_CONCURRENCY,
  MAX_EVAL_CONCURRENCY,
  MIN_EVAL_CONCURRENCY,
  normalizeAppSettings,
  normalizeEvalConcurrency,
  parseConcurrencyInput,
} from "./appSettings.ts";

test("appSettings constants match backend defaults and bounds", () => {
  assert.equal(DEFAULT_EVAL_CONCURRENCY, 50);
  assert.equal(MIN_EVAL_CONCURRENCY, 1);
  assert.equal(MAX_EVAL_CONCURRENCY, 200);
  assert.deepEqual(CONCURRENCY_PRESETS, [10, 25, 50, 100]);
});

test("parseConcurrencyInput validates integer bounds 1..200", () => {
  assert.deepEqual(parseConcurrencyInput("50"), {
    valid: true,
    value: 50,
    error: null,
  });
  assert.deepEqual(parseConcurrencyInput(1), {
    valid: true,
    value: 1,
    error: null,
  });
  assert.deepEqual(parseConcurrencyInput("200"), {
    valid: true,
    value: 200,
    error: null,
  });

  for (const bad of ["", "   ", "0", "-5", "201", "10.5", "abc"]) {
    const res = parseConcurrencyInput(bad);
    assert.equal(res.valid, false, `Expected '${bad}' to be invalid`);
    assert.equal(res.value, null);
    assert.ok(typeof res.error === "string" && res.error.length > 0);
  }
});

test("normalizeEvalConcurrency handles valid ints and falls back safely", () => {
  assert.equal(normalizeEvalConcurrency(100), 100);
  assert.equal(normalizeEvalConcurrency(1), 1);
  assert.equal(normalizeEvalConcurrency(200), 200);
  assert.equal(normalizeEvalConcurrency(0), 50);
  assert.equal(normalizeEvalConcurrency(201), 50);
  assert.equal(normalizeEvalConcurrency(10.5), 50);
  assert.equal(normalizeEvalConcurrency(null), 50);
  assert.equal(normalizeEvalConcurrency("bad"), 50);
});

test("normalizeAppSettings normalizes both eval_concurrency and theme", () => {
  assert.deepEqual(normalizeAppSettings(null), {
    eval_concurrency: 50,
    theme: "light",
  });
  assert.deepEqual(
    normalizeAppSettings({ eval_concurrency: 75, theme: "dark" }),
    {
      eval_concurrency: 75,
      theme: "dark",
    }
  );
  assert.deepEqual(
    normalizeAppSettings({ eval_concurrency: 999, theme: "sepia" }),
    {
      eval_concurrency: 50,
      theme: "light",
    }
  );
  assert.deepEqual(
    normalizeAppSettings({ eval_concurrency: 50, theme: "system" }),
    {
      eval_concurrency: 50,
      theme: "light",
    }
  );
});
