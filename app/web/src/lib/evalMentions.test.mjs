import assert from "node:assert/strict";
import test from "node:test";
import {
  buildKnownEvalMentions,
  enrichEvalMessageWithContext,
  extractEvalMentions,
  searchEvalMentions,
  searchEvalMentionsLocally,
  stripEvalContextBlock,
} from "./evalMentions.ts";

function makeSampleOverview(overrides = {}) {
  return {
    env: "dev",
    suites: [
      {
        id: "suite_alpha",
        name: "Alpha Regression",
        slug: "alpha-regression",
        env: "dev",
        description: "Core flows",
        total_cases: 12,
        evaluated_cases: 12,
        pass_count: 10,
        partial_count: 1,
        fail_count: 1,
        pending_count: 0,
        score_pct: 87.5,
      },
      {
        id: "suite_beta",
        name: "Beta Deck Suite",
        slug: "beta-deck",
        env: "dev",
        description: "Deck generation checks",
        total_cases: 5,
        evaluated_cases: 5,
        pass_count: 2,
        partial_count: 0,
        fail_count: 3,
        pending_count: 0,
        score_pct: 40,
      },
    ],
    active_suite: {
      id: "suite_alpha",
      name: "Alpha Regression",
      slug: "alpha-regression",
      env: "dev",
      description: "Core flows",
    },
    cases: [
      {
        id: "TC-002",
        first_question: "Generate a quarterly finance summary",
        status: "PASS",
        score: 1,
        turn_count: 1,
        tags: ["finance"],
      },
      {
        id: "TC-001",
        first_question: "Include citations on revenue chart",
        status: "FAIL",
        score: 0,
        turn_count: 2,
        tags: ["citations", "charts"],
      },
      {
        id: "TC-003",
        first_question: "Summarize risks with partial bullet formatting",
        status: "PARTIAL",
        score: 0.5,
        turn_count: 1,
        tags: ["risk"],
      },
    ],
    cases_has_more: false,
    ...overrides,
  };
}

test("buildKnownEvalMentions builds suite and case mention items with extraCases", () => {
  const overview = makeSampleOverview();
  const known = buildKnownEvalMentions(overview, [
    {
      id: "TC-099",
      first_question: "Paginated failure case",
      status: "FAIL",
      score: 0,
      turn_count: 1,
      tags: ["edge"],
    },
  ]);

  assert.equal(known.get("suite:suite_alpha")?.tone, "emerald");
  assert.equal(known.get("suite:suite_alpha")?.badge, "88%");
  assert.equal(known.get("suite:suite_beta")?.tone, "red");
  assert.equal(known.get("case:TC-001")?.tone, "red");
  assert.equal(known.get("case:TC-001")?.badge, "FAIL 0%");
  assert.equal(known.get("case:TC-003")?.tone, "orange");
  assert.equal(known.get("case:TC-099")?.label, "TC-099");
});

test("searchEvalMentionsLocally prioritizes suites and FAIL cases on empty query and supports prefix scoping", () => {
  const known = buildKnownEvalMentions(makeSampleOverview());

  const initial = searchEvalMentionsLocally(known, "", {
    activeSuiteId: "suite_alpha",
  });
  assert.equal(initial[0]?.value, "suite:suite_alpha");
  assert.equal(initial[1]?.value, "suite:suite_beta");
  // Failing case should rank before PARTIAL and PASS cases
  const caseValues = initial
    .filter((i) => i.category === "case")
    .map((i) => i.value);
  assert.deepEqual(caseValues, ["case:TC-001", "case:TC-003", "case:TC-002"]);

  const onlyCases = searchEvalMentionsLocally(known, "case:", {
    activeSuiteId: "suite_alpha",
  });
  assert.equal(
    onlyCases.every((i) => i.category === "case"),
    true
  );
  assert.equal(onlyCases[0]?.value, "case:TC-001");

  const onlySuites = searchEvalMentionsLocally(known, "suite:beta");
  assert.deepEqual(
    onlySuites.map((i) => i.value),
    ["suite:suite_beta"]
  );

  const byTag = searchEvalMentionsLocally(known, "citations");
  assert.deepEqual(
    byTag.map((i) => i.value),
    ["case:TC-001"]
  );
});

