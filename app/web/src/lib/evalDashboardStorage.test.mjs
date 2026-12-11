import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_EVAL_DASHBOARD_STATE,
  getEvalDashboardStorageKey,
  getWidgetOpenStorageKey,
  readEvalDashboardState,
  readStoredWidgetOpen,
  sanitizeDraftCasesForStorage,
  writeEvalDashboardState,
  writeStoredWidgetOpen,
} from "./evalDashboardStorage.ts";

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
  };
}

test("getEvalDashboardStorageKey encodes project, env, and suite safely", () => {
  assert.equal(getEvalDashboardStorageKey("", "dev", "default"), "");
  assert.equal(getEvalDashboardStorageKey("ask-hr", "dev", ""), "");
  assert.equal(
    getEvalDashboardStorageKey("my proj/1", "DEV", "suite 1"),
    "ask-workbench:eval-dashboard:my%20proj%2F1:dev:suite%201"
  );
});

test("writeEvalDashboardState and readEvalDashboardState round-trip drafts and filters cleanly", () => {
  const storage = createMemoryStorage();
  const key = getEvalDashboardStorageKey("ask-hr", "dev", "default");

  const state = {
    draftCases: [
      {
        draftId: "DRAFT-1",
        sourceCaseId: "CASE-02",
        turns: [
          {
            turn: 1,
            question: "What is leave policy?",
            expected: "Should explain annual leave",
            streaming: true,
            raw_response: { text: "15 days" },
          },
        ],
        draftExpectations: { 1: "Should explain annual leave" },
        expandedTurns: { 1: true },
        pendingAttachments: [{ name: "policy.pdf", mime_type: "application/pdf" }],
        sessionId: "sess_1",
        userId: "user_1",
        streaming: true,
        judging: true,
        error: null,
        review: null,
        createdAt: 1700000000000,
      },
    ],
    statusFilters: ["FAIL", "PARTIAL"],
    turnFilter: "MULTI",
    sortBy: "STATUS",
    caseSearch: "leave",
    sidebarCollapsed: true,
    suiteRunCount: 5,
    caseRunCount: 3,
    iterStatusFilter: "FAIL",
    judgeSummaryExpanded: true,
  };

  writeEvalDashboardState(key, state, storage);
  const restored = readEvalDashboardState(key, storage);

  assert.equal(restored.statusFilters.join(","), "FAIL,PARTIAL");
  assert.equal(restored.turnFilter, "MULTI");
  assert.equal(restored.sortBy, "STATUS");
  assert.equal(restored.caseSearch, "leave");
  assert.equal(restored.sidebarCollapsed, true);
  assert.equal(restored.suiteRunCount, 5);
  assert.equal(restored.caseRunCount, 3);
  assert.equal(restored.iterStatusFilter, "FAIL");
  assert.equal(restored.judgeSummaryExpanded, true);
  assert.equal(restored.draftCases.length, 1);
  assert.equal(restored.draftCases[0].draftId, "DRAFT-1");
  assert.equal(restored.draftCases[0].streaming, false);
  assert.equal(restored.draftCases[0].judging, false);
  assert.equal(restored.draftCases[0].turns[0].streaming, false);
  assert.equal(restored.draftCases[0].turns[0].raw_response?.text, "15 days");
});

test("writeEvalDashboardState removes entry when state matches defaults", () => {
  const storage = createMemoryStorage();
  const key = getEvalDashboardStorageKey("ask-hr", "dev", "default");

  writeEvalDashboardState(
    key,
    { ...DEFAULT_EVAL_DASHBOARD_STATE, caseSearch: "abc" },
    storage
  );
  assert.ok(storage.getItem(key));

  writeEvalDashboardState(key, { ...DEFAULT_EVAL_DASHBOARD_STATE }, storage);
  assert.equal(storage.getItem(key), null);
});

test("readEvalDashboardState handles corrupt JSON and invalid enum values gracefully", () => {
  const storage = createMemoryStorage({
    bad: "{not-json",
    weird: JSON.stringify({
      statusFilters: ["FAIL", "BOGUS", "FAIL"],
      turnFilter: "UNKNOWN",
      sortBy: "XYZ",
      suiteRunCount: 99999,
      caseRunCount: -5,
      iterStatusFilter: "NOPE",
      sidebarCollapsed: "yes",
    }),
  });

  assert.deepEqual(
    readEvalDashboardState("bad", storage),
    DEFAULT_EVAL_DASHBOARD_STATE
  );

  const weird = readEvalDashboardState("weird", storage);
  assert.deepEqual(weird.statusFilters, ["FAIL"]);
  assert.equal(weird.turnFilter, "ALL");
  assert.equal(weird.sortBy, "ORDER");
  assert.equal(weird.suiteRunCount, 1000);
  assert.equal(weird.caseRunCount, 1);
  assert.equal(weird.iterStatusFilter, "ALL");
  assert.equal(weird.sidebarCollapsed, false);
});

test("sanitizeDraftCasesForStorage drops malformed drafts and clears active streaming flags", () => {
  const clean = sanitizeDraftCasesForStorage([
    null,
    { draftId: "  " },
    {
      draftId: "DRAFT-2",
      turns: [{ turn: 1, question: "hi", streaming: true }],
      streaming: true,
      judging: true,
    },
  ]);
  assert.equal(clean.length, 1);
  assert.equal(clean[0].draftId, "DRAFT-2");
  assert.equal(clean[0].streaming, false);
  assert.equal(clean[0].judging, false);
  assert.equal(clean[0].turns[0].streaming, false);
});

test("readStoredWidgetOpen and writeStoredWidgetOpen persist and clear per project", () => {
  const storage = createMemoryStorage();
  assert.equal(getWidgetOpenStorageKey(" "), "");
  assert.equal(readStoredWidgetOpen("ask-hr", storage), false);

  writeStoredWidgetOpen("ask-hr", true, storage);
  assert.equal(readStoredWidgetOpen("ask-hr", storage), true);
  assert.equal(readStoredWidgetOpen("ask-legal", storage), false);

  writeStoredWidgetOpen("ask-hr", false, storage);
  assert.equal(readStoredWidgetOpen("ask-hr", storage), false);
  assert.equal(storage.getItem(getWidgetOpenStorageKey("ask-hr")), null);
});
