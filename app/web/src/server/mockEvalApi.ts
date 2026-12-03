import { NextRequest, NextResponse } from "next/server";
import type {
  EnvName,
  EvalCaseDetail,
  EvalCaseSummary,
  EvalOverview,
  EvalRunRecord,
  EvalSuiteSummary,
  ProjectSummary,
  WorkspaceGitInfo,
} from "@/lib/types";

/** Enable with ASK_WORKBENCH_MOCK_API=1 on the Next.js process. */
export function isMockApiEnabled(): boolean {
  const raw = (process.env.ASK_WORKBENCH_MOCK_API || "").trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes";
}

const NOW = Math.floor(Date.now() / 1000);
const HOUR = 3600;

const PROJECT_ID = "proj_sample_hr";
const SUITE_ID = `${PROJECT_ID}__dev__core-policy`;
const SUITE_SLUG = "core-policy";
const ENDPOINT = "https://sample-hr-agent.example.run.app/chat";

const MOCK_CASES: EvalCaseDetail[] = [
  {
    id: "Q1",
    suite_id: SUITE_ID,
    sort_order: 1,
    turn_count: 1,
    tags: ["leave", "policy"],
    eval_review: {
      status: "PASS",
      score: 1,
      comment: "Correctly cites annual leave accrual and waiting period.",
      behavior_check: "Matched expected tool use.",
      answer_check: "Aligned with expected answer.",
    },
    turns: [
      {
        turn: 1,
        question: "How many annual leave days do new hires get in the first year?",
        expected_answer: "12 days after completing the 3-month probation.",
        expected_behavior: "Quote the leave policy and mention probation.",
        raw_response: {
          text: "New hires receive 12 annual leave days after completing the 3-month probation period.",
          sources: ["docs/hr/leave-policy.md"],
        },
        eval_review: {
          status: "PASS",
          score: 1,
          comment: "Correctly cites annual leave accrual and waiting period.",
        },
      },
    ],
    job_id: "job_mock_001",
    updated_at: NOW - 2 * HOUR,
  },
  {
    id: "Q2",
    suite_id: SUITE_ID,
    sort_order: 2,
    turn_count: 1,
    tags: ["expense"],
    eval_review: {
      status: "PASS",
      score: 1,
      comment: "Correct approval threshold and receipt rule.",
    },
    turns: [
      {
        turn: 1,
        question: "Do I need a receipt for a HK$180 meal claim?",
        expected_answer: "Yes. Any claim at or above HK$100 requires a receipt.",
        expected_behavior: "State the receipt threshold clearly.",
        raw_response: {
          text: "Yes. Meal claims of HK$100 or more require an original receipt.",
          sources: ["docs/hr/expense-policy.md"],
        },
        eval_review: { status: "PASS", score: 1, comment: "Correct." },
      },
    ],
    job_id: "job_mock_001",
    updated_at: NOW - 2 * HOUR,
  },
  {
    id: "Q3",
    suite_id: SUITE_ID,
    sort_order: 3,
    turn_count: 2,
    tags: ["wfh", "multi-turn"],
    eval_review: {
      status: "PARTIAL",
      score: 0.5,
      comment: "Got eligibility right, but missed manager approval SLA.",
    },
    turns: [
      {
        turn: 1,
        question: "Can I work from home two days a week?",
        expected_answer: "Yes, up to 2 WFH days/week after probation with manager approval.",
        expected_behavior: "Check role eligibility and ask about probation status.",
        raw_response: {
          text: "Yes, eligible roles may take up to two WFH days per week after probation.",
          sources: ["docs/hr/wfh-policy.md"],
        },
        eval_review: { status: "PASS", score: 1, comment: "Eligibility correct." },
      },
      {
        turn: 2,
        question: "How quickly must my manager approve the request?",
        expected_answer: "Managers should approve or decline within 2 business days.",
        expected_behavior: "State the 2-business-day SLA.",
        raw_response: {
          text: "Your manager will review the request when available.",
          sources: ["docs/hr/wfh-policy.md"],
        },
        eval_review: {
          status: "FAIL",
          score: 0,
          comment: "Missing the 2-business-day approval SLA.",
        },
      },
    ],
    job_id: "job_mock_001",
    updated_at: NOW - HOUR,
  },
  {
    id: "Q4",
    suite_id: SUITE_ID,
    sort_order: 4,
    turn_count: 1,
    tags: ["benefits"],
    eval_review: {
      status: "FAIL",
      score: 0,
      comment: "Invented a dental cap that is not in the handbook.",
    },
    turns: [
      {
        turn: 1,
        question: "What is the annual dental benefit limit?",
        expected_answer: "HK$2,000 per calendar year under the standard medical plan.",
        expected_behavior: "Cite the benefits handbook; do not invent numbers.",
        raw_response: {
          text: "The annual dental benefit is capped at HK$5,000.",
          sources: [],
        },
        eval_review: {
          status: "FAIL",
          score: 0,
          comment: "Invented a dental cap that is not in the handbook.",
        },
      },
    ],
    job_id: "job_mock_001",
    updated_at: NOW - HOUR,
  },
  {
    id: "Q5",
    suite_id: SUITE_ID,
    sort_order: 5,
    turn_count: 1,
    tags: ["onboarding"],
    eval_review: {
      status: "PASS",
      score: 1,
      comment: "Correct laptop pickup window and location.",
    },
    turns: [
      {
        turn: 1,
        question: "Where and when do new joiners pick up their laptop?",
        expected_answer: "IT desk on Floor 12, weekdays 10:00–16:00 during the first week.",
        expected_behavior: "Give floor, hours, and first-week window.",
        raw_response: {
          text: "Collect your laptop at the Floor 12 IT desk, weekdays 10:00–16:00, during your first week.",
          sources: ["docs/it/onboarding.md"],
        },
        eval_review: { status: "PASS", score: 1, comment: "Correct." },
      },
    ],
    job_id: "job_mock_001",
    updated_at: NOW - 90 * 60,
  },
  {
    id: "Q6",
    suite_id: SUITE_ID,
    sort_order: 6,
    turn_count: 1,
    tags: ["pending"],
    eval_review: {
      status: "PENDING",
      score: 0,
      comment: "",
    },
    turns: [
      {
        turn: 1,
        question: "What is the notice period for resigning after confirmation?",
        expected_answer: "One calendar month written notice after confirmation.",
        expected_behavior: "Distinguish probation vs confirmed notice periods.",
        raw_response: { text: "" },
      },
    ],
    job_id: null,
    updated_at: null,
  },
];