test("searchEvalMentions falls back to server case search when cases_has_more is true", async () => {
  const overview = makeSampleOverview({ cases_has_more: true });
  const known = buildKnownEvalMentions(overview);

  const originalFetch = globalThis.fetch;
  const capturedUrls = [];
  globalThis.fetch = async (url, init) => {
    capturedUrls.push({ url: String(url), signal: init?.signal });
    return {
      ok: true,
      async json() {
        return {
          cases: [
            {
              id: "TC-001",
              first_question: "Already local",
              status: "FAIL",
              score: 0,
              turn_count: 2,
            },
            {
              id: "TC-150",
              first_question: "Server-found revenue slide",
              status: "FAIL",
              score: 0,
              turn_count: 1,
            },
          ],
        };
      },
    };
  };

  try {
    const controller = new AbortController();
    const results = await searchEvalMentions({
      projectId: "proj-1",
      env: "uat",
      activeSuiteId: "suite_alpha",
      selectedJobId: "job-77",
      overview,
      knownMentions: known,
      query: "case:revenue",
      signal: controller.signal,
    });

    assert.equal(capturedUrls.length, 1);
    assert.match(
      capturedUrls[0].url,
      /\/api\/projects\/proj-1\/eval\/suites\/suite_alpha\/cases\?/
    );
    assert.match(capturedUrls[0].url, /env=uat/);
    assert.match(capturedUrls[0].url, /job_id=job-77/);
    assert.match(capturedUrls[0].url, /search=revenue/);
    assert.equal(capturedUrls[0].signal, controller.signal);
    assert.deepEqual(
      results.map((r) => r.value),
      ["case:TC-001", "case:TC-150"]
    );

    // suite: scoped query does not trigger case endpoint fallback
    const suiteResults = await searchEvalMentions({
      projectId: "proj-1",
      env: "uat",
      activeSuiteId: "suite_alpha",
      overview,
      knownMentions: known,
      query: "suite:beta",
    });
    assert.equal(capturedUrls.length, 1);
    assert.deepEqual(
      suiteResults.map((r) => r.value),
      ["suite:suite_beta"]
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("extractEvalMentions deduplicates case and suite mentions and trims punctuation", () => {
  const parsed = extractEvalMentions(
    "Why did @case:TC-001, (@case:TC-002!) fail in @suite:suite_alpha? Also check @case:TC-001."
  );
  assert.deepEqual(parsed, {
    caseIds: ["TC-001", "TC-002"],
    suiteIds: ["suite_alpha"],
  });
});

test("enrichEvalMessageWithContext appends structured eval context and stripEvalContextBlock restores original text", () => {
  const overview = makeSampleOverview();

  // Plain message without Eval mentions stays untouched
  assert.equal(
    enrichEvalMessageWithContext("Explain @src/app.py please", {
      env: "dev",
      activeSuiteId: "suite_alpha",
      activeSuiteName: "Alpha Regression",
      selectedJobId: "job-42",
      overview,
    }),
    "Explain @src/app.py please"
  );

  // Single case mention includes suite_id, suite_name, case_id, job_id, and get_eval_case_detail guidance
  const caseMsg = "Why did @case:TC-001 fail on citations?";
  const enrichedCase = enrichEvalMessageWithContext(caseMsg, {
    env: "dev",
    activeSuiteId: "suite_alpha",
    activeSuiteName: "Alpha Regression",
    selectedJobId: "job-42",
    overview,
  });
  assert.match(
    enrichedCase,
    /\[Eval Context: env="dev", suite_id="suite_alpha", suite_name="Alpha Regression", case_id="TC-001", job_id="job-42" \| Call get_eval_case_detail\(case_id="TC-001", env="dev", suite_id="suite_alpha", job_id="job-42"\)/
  );
  assert.equal(stripEvalContextBlock(enrichedCase), caseMsg);
  // Idempotent when already enriched
  assert.equal(
    enrichEvalMessageWithContext(enrichedCase, {
      env: "dev",
      activeSuiteId: "suite_alpha",
      overview,
    }),
    enrichedCase
  );

  // Explicit mention of a non-active suite omits active suite's job_id and name
  const otherSuiteMsg = "Summarize failures in @suite:suite_beta";
  const enrichedOtherSuite = enrichEvalMessageWithContext(otherSuiteMsg, {
    env: "uat",
    activeSuiteId: "suite_alpha",
    activeSuiteName: "Alpha Regression",
    selectedJobId: "job-42",
    overview,
  });
  assert.equal(enrichedOtherSuite.includes("job_id="), false);
  assert.equal(enrichedOtherSuite.includes("Alpha Regression"), false);
  assert.match(
    enrichedOtherSuite,
    /\[Eval Context: env="uat", suite_id="suite_beta" \| Call get_eval_summary\(env="uat", suite_id="suite_beta"\)/
  );
  assert.equal(stripEvalContextBlock(enrichedOtherSuite), otherSuiteMsg);

  // Normal brackets in user messages are not stripped
  const userWithBrackets = "Compare [draft 1] and [draft 2]";
  assert.equal(stripEvalContextBlock(userWithBrackets), userWithBrackets);
});
