import assert from "node:assert/strict";
import test from "node:test";
import {
  prepareCaseReviewMarkdown,
  prepareEvalMarkdown,
  prepareEvalReviewMarkdown,
} from "./evalMarkdown.ts";

test("prepareEvalMarkdown isolates bare URLs inside CJK punctuation and trailing prose", () => {
  const input =
    "如欲進一步了解有關條例詳情，可瀏覽勞工處網頁（http://www.labour.gov.hk/tc/public/ConciseGuide.htm），如有任何疑問亦可向人力資源部（HRD）查詢。";
  const output = prepareEvalMarkdown(input);
  assert.equal(
    output,
    "如欲進一步了解有關條例詳情，可瀏覽勞工處網頁（<http://www.labour.gov.hk/tc/public/ConciseGuide.htm>），如有任何疑問亦可向人力資源部（HRD）查詢。"
  );
});

test("prepareEvalMarkdown handles ASCII parentheses, balanced Wikipedia parens, and CJK paths", () => {
  assert.equal(
    prepareEvalMarkdown("(http://example.com/a.htm),如有疑問"),
    "(<http://example.com/a.htm>),如有疑問"
  );
  assert.equal(
    prepareEvalMarkdown("See (https://en.wikipedia.org/wiki/Foo_(bar))."),
    "See (<https://en.wikipedia.org/wiki/Foo_(bar)>)."
  );
  assert.equal(
    prepareEvalMarkdown("條例：https://zh.wikipedia.org/wiki/僱傭條例。"),
    "條例：<https://zh.wikipedia.org/wiki/僱傭條例>。"
  );
  assert.equal(
    prepareEvalMarkdown("詳見http://example.com/a.htm,如有疑問請聯絡"),
    "詳見<http://example.com/a.htm>,如有疑問請聯絡"
  );
});

test("prepareEvalMarkdown spares existing links, autolinks, code spans, fences, and currency $ pairs", () => {
  const input = [
    "Explicit [Labour](http://www.labour.gov.hk/tc/public/ConciseGuide.htm) and <https://example.com>.",
    "Inline `http://example.com/code` stays raw.",
    "Pay $100 at http://example.com/pay and $200.",
    "```md",
    "http://example.com/in-fence（測試）",
    "$$a=b$$",
    "```",
  ].join("\n");

  const output = prepareEvalMarkdown(input);
  assert.match(
    output,
    /Explicit \[Labour\]\(http:\/\/www\.labour\.gov\.hk\/tc\/public\/ConciseGuide\.htm\) and <https:\/\/example\.com>\./
  );
  assert.match(output, /Inline `http:\/\/example\.com\/code` stays raw\./);
  assert.match(output, /Pay \$100 at <http:\/\/example\.com\/pay> and \$200\./);
  assert.match(output, /```md\nhttp:\/\/example\.com\/in-fence（測試）\n\$\$a=b\$\$\n```/);
});

test("prepareEvalMarkdown promotes standalone $$...$$ lines to paragraph-separated display math", () => {
  const input = [
    "**每日平均工資計算方法：**",
    String.raw`$$\text{每日平均工資} = \frac{\text{指明日期前12個月內所賺取的工資}^* - \text{不予計算在內的期間所獲的工資}}{\text{指明日期前12個月的總日數} - \text{不予計算在內的期間日數}}$$`,
    "*根據《僱傭條例》...",
  ].join("\n");

  const output = prepareEvalMarkdown(input);
  assert.equal(
    output,
    [
      "**每日平均工資計算方法：**",
      "",
      "$$",
      String.raw`\text{每日平均工資} = \frac{\text{指明日期前12個月內所賺取的工資}^* - \text{不予計算在內的期間所獲的工資}}{\text{指明日期前12個月的總日數} - \text{不予計算在內的期間日數}}`,
      "$$",
      "",
      "*根據《僱傭條例》...",
    ].join("\n")
  );
});

test("prepareEvalReviewMarkdown escapes currency $, identifier globs/underscores, and splits inline numbered lists", () => {
  const expectation =
    "確保 Slide 1 使用封面版型（cov_*）、最終頁使用結尾頁版型（ty_*）、選用 dc_*/cg_09，並檢查 `$HK28.5B` 與 'HK$28.5B' 及 'HK$28'，保留 **重要** 與 *強調*。";
  const escapedExp = prepareEvalReviewMarkdown(expectation);
  assert.match(escapedExp, /（cov_\\\*）、最終頁使用結尾頁版型（ty_\\\*）、選用 dc_\\\*\/cg_09/);
  assert.match(escapedExp, /`\$HK28\.5B` 與 'HK\\\$28\.5B' 及 'HK\\\$28'/);
  assert.match(escapedExp, /\*\*重要\*\* 與 \*強調\*/);

  const inlineReview =
    "1. 違反結尾頁版型（ty_）。2. 嚴重出現占位符「Point 03」。3. 「HK285億（$HK28.5B）」被拆成「HK285億（$HK28」。";
  assert.equal(
    prepareEvalReviewMarkdown(inlineReview),
    [
      "1. 違反結尾頁版型（ty\\_）。",
      "2. 嚴重出現占位符「Point 03」。",
      "3. 「HK285億（\\$HK28.5B）」被拆成「HK285億（\\$HK28」。",
    ].join("\n")
  );
});

test("prepareCaseReviewMarkdown formats aggregated multi-turn AI Review notes as bullet points", () => {
  const input =
    "Passed 1/3 turns. Turn 2: Missing `search_hr` call（詳見http://example.com/hr）。 | Turn 3: Cited wrong fee.";
  assert.equal(
    prepareCaseReviewMarkdown(input),
    [
      "Passed 1/3 turns.",
      "",
      "- **Turn 2:** Missing `search_hr` call（詳見<http://example.com/hr>）。",
      "- **Turn 3:** Cited wrong fee.",
    ].join("\n")
  );

  const nestedListInput =
    "Passed 0/3 turns. Turn 2: 1. 第一項（ty_）。2. 「HK$28.5B」與「HK$28」。 | Turn 3: Failed export.";
  assert.equal(
    prepareCaseReviewMarkdown(nestedListInput),
    [
      "Passed 0/3 turns.",
      "",
      "- **Turn 2:**",
      "",
      "  1. 第一項（ty\\_）。",
      "  2. 「HK\\$28.5B」與「HK\\$28」。",
      "- **Turn 3:** Failed export.",
    ].join("\n")
  );

  assert.equal(
    prepareCaseReviewMarkdown("All 2/2 turns passed."),
    "All 2/2 turns passed."
  );

  assert.equal(
    prepareCaseReviewMarkdown("Expected A | B without turn prefix"),
    "Expected A | B without turn prefix"
  );

  const bulletAggInput =
    "Passed 1/2 turns. Turn 2: - Chart title: missing Q3 label\n- Footer: missing date";
  assert.equal(
    prepareCaseReviewMarkdown(bulletAggInput),
    [
      "Passed 1/2 turns.",
      "",
      "- **Turn 2:**",
      "",
      "  - Chart title: missing Q3 label",
      "  - Footer: missing date",
    ].join("\n")
  );

  const singleBulletAgg = "Passed 1/2 turns. Turn 2: - Missing citation";
  assert.equal(
    prepareCaseReviewMarkdown(singleBulletAgg),
    ["Passed 1/2 turns.", "", "- **Turn 2:** Missing citation"].join("\n")
  );
});