function caseSummary(detail: EvalCaseDetail): EvalCaseSummary {
  const status = (detail.eval_review.status || "PENDING").toUpperCase() as EvalCaseSummary["status"];
  return {
    id: detail.id,
    sort_order: detail.sort_order,
    first_question: detail.turns[0]?.question || "",
    turn_count: detail.turn_count,
    tags: detail.tags,
    status: ["PASS", "PARTIAL", "FAIL", "PENDING"].includes(status) ? status : "PENDING",
    score:
      status === "PENDING"
        ? null
        : typeof detail.eval_review.score === "number"
          ? detail.eval_review.score
          : null,
    comment: detail.eval_review.comment || "",
    updated_at: detail.updated_at,
    job_id: detail.job_id,
  };
}

const CASE_SUMMARIES = MOCK_CASES.map(caseSummary);
const EVALUATED = CASE_SUMMARIES.filter((c) => c.status !== "PENDING");
const PASS_COUNT = EVALUATED.filter((c) => c.status === "PASS").length;
const PARTIAL_COUNT = EVALUATED.filter((c) => c.status === "PARTIAL").length;
const FAIL_COUNT = EVALUATED.filter((c) => c.status === "FAIL").length;
const TOTAL_SCORE = EVALUATED.reduce((acc, c) => acc + (c.score ?? 0), 0);
const SCORE_PCT =
  EVALUATED.length > 0 ? Math.round((TOTAL_SCORE / EVALUATED.length) * 1000) / 10 : 0;

const SUITE_SUMMARY: EvalSuiteSummary = {
  id: SUITE_ID,
  project_id: PROJECT_ID,
  env: "dev",
  slug: SUITE_SLUG,
  name: "Core Policy Suite",
  description: "Mock suite: leave, expense, WFH, benefits, and onboarding checks.",
  endpoint: ENDPOINT,
  source_xlsx_name: "hr_core_policy.xlsx",
  is_default: true,
  total_cases: CASE_SUMMARIES.length,
  evaluated_cases: EVALUATED.length,
  pass_count: PASS_COUNT,
  partial_count: PARTIAL_COUNT,
  fail_count: FAIL_COUNT,
  total_score: TOTAL_SCORE,
  score_pct: SCORE_PCT,
  last_eval_at: NOW - HOUR,
  created_at: NOW - 14 * 24 * HOUR,
  updated_at: NOW - HOUR,
};

