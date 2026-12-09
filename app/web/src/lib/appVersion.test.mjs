import assert from "node:assert/strict";
import test from "node:test";
import {
  hostVersionToWorkbenchInfo,
  resolveAskHeaderVersionBadge,
} from "./appVersion.ts";

test("hostVersionToWorkbenchInfo returns null when empty or missing fields", () => {
  assert.equal(hostVersionToWorkbenchInfo(null), null);
  assert.equal(hostVersionToWorkbenchInfo({ name: "AskAsk* Workbench" }), null);
});

test("resolveAskHeaderVersionBadge formats matching UI and backend commits cleanly", () => {
  const badge = resolveAskHeaderVersionBadge(
    { version: "1.15.2", commit: "abc1234", dirty: false },
    {
      name: "AskAsk* Workbench",
      version: "1.15.2",
      commit: "abc1234",
      dirty: false,
    }
  );
  assert.ok(badge);
  assert.equal(badge.label, "v1.15.2 · abc1234");
  assert.equal(badge.mismatch, false);
  assert.equal(badge.dirty, false);
  assert.match(badge.tooltip, /UI: v1\.15\.2 \(abc1234\)/);
  assert.match(badge.tooltip, /Backend: v1\.15\.2 \(abc1234\)/);
});

test("resolveAskHeaderVersionBadge flags UI/backend commit mismatch", () => {
  const badge = resolveAskHeaderVersionBadge(
    { version: "1.15.2", commit: "111aaaa", dirty: false },
    {
      name: "AskAsk* Workbench",
      version: "1.15.1",
      commit: "222bbbb",
      dirty: false,
    }
  );
  assert.ok(badge);
  assert.equal(badge.label, "UI 111aaaa / API 222bbbb");
  assert.equal(badge.mismatch, true);
  assert.match(badge.tooltip, /commits differ/i);
});

test("resolveAskHeaderVersionBadge falls back to UI build version before backend health resolves", () => {
  const badge = resolveAskHeaderVersionBadge(
    { version: "1.15.2", commit: "abc1234", dirty: false },
    null
  );
  assert.ok(badge);
  assert.equal(badge.label, "v1.15.2 · abc1234");
  assert.equal(badge.mismatch, false);
});
