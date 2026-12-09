import assert from "node:assert/strict";
import test from "node:test";
import { resolveExpectationEditTransition } from "./expectationEditState.ts";

test("clicking expectation bubble keeps inline editor open while clean", () => {
  const res = resolveExpectationEditTransition({
    editing: true,
    saveInFlight: false,
    editable: true,
    hasSaveHandler: true,
    saving: false,
    isDirty: false,
    hasSaveError: false,
  });

  assert.deepEqual(res, { editing: true, saveInFlight: false });
});

test("exits inline edit mode only after an in-flight save completes cleanly", () => {
  // 1. User types an edit
  let state = resolveExpectationEditTransition({
    editing: true,
    saveInFlight: false,
    editable: true,
    hasSaveHandler: true,
    saving: false,
    isDirty: true,
    hasSaveError: false,
  });
  assert.deepEqual(state, { editing: true, saveInFlight: false });

  // 2. User clicks Save -> saving becomes true
  state = resolveExpectationEditTransition({
    ...state,
    editable: true,
    hasSaveHandler: true,
    saving: true,
    isDirty: true,
    hasSaveError: false,
  });
  assert.deepEqual(state, { editing: true, saveInFlight: true });

  // 3. Save finishes cleanly -> saving false, isDirty false, no error
  state = resolveExpectationEditTransition({
    ...state,
    editable: true,
    hasSaveHandler: true,
    saving: false,
    isDirty: false,
    hasSaveError: false,
  });
  assert.deepEqual(state, { editing: false, saveInFlight: false });
});

test("handles delayed dirty-clear after saving finishes", () => {
  // Render where saving turned false one frame before isDirty cleared
  let state = resolveExpectationEditTransition({
    editing: true,
    saveInFlight: true,
    editable: true,
    hasSaveHandler: true,
    saving: false,
    isDirty: true,
    hasSaveError: false,
  });
  assert.deepEqual(state, { editing: true, saveInFlight: true });

  // Next render when expectation prop catches up with originalExpectation
  state = resolveExpectationEditTransition({
    ...state,
    editable: true,
    hasSaveHandler: true,
    saving: false,
    isDirty: false,
    hasSaveError: false,
  });
  assert.deepEqual(state, { editing: false, saveInFlight: false });
});

test("stays in edit mode and clears saveInFlight when save fails", () => {
  const state = resolveExpectationEditTransition({
    editing: true,
    saveInFlight: true,
    editable: true,
    hasSaveHandler: true,
    saving: false,
    isDirty: true,
    hasSaveError: true,
  });
  assert.deepEqual(state, { editing: true, saveInFlight: false });
});

test("closes inline edit mode if card becomes non-editable", () => {
  const state = resolveExpectationEditTransition({
    editing: true,
    saveInFlight: true,
    editable: false,
    hasSaveHandler: true,
    saving: false,
    isDirty: false,
    hasSaveError: false,
  });
  assert.deepEqual(state, { editing: false, saveInFlight: false });
});