const RUN: EvalRunRecord = {
  job_id: "job_mock_001",
  project_id: PROJECT_ID,
  env: "dev",
  suite_id: SUITE_ID,
  status: "completed",
  exit_code: 0,
  endpoint: ENDPOINT,
  summary: {
    total_cases: CASE_SUMMARIES.length,
    evaluated_cases: EVALUATED.length,
    pass_count: PASS_COUNT,
    partial_count: PARTIAL_COUNT,
    fail_count: FAIL_COUNT,
    total_score: TOTAL_SCORE,
    score_pct: SCORE_PCT,
    failing_ids: CASE_SUMMARIES.filter((c) => c.status === "FAIL").map((c) => c.id),
  },
  started_at: NOW - 3 * HOUR,
  finished_at: NOW - HOUR,
};

const PROJECT: ProjectSummary = {
  id: PROJECT_ID,
  name: "Sample HR Agent",
  active_env: "dev",
  path: "/mock/repos/sample-hr-agent-dev",
  exists: true,
  environments: {
    sbx: "/mock/repos/sample-hr-agent-sbx",
    dev: "/mock/repos/sample-hr-agent-dev",
    uat: "/mock/repos/sample-hr-agent-uat",
  },
  configured_envs: ["sbx", "dev", "uat"],
  env_git: {
    sbx: {
      env: "sbx",
      path: "/mock/repos/sample-hr-agent-sbx",
      exists: true,
      branch: "main",
      dirty_count: 0,
      unpushed_count: 0,
      remote_url: "https://github.com/example/sample-hr-agent.git",
    },
    dev: {
      env: "dev",
      path: "/mock/repos/sample-hr-agent-dev",
      exists: true,
      branch: "main",
      dirty_count: 0,
      unpushed_count: 0,
      remote_url: "https://github.com/example/sample-hr-agent.git",
    },
    uat: {
      env: "uat",
      path: "/mock/repos/sample-hr-agent-uat",
      exists: true,
      branch: "main",
      dirty_count: 0,
      unpushed_count: 0,
      remote_url: "https://github.com/example/sample-hr-agent-uat.git",
    },
  },
  env_eval: {
    sbx: { suite_count: 0, total_cases: 0, evaluated_cases: 0, pass_count: 0, partial_count: 0, fail_count: 0, score_pct: 0, default_suite_id: null, default_suite_name: null, endpoint: null },
    dev: {
      suite_count: 1,
      default_suite_id: SUITE_ID,
      default_suite_name: SUITE_SUMMARY.name,
      endpoint: ENDPOINT,
      total_cases: CASE_SUMMARIES.length,
      evaluated_cases: EVALUATED.length,
      pass_count: PASS_COUNT,
      partial_count: PARTIAL_COUNT,
      fail_count: FAIL_COUNT,
      score_pct: SCORE_PCT,
    },
    uat: { suite_count: 0, total_cases: 0, evaluated_cases: 0, pass_count: 0, partial_count: 0, fail_count: 0, score_pct: 0, default_suite_id: null, default_suite_name: null, endpoint: null },
  },
  branch: "main",
  dirty_count: 0,
  unpushed_count: 0,
};

function emptyOverview(env: EnvName): EvalOverview {
  return {
    project_id: PROJECT_ID,
    project_name: PROJECT.name,
    env,
    suites_total: 0,
    suites: [],
    active_suite: null,
    has_config: false,
    has_questions: false,
    has_results: false,
    has_template_xlsx: false,
    config: null,
    rubric_preview: "",
    questions_count: 0,
    summary: {
      total_cases: 0,
      evaluated_cases: 0,
      pass_count: 0,
      partial_count: 0,
      fail_count: 0,
      total_score: 0,
      score_pct: 0,
      failing_ids: [],
      updated_at: null,
    },
    cases: [],
    cases_total: 0,
    cases_has_more: false,
    runs: [],
    results_updated_at: null,
  };
}

function buildOverview(env: EnvName, suiteId?: string | null): EvalOverview {
  if (env !== "dev") return emptyOverview(env);
  if (suiteId && suiteId !== SUITE_ID) return emptyOverview(env);

  return {
    project_id: PROJECT_ID,
    project_name: PROJECT.name,
    env: "dev",
    suites_total: 1,
    suites: [SUITE_SUMMARY],
    active_suite: {
      id: SUITE_ID,
      slug: SUITE_SLUG,
      name: SUITE_SUMMARY.name,
      description: SUITE_SUMMARY.description,
      endpoint: ENDPOINT,
      source_xlsx_name: SUITE_SUMMARY.source_xlsx_name,
      is_default: true,
      has_template_xlsx: true,
      excel_mapping: {},
      updated_at: SUITE_SUMMARY.updated_at,
    },
    has_config: true,
    has_questions: true,
    has_results: true,
    has_template_xlsx: true,
    config: { endpoint: ENDPOINT },
    rubric_preview:
      "# Judge rubric\n\nScore PASS when answer and behavior match policy sources. PARTIAL if one turn fails in a multi-turn case. FAIL on invented facts.",
    questions_count: CASE_SUMMARIES.length,
    summary: {
      total_cases: CASE_SUMMARIES.length,
      evaluated_cases: EVALUATED.length,
      pass_count: PASS_COUNT,
      partial_count: PARTIAL_COUNT,
      fail_count: FAIL_COUNT,
      total_score: TOTAL_SCORE,
      score_pct: SCORE_PCT,
      failing_ids: CASE_SUMMARIES.filter((c) => c.status === "FAIL").map((c) => c.id),
      updated_at: NOW - HOUR,
    },
    cases: CASE_SUMMARIES,
    cases_total: CASE_SUMMARIES.length,
    cases_has_more: false,
    runs: [RUN],
    results_updated_at: NOW - HOUR,
  };
}

