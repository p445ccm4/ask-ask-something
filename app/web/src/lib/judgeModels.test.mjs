import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_MODEL_OPTIONS } from "../../../vendor/antigravity-workbench/ui/src/constants.ts";
import {
  DEFAULT_JUDGE_MODEL_ID,
  resolveJudgeModelOptions,
} from "./judgeModels.ts";

test("resolveJudgeModelOptions shares concrete DEFAULT_MODEL_OPTIONS without Auto", () => {
  const options = resolveJudgeModelOptions(DEFAULT_MODEL_OPTIONS, DEFAULT_JUDGE_MODEL_ID);
  assert.equal(options.some((m) => m.id === ""), false);
  assert.deepEqual(
    options.map((m) => m.id),
    DEFAULT_MODEL_OPTIONS.filter((m) => m.id !== "").map((m) => m.id)
  );
  assert.equal(
    options.some((m) => m.id === DEFAULT_JUDGE_MODEL_ID),
    true
  );
});

test("resolveJudgeModelOptions reflects fetched models, deduplicates, and preserves custom saved value", () => {
  const fetched = [
    { id: "", label: "Auto (gemini-4-hydrogen)" },
    { id: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen" },
    { id: "gemini-4-argon", label: "Gemini 4 Argon" },
    { id: "gemini-4-argon", label: "Duplicate Argon" },
    { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash" },
  ];

  const standard = resolveJudgeModelOptions(fetched, "gemini-4-argon");
  assert.deepEqual(standard, [
    { id: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen" },
    { id: "gemini-4-argon", label: "Gemini 4 Argon" },
    { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash" },
  ]);

  const withCustom = resolveJudgeModelOptions(fetched, "gemini-2.0-flash-exp");
  assert.deepEqual(withCustom, [
    { id: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen" },
    { id: "gemini-4-argon", label: "Gemini 4 Argon" },
    { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash" },
    { id: "gemini-2.0-flash-exp", label: "gemini-2.0-flash-exp" },
  ]);
});

test("resolveJudgeModelOptions falls back safely when list is empty or Auto-only", () => {
  const fallback = resolveJudgeModelOptions([{ id: "", label: "Auto" }], "gemini-2.5-flash");
  assert.deepEqual(fallback, [{ id: "gemini-2.5-flash", label: "gemini-2.5-flash" }]);

  const empty = resolveJudgeModelOptions([], "");
  assert.deepEqual(empty, []);
});
