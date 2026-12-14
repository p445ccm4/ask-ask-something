import assert from "node:assert/strict";
import test from "node:test";
import {
  dedupeCaseIds,
  formatCaseIdsFilterDisplay,
  formatCaseIdsParam,
  getVisibleSelectionState,
  orderSelectedCaseIds,
  parseCaseIdsFilter,
  pruneSelectionToKnownIds,
  serializeCaseIdsFilter,
  toggleCaseSelection,
  toggleSelectAllVisible,
} from "./caseSelection.ts";

test("toggleCaseSelection adds and removes individual case IDs without mutating input", () => {
  const initial = new Set(["HR-01"]);
  const added = toggleCaseSelection(initial, "HR-02");
  assert.deepEqual([...initial], ["HR-01"]);
  assert.deepEqual([...added], ["HR-01", "HR-02"]);

  const removed = toggleCaseSelection(added, "HR-01");
  assert.deepEqual([...removed], ["HR-02"]);

  const ignoredBlank = toggleCaseSelection(removed, "   ");
  assert.deepEqual([...ignoredBlank], ["HR-02"]);
});

test("getVisibleSelectionState detects none, partial, and all visible selection", () => {
  const visible = ["HR-01", "HR-02", "HR-03"];

  const none = getVisibleSelectionState(visible, new Set());
  assert.equal(none.allVisibleSelected, false);
  assert.equal(none.someVisibleSelected, false);
  assert.equal(none.selectedVisibleCount, 0);

  const partial = getVisibleSelectionState(visible, new Set(["HR-02", "OUTSIDE"]));
  assert.equal(partial.allVisibleSelected, false);
  assert.equal(partial.someVisibleSelected, true);
  assert.equal(partial.selectedVisibleCount, 1);
  assert.equal(partial.selectedTotalCount, 2);

  const all = getVisibleSelectionState(visible, new Set(["HR-01", "HR-02", "HR-03"]));
  assert.equal(all.allVisibleSelected, true);
  assert.equal(all.someVisibleSelected, false);
  assert.equal(all.selectedVisibleCount, 3);
});

test("toggleSelectAllVisible selects remaining visible items or clears visible items", () => {
  const visible = ["HR-01", "HR-02", "HR-03"];
  const partial = new Set(["HR-01", "OTHER"]);

  const selectAll = toggleSelectAllVisible(visible, partial);
  assert.deepEqual([...selectAll].sort(), ["HR-01", "HR-02", "HR-03", "OTHER"]);

  const clearVisible = toggleSelectAllVisible(visible, selectAll);
  assert.deepEqual([...clearVisible], ["OTHER"]);
});

test("pruneSelectionToKnownIds preserves identity when nothing changed and removes stale IDs", () => {
  const current = new Set(["HR-01", "HR-02"]);
  const unchanged = pruneSelectionToKnownIds(current, ["HR-01", "HR-02", "HR-03"]);
  assert.equal(unchanged, current);

  const pruned = pruneSelectionToKnownIds(current, ["HR-02", "HR-03"]);
  assert.deepEqual([...pruned], ["HR-02"]);
});

test("orderSelectedCaseIds preserves visible list order and appends remaining IDs", () => {
  const ordered = orderSelectedCaseIds(
    new Set(["HR-03", "HR-01", "HR-99"]),
    [{ id: "HR-01" }, { id: "HR-02" }, { id: "HR-03" }]
  );
  assert.deepEqual(ordered, ["HR-01", "HR-03", "HR-99"]);
});

test("formatCaseIdsParam trims, deduplicates, and joins case IDs", () => {
  assert.equal(
    formatCaseIdsParam([" HR-01 ", "HR-02", "HR-01", "", "HR-03"]),
    "HR-01,HR-02,HR-03"
  );
});

test("parseCaseIdsFilter and serializeCaseIdsFilter preserve commas and special characters", () => {
  const commaId = "Show storyline, when prompting with document.";
  const bracketId = "[Draft] Case, v2";

  assert.deepEqual(dedupeCaseIds([` ${commaId} `, commaId, "", "PG-001"]), [
    commaId,
    "PG-001",
  ]);
  assert.deepEqual(parseCaseIdsFilter([commaId, "PG-001"]), [commaId, "PG-001"]);

  const serializedSingle = serializeCaseIdsFilter([commaId]);
  assert.equal(serializedSingle, JSON.stringify([commaId]));
  assert.deepEqual(parseCaseIdsFilter(serializedSingle), [commaId]);
  assert.equal(formatCaseIdsFilterDisplay(serializedSingle), commaId);

  const serializedMulti = serializeCaseIdsFilter([commaId, bracketId]);
  assert.deepEqual(parseCaseIdsFilter(serializedMulti), [commaId, bracketId]);
  assert.equal(formatCaseIdsFilterDisplay(serializedMulti), `${commaId}, ${bracketId}`);

  // Comma-free IDs stay plain text for backward compatibility
  assert.equal(serializeCaseIdsFilter(["PG-001"]), "PG-001");
  assert.equal(serializeCaseIdsFilter(["PG-001", "PG-002"]), "PG-001,PG-002");
  assert.deepEqual(parseCaseIdsFilter("PG-001, PG-002"), ["PG-001", "PG-002"]);
  assert.equal(formatCaseIdsFilterDisplay("PG-001,PG-002"), "PG-001, PG-002");
});