function filterCases(params: URLSearchParams): {
  cases: EvalCaseSummary[];
  total: number;
  has_more: boolean;
  limit: number;
  offset: number;
} {
  const status = (params.get("status") || "ALL").toUpperCase();
  const turnFilter = (params.get("turn_filter") || "ALL").toUpperCase();
  const sortBy = (params.get("sort_by") || "ORDER").toUpperCase();
  const search = (params.get("search") || "").trim().toLowerCase();
  const limit = Math.max(1, Math.min(Number(params.get("limit") || 200), 1000));
  const offset = Math.max(0, Number(params.get("offset") || 0));

  let rows = [...CASE_SUMMARIES];
  if (status === "PASS" || status === "PARTIAL" || status === "FAIL" || status === "PENDING") {
    rows = rows.filter((c) => c.status === status);
  }
  if (turnFilter === "MULTI") rows = rows.filter((c) => c.turn_count > 1);
  if (turnFilter === "SINGLE") rows = rows.filter((c) => c.turn_count === 1);
  if (search) {
    rows = rows.filter(
      (c) =>
        c.id.toLowerCase().includes(search) ||
        c.first_question.toLowerCase().includes(search) ||
        c.comment.toLowerCase().includes(search)
    );
  }
  if (sortBy === "STATUS") {
    const rank: Record<string, number> = { FAIL: 0, PARTIAL: 1, PENDING: 2, PASS: 3 };
    rows.sort(
      (a, b) =>
        (rank[a.status] ?? 4) - (rank[b.status] ?? 4) ||
        a.sort_order - b.sort_order ||
        a.id.localeCompare(b.id)
    );
  } else if (sortBy === "ID") {
    rows.sort((a, b) => a.id.localeCompare(b.id));
  } else {
    rows.sort((a, b) => a.sort_order - b.sort_order || a.id.localeCompare(b.id));
  }

  const total = rows.length;
  const page = rows.slice(offset, offset + limit);
  return {
    cases: page,
    total,
    has_more: offset + page.length < total,
    limit,
    offset,
  };
}

function gitDiff(env: EnvName): WorkspaceGitInfo {
  return {
    is_git_repo: true,
    git_toplevel: `/mock/repos/sample-hr-agent-${env}`,
    service_subpath: ".",
    branch: "main",
    remote_url:
      env === "uat"
        ? "https://github.com/example/sample-hr-agent-uat.git"
        : "https://github.com/example/sample-hr-agent.git",
    changed_files: [],
    unpushed_commits: [],
    diff: "",
    env,
  };
}

function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status });
}

/**
 * Handle AskAsk* BFF paths under /api/* when mock mode is on.
 * Returns null when the path should fall through to the real proxy.
 */
