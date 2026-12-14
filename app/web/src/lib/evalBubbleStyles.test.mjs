import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  RECESSED_BUBBLE_BASE_CLASS,
  RECESSED_BUBBLE_CLASS,
  RECESSED_BUBBLE_EMPTY_TEXT_CLASS,
  RECESSED_BUBBLE_HEADER_CLASS,
  RECESSED_BUBBLE_HEADER_LABEL_CLASS,
  RECESSED_BUBBLE_INLINE_EDIT_TRIGGER_CLASS,
  RECESSED_BUBBLE_TOGGLE_BTN_CLASS,
} from "./evalBubbleStyles.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const componentsDir = resolve(__dirname, "../components");

test("recessed bubble styles stay flat, muted, and compliant with company-web-ui-standard", () => {
  for (const cls of [
    RECESSED_BUBBLE_BASE_CLASS,
    RECESSED_BUBBLE_CLASS,
    RECESSED_BUBBLE_HEADER_CLASS,
    RECESSED_BUBBLE_HEADER_LABEL_CLASS,
    RECESSED_BUBBLE_TOGGLE_BTN_CLASS,
    RECESSED_BUBBLE_INLINE_EDIT_TRIGGER_CLASS,
    RECESSED_BUBBLE_EMPTY_TEXT_CLASS,
  ]) {
    assert.ok(!cls.includes("rounded-full"), `disallowed rounded-full in: ${cls}`);
    assert.ok(!cls.includes("ag-white-on-solar"), `disallowed solar gradient in: ${cls}`);
    assert.ok(!cls.includes("shadow-"), `recessed bubble must not have elevation shadow: ${cls}`);
  }

  assert.match(RECESSED_BUBBLE_CLASS, /\brounded-xl\b/);
  assert.match(RECESSED_BUBBLE_CLASS, /\bbg-bea-surface-subtle\b/);
  assert.match(RECESSED_BUBBLE_CLASS, /\bborder-bea-border\b/);
  assert.match(RECESSED_BUBBLE_CLASS, /\btext-xs\b/);
  assert.match(RECESSED_BUBBLE_CLASS, /\btext-bea-text-secondary\b/);
  assert.match(RECESSED_BUBBLE_HEADER_CLASS, /\bborder-b\b/);
  assert.match(RECESSED_BUBBLE_HEADER_LABEL_CLASS, /\binline-flex\b/);
  assert.match(RECESSED_BUBBLE_HEADER_LABEL_CLASS, /\bleading-none\b/);
});

test("User Input Bubble and Expectation Bubble share the same Tier 2 recessed style across views", () => {
  const transcriptSrc = readFileSync(resolve(componentsDir, "EvalTranscriptCanvas.tsx"), "utf8");
  const expectationSrc = readFileSync(resolve(componentsDir, "ExpectationCommentCard.tsx"), "utf8");
  const compareSrc = readFileSync(resolve(componentsDir, "CompareRunsPanel.tsx"), "utf8");
  const dashboardSrc = readFileSync(resolve(componentsDir, "EvalDashboard.tsx"), "utf8");

  assert.match(transcriptSrc, /RECESSED_BUBBLE_CLASS/);
  assert.match(transcriptSrc, /RECESSED_BUBBLE_HEADER_CLASS/);
  assert.match(expectationSrc, /RECESSED_BUBBLE_BASE_CLASS/);
  assert.match(expectationSrc, /RECESSED_BUBBLE_HEADER_CLASS/);
  assert.match(compareSrc, /RECESSED_BUBBLE_CLASS/);
  assert.match(compareSrc, /RECESSED_BUBBLE_HEADER_CLASS/);
  assert.match(dashboardSrc, /RECESSED_BUBBLE_INLINE_EDIT_TRIGGER_CLASS/);

  // CompareRunsPanel must not render the User Input Bubble with loud ag-white-on-solar
  assert.ok(!compareSrc.includes("ag-white-on-solar"));
  assert.ok(!compareSrc.includes("rounded-2xl"));
});

test("AI Review connects across the divider to Agent Result and Expectation attaches directly below AI Review", () => {
  const transcriptSrc = readFileSync(resolve(componentsDir, "EvalTranscriptCanvas.tsx"), "utf8");
  const expectationSrc = readFileSync(resolve(componentsDir, "ExpectationCommentCard.tsx"), "utf8");

  // Both sides of the dotted divider have collinear 12px horizontal dotted connectors
  assert.match(transcriptSrc, /top-\[22px\] -right-3/);
  assert.match(transcriptSrc, /top-\[22px\] -left-3/);

  // Expanded conversation column hugs the sides (px-3) and does not reserve an external right gutter on assistant cards
  assert.match(transcriptSrc, /hideLeftMargin\s*\?\s*"pr-3 pl-11"\s*:\s*"px-3"/);
  assert.ok(!transcriptSrc.includes("assistantGutter"));

  // Expectation bubble sticks directly beneath AI Review without a vertical gap
  assert.match(expectationSrc, /rounded-t-xl rounded-b-none/);
  assert.match(expectationSrc, /showReviewSection \? "rounded-t-none border-t-0" : ""/);
  assert.ok(!expectationSrc.includes('className="pb-2"'));
});

