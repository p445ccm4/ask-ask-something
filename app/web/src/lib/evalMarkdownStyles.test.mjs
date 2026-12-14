import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const globalsCssPath = resolve(__dirname, "../app/globals.css");
const componentsDir = resolve(__dirname, "../components");

test("prose-bea is layered under @layer components so text-xs overrides it on EvalMarkdown", () => {
  const css = readFileSync(globalsCssPath, "utf8");

  assert.match(
    css,
    /@layer components\s*\{\s*\.prose-bea\s*\{[\s\S]*?font-size:\s*0\.9375rem;/,
    ".prose-bea must be inside @layer components so @layer utilities (text-xs) wins"
  );

  // .eval-markdown-compact > div must follow .prose-bea's @layer components block (unlayered)
  // so font-size: inherit overrides MarkdownContent's inner text-sm utility
  const proseIdx = css.indexOf(".prose-bea");
  const compactChildIdx = css.indexOf(".eval-markdown-compact > div");
  assert.ok(proseIdx !== -1 && compactChildIdx > proseIdx);

  const compactChildBlock = css.slice(compactChildIdx, css.indexOf("}", compactChildIdx) + 1);
  assert.match(compactChildBlock, /font-size:\s*inherit;/);
  assert.match(compactChildBlock, /color:\s*inherit;/);

  // 3-line clamp matches 3 lines of 12px * 1.5 = 54px (3.375rem)
  assert.match(css, /\.eval-markdown-clamped-3\s*\{[^}]*max-height:\s*3\.375rem;/);
});

test("Expectation Bubble EvalMarkdown instances request text-xs to match User Input Bubble", () => {
  const expectationCard = readFileSync(
    resolve(componentsDir, "ExpectationCommentCard.tsx"),
    "utf8"
  );
  const comparePanel = readFileSync(
    resolve(componentsDir, "CompareRunsPanel.tsx"),
    "utf8"
  );

  assert.match(
    expectationCard,
    /<EvalMarkdown[\s\S]*?content=\{trimmed\}[\s\S]*?className="text-xs font-normal text-bea-text-secondary"/
  );
  assert.match(
    comparePanel,
    /<EvalMarkdown[\s\S]*?content=\{expectation\}[\s\S]*?className="min-w-0 text-xs font-normal text-bea-text-secondary"/
  );
});