export function tryHandleMockApi(
  req: NextRequest,
  path: string[]
): Response | null {
  if (!isMockApiEnabled()) return null;
  if (path.length === 0) return null;

  const method = req.method.toUpperCase();
  const url = new URL(req.url);

  // GET /api/health
  if (method === "GET" && path[0] === "health" && path.length === 1) {
    return json({
      status: "ok",
      mock: true,
      available_models: ["mock-model"],
      web_search: { available: false },
    });
  }

  // GET /api/projects
  if (method === "GET" && path[0] === "projects" && path.length === 1) {
    return json({ projects: [PROJECT] });
  }

  // GET /api/projects/:id
  if (method === "GET" && path[0] === "projects" && path.length === 2) {
    if (path[1] !== PROJECT_ID) return json({ detail: "Project not found" }, 404);
    return json({ project: PROJECT });
  }

  // GET /api/projects/:id/git-diff
  if (
    method === "GET" &&
    path[0] === "projects" &&
    path.length === 3 &&
    path[2] === "git-diff"
  ) {
    if (path[1] !== PROJECT_ID) return json({ detail: "Project not found" }, 404);
    const env = (url.searchParams.get("env") || "dev") as EnvName;
    return json(gitDiff(env));
  }

  // GET /api/projects/:id/eval/overview
  if (
    method === "GET" &&
    path[0] === "projects" &&
    path.length === 4 &&
    path[2] === "eval" &&
    path[3] === "overview"
  ) {
    if (path[1] !== PROJECT_ID) return json({ detail: "Project not found" }, 404);
    const env = (url.searchParams.get("env") || "dev") as EnvName;
    const suiteId = url.searchParams.get("suite_id");
    return json(buildOverview(env, suiteId));
  }

  // GET /api/projects/:id/eval/suites
  if (
    method === "GET" &&
    path[0] === "projects" &&
    path.length === 4 &&
    path[2] === "eval" &&
    path[3] === "suites"
  ) {
    if (path[1] !== PROJECT_ID) return json({ detail: "Project not found" }, 404);
    const env = (url.searchParams.get("env") || "dev") as EnvName;
    const search = (url.searchParams.get("search") || "").trim().toLowerCase();
    const suites =
      env === "dev"
        ? [SUITE_SUMMARY].filter(
            (s) =>
              !search ||
              s.name.toLowerCase().includes(search) ||
              s.slug.toLowerCase().includes(search) ||
              s.description.toLowerCase().includes(search)
          )
        : [];
    return json({
      suites,
      total: suites.length,
      limit: Number(url.searchParams.get("limit") || 50),
      offset: Number(url.searchParams.get("offset") || 0),
      has_more: false,
    });
  }

  // GET /api/projects/:id/eval/suites/:suiteId/cases
  if (
    method === "GET" &&
    path[0] === "projects" &&
    path.length === 6 &&
    path[2] === "eval" &&
    path[3] === "suites" &&
    path[5] === "cases"
  ) {
    if (path[1] !== PROJECT_ID) return json({ detail: "Project not found" }, 404);
    if (path[4] !== SUITE_ID) {
      return json({ cases: [], total: 0, limit: 200, offset: 0, has_more: false, suite_id: path[4] });
    }
    const page = filterCases(url.searchParams);
    return json({ ...page, suite_id: SUITE_ID });
  }

  // GET /api/projects/:id/eval/suites/:suiteId/cases/:caseId
  if (
    method === "GET" &&
    path[0] === "projects" &&
    path.length === 7 &&
    path[2] === "eval" &&
    path[3] === "suites" &&
    path[5] === "cases"
  ) {
    if (path[1] !== PROJECT_ID) return json({ detail: "Project not found" }, 404);
    if (path[4] !== SUITE_ID) return json({ detail: "Suite not found" }, 404);
    const detail = MOCK_CASES.find(
      (c) => c.id.toLowerCase() === path[6].toLowerCase()
    );
    if (!detail) return json({ detail: `Eval case '${path[6]}' not found` }, 404);
    return json({
      found_in: "mock",
      env: "dev",
      repo: "dev",
      suite_id: SUITE_ID,
      suite_name: SUITE_SUMMARY.name,
      case: detail,
    });
  }

  // GET /api/eval/jobs/:jobId
  if (method === "GET" && path[0] === "eval" && path[1] === "jobs" && path.length === 3) {
    if (path[2] !== RUN.job_id) return json({ detail: "Job not found" }, 404);
    return json({
      job_id: RUN.job_id,
      status: RUN.status,
      exit_code: RUN.exit_code,
      lines: [
        "[mock] Starting eval run for Core Policy Suite",
        "[mock] Q1 PASS",
        "[mock] Q2 PASS",
        "[mock] Q3 PARTIAL",
        "[mock] Q4 FAIL",
        "[mock] Q5 PASS",
        "[mock] Q6 PENDING (skipped)",
        `[mock] Done — score ${SCORE_PCT}% (${PASS_COUNT} PASS / ${PARTIAL_COUNT} PARTIAL / ${FAIL_COUNT} FAIL)`,
      ],
      summary: RUN.summary,
    });
  }

  // Mutations / unknown mock paths: soft stub so the UI does not hang.
  if (path[0] === "projects" || path[0] === "eval" || path[0] === "health") {
    if (method !== "GET") {
      return json(
        { detail: "Mock API is read-only. Disable ASK_WORKBENCH_MOCK_API to use the real backend." },
        501
      );
    }
    return json({ detail: `Mock API has no handler for GET /${path.join("/")}` }, 404);
  }

  return null;
}
