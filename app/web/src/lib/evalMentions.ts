import type {
  ComposerMentionItem,
  ComposerMentionTone,
} from "@ag-workbench/types";
import { apiUrl } from "./basePath.ts";
import type {
  EnvName,
  EvalCaseSummary,
  EvalOverview,
  EvalSuiteSummary,
} from "./types.ts";

export const EVAL_MENTION_PREFIXES = ["case", "suite"] as const;

const EVAL_MENTION_SCAN_RE =
  /(^|[\s(\[{"'`])@(case|suite):([^\s@]+)/g;
const TRAILING_MENTION_PUNCT_RE = /[.,;:!?)'"`\]}]+$/;
const EVAL_CONTEXT_SUFFIX_RE =
  /\n{1,2}\[Eval Context: env="[a-z0-9_-]+"[^\n]*(?:get_eval_case_detail|get_eval_summary)[^\n]*\]\s*$/i;

export function caseStatusToTone(status?: string | null): ComposerMentionTone {
  const s = (status || "").trim().toUpperCase();
  if (s === "PASS") return "emerald";
  if (s === "PARTIAL") return "orange";
  if (s === "FAIL") return "red";
  return "neutral";
}

export function suiteStatsToTone(suite: {
  evaluated_cases?: number;
  score_pct?: number | null;
}): ComposerMentionTone {
  if (!suite.evaluated_cases || suite.evaluated_cases <= 0) {
    return "blue";
  }
  const pct = typeof suite.score_pct === "number" ? suite.score_pct : 0;
  if (pct >= 80) return "emerald";
  if (pct >= 50) return "orange";
  return "red";
}

export function suiteSummaryToMentionItem(
  suite: EvalSuiteSummary
): ComposerMentionItem {
  const evaluated = suite.evaluated_cases ?? 0;
  const badge =
    evaluated > 0
      ? `${Math.round(suite.score_pct)}%`
      : `${suite.total_cases} cases`;
  return {
    value: `suite:${suite.id}`,
    label: suite.id,
    category: "suite",
    description: suite.name || `${suite.total_cases} cases`,
    badge,
    tone: suiteStatsToTone(suite),
    title: `Eval Suite: ${suite.name || suite.id} (${suite.id}) · ${suite.env.toUpperCase()} · ${suite.total_cases} cases`,
    keywords: [suite.id, suite.name, suite.slug, suite.description].filter(
      Boolean
    ),
  };
}

export function caseSummaryToMentionItem(
  c: EvalCaseSummary
): ComposerMentionItem {
  const status = (c.status || "PENDING").toUpperCase();
  const badge =
    typeof c.score === "number" && status !== "PENDING"
      ? `${status} ${Math.round(c.score * 100)}%`
      : status;
  return {
    value: `case:${c.id}`,
    label: c.id,
    category: "case",
    description: c.first_question || "",
    badge,
    tone: caseStatusToTone(status),
    title: c.comment
      ? `Case ${c.id} (${status}) — ${c.comment}`
      : `Case ${c.id} (${status})${c.first_question ? ` · ${c.first_question}` : ""}`,
    keywords: [c.id, c.first_question, status, ...(c.tags || [])].filter(
      Boolean
    ),
  };
}

export function buildKnownEvalMentions(
  overview: EvalOverview | null | undefined,
  extraCases: readonly EvalCaseSummary[] = []
): Map<string, ComposerMentionItem> {
  const map = new Map<string, ComposerMentionItem>();
  if (overview) {
    for (const suite of overview.suites || []) {
      if (!suite?.id) continue;
      const item = suiteSummaryToMentionItem(suite);
      map.set(item.value, item);
    }
    if (overview.active_suite && !map.has(`suite:${overview.active_suite.id}`)) {
      const s = overview.active_suite;
      const summaryStats = overview.summary;
      const evaluated = summaryStats?.evaluated_cases ?? 0;
      map.set(`suite:${s.id}`, {
        value: `suite:${s.id}`,
        label: s.id,
        category: "suite",
        description: s.name || s.slug,
        badge:
          evaluated > 0
            ? `${Math.round(summaryStats.score_pct)}%`
            : `${summaryStats?.total_cases ?? overview.questions_count ?? 0} cases`,
        tone: suiteStatsToTone({
          evaluated_cases: evaluated,
          score_pct: summaryStats?.score_pct,
        }),
        title: `Eval Suite: ${s.name || s.id} (${s.id}) · ${overview.env.toUpperCase()}`,
        keywords: [s.id, s.name, s.slug, s.description].filter(Boolean),
      });
    }
    for (const c of overview.cases || []) {
      if (!c?.id) continue;
      const item = caseSummaryToMentionItem(c);
      map.set(item.value, item);
    }
  }
  for (const c of extraCases) {
    if (!c?.id) continue;
    const item = caseSummaryToMentionItem(c);
    map.set(item.value, item);
  }
  return map;
}

function scoreLocalMentionMatch(
  item: ComposerMentionItem,
  normQuery: string,
  activeSuiteId?: string
): number | null {
  const category = (item.category || "").toLowerCase();
  const valueLower = item.value.toLowerCase();
  const labelLower = item.label.toLowerCase();
  const descLower = (item.description || "").toLowerCase();
  const keywordLower = (item.keywords || []).join(" ").toLowerCase();

  if (!normQuery) {
    let base = category === "suite" ? 10 : 50;
    if (category === "suite" && activeSuiteId && item.label === activeSuiteId) {
      base -= 5;
    }
    if (category === "case") {
      if (item.tone === "red") base -= 15;
      else if (item.tone === "orange") base -= 10;
    }
    return base;
  }

  let scopedCategory: string | null = null;
  let searchTerm = normQuery;
  const colonIdx = normQuery.indexOf(":");
  if (colonIdx > 0) {
    const maybePrefix = normQuery.slice(0, colonIdx);
    if (maybePrefix === "case" || maybePrefix === "suite") {
      scopedCategory = maybePrefix;
      searchTerm = normQuery.slice(colonIdx + 1);
    }
  }

  if (scopedCategory && category !== scopedCategory) {
    return null;
  }

  if (!searchTerm) {
    let base = 15;
    if (category === "case") {
      if (item.tone === "red") base -= 8;
      else if (item.tone === "orange") base -= 4;
    } else if (activeSuiteId && item.label === activeSuiteId) {
      base -= 5;
    }
    return base;
  }

  if (labelLower === searchTerm || valueLower === normQuery) return 0;
  if (labelLower.startsWith(searchTerm)) return 5;
  if (valueLower.startsWith(normQuery)) return 8;
  if (labelLower.includes(searchTerm)) return 15;
  if (descLower.includes(searchTerm)) return 25;
  if (keywordLower.includes(searchTerm)) return 35;
  return null;
}

export function searchEvalMentionsLocally(
  knownMentions: ReadonlyMap<string, ComposerMentionItem>,
  query: string,
  options?: {
    activeSuiteId?: string;
    limit?: number;
  }
): ComposerMentionItem[] {
  const normQuery = query.trim().replace(/^@+/, "").toLowerCase();
  const limit = options?.limit ?? 15;
  const scored: Array<{ item: ComposerMentionItem; score: number }> = [];

  for (const item of knownMentions.values()) {
    const score = scoreLocalMentionMatch(
      item,
      normQuery,
      options?.activeSuiteId
    );
    if (score !== null) {
      scored.push({ item, score });
    }
  }

  scored.sort((a, b) => {
    if (a.score !== b.score) return a.score - b.score;
    return a.item.value.localeCompare(b.item.value);
  });

  if (!normQuery) {
    const suites = scored
      .filter((s) => s.item.category === "suite")
      .slice(0, 4)
      .map((s) => s.item);
    const cases = scored
      .filter((s) => s.item.category === "case")
      .slice(0, Math.max(0, limit - suites.length))
      .map((s) => s.item);
    return [...suites, ...cases];
  }

  return scored.slice(0, limit).map((s) => s.item);
}

export async function searchEvalMentions(params: {
  projectId: string;
  env: EnvName;
  activeSuiteId?: string;
  selectedJobId?: string;
  overview?: EvalOverview | null;
  knownMentions: ReadonlyMap<string, ComposerMentionItem>;
  query: string;
  signal?: AbortSignal;
  limit?: number;
}): Promise<ComposerMentionItem[]> {
  const {
    projectId,
    env,
    activeSuiteId,
    selectedJobId,
    overview,
    knownMentions,
    query,
    signal,
    limit = 15,
  } = params;

  const localResults = searchEvalMentionsLocally(knownMentions, query, {
    activeSuiteId,
    limit,
  });

  const normQuery = query.trim().replace(/^@+/, "").toLowerCase();
  const isSuiteOnly = normQuery.startsWith("suite:");
  const caseSearchTerm = normQuery.startsWith("case:")
    ? normQuery.slice("case:".length).trim()
    : normQuery;

  const shouldQueryServer =
    Boolean(overview?.cases_has_more) &&
    Boolean(projectId) &&
    Boolean(activeSuiteId) &&
    !isSuiteOnly &&
    Boolean(caseSearchTerm) &&
    localResults.filter((r) => r.category === "case").length < 8;

  if (!shouldQueryServer || !activeSuiteId) {
    return localResults;
  }

  try {
    const sp = new URLSearchParams({
      env,
      status: "ALL",
      turn_filter: "ALL",
      sort_by: "ORDER",
      limit: String(limit),
      offset: "0",
      search: caseSearchTerm,
    });
    if (selectedJobId) {
      sp.set("job_id", selectedJobId);
    }
    const res = await fetch(
      apiUrl(
        `/api/projects/${encodeURIComponent(
          projectId
        )}/eval/suites/${encodeURIComponent(activeSuiteId)}/cases?${sp.toString()}`
      ),
      { signal }
    );
    if (!res.ok) {
      return localResults;
    }
    const data = (await res.json()) as { cases?: EvalCaseSummary[] };
    const remoteCases = Array.isArray(data.cases) ? data.cases : [];
    if (remoteCases.length === 0) {
      return localResults;
    }
    const seen = new Set(localResults.map((item) => item.value));
    const merged = [...localResults];
    for (const c of remoteCases) {
      if (!c?.id) continue;
      const item = caseSummaryToMentionItem(c);
      if (!seen.has(item.value)) {
        seen.add(item.value);
        merged.push(item);
      }
    }
    return merged.slice(0, limit);
  } catch (err) {
    if ((err as { name?: string })?.name === "AbortError") {
      throw err;
    }
    return localResults;
  }
}

export function extractEvalMentions(text: string): {
  caseIds: string[];
  suiteIds: string[];
} {
  const caseIds: string[] = [];
  const suiteIds: string[] = [];
  const seenCases = new Set<string>();
  const seenSuites = new Set<string>();

  if (!text) {
    return { caseIds, suiteIds };
  }

  EVAL_MENTION_SCAN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = EVAL_MENTION_SCAN_RE.exec(text)) !== null) {
    const kind = (match[2] || "").toLowerCase();
    const rawId = (match[3] || "").replace(TRAILING_MENTION_PUNCT_RE, "").trim();
    if (!rawId) continue;
    if (kind === "case") {
      if (!seenCases.has(rawId)) {
        seenCases.add(rawId);
        caseIds.push(rawId);
      }
    } else if (kind === "suite") {
      if (!seenSuites.has(rawId)) {
        seenSuites.add(rawId);
        suiteIds.push(rawId);
      }
    }
  }

  return { caseIds, suiteIds };
}

export interface EvalMessageContext {
  env: EnvName;
  activeSuiteId?: string;
  activeSuiteName?: string;
  selectedJobId?: string | null;
  overview?: EvalOverview | null;
}

export function stripEvalContextBlock(content: string): string {
  if (!content) return content;
  return content.replace(EVAL_CONTEXT_SUFFIX_RE, "");
}

export function enrichEvalMessageWithContext(
  message: string,
  context: EvalMessageContext
): string {
  const trimmed = message.trim();
  if (!trimmed) return message;

  const { caseIds, suiteIds } = extractEvalMentions(trimmed);
  if (caseIds.length === 0 && suiteIds.length === 0) {
    return message;
  }
  if (EVAL_CONTEXT_SUFFIX_RE.test(message)) {
    return message;
  }

  const effectiveSuiteId =
    suiteIds[0] ||
    context.activeSuiteId?.trim() ||
    context.overview?.active_suite?.id ||
    "";
  const matchingActiveSuite =
    Boolean(effectiveSuiteId) &&
    (!suiteIds.length ||
      suiteIds[0] ===
        (context.activeSuiteId?.trim() || context.overview?.active_suite?.id));
  const jobId = matchingActiveSuite ? (context.selectedJobId || "").trim() : "";

  const fields: string[] = [`env="${context.env}"`];
  if (suiteIds.length > 1) {
    fields.push(`suite_ids=${JSON.stringify(suiteIds)}`);
  } else if (effectiveSuiteId) {
    fields.push(`suite_id="${effectiveSuiteId}"`);
  }
  if (matchingActiveSuite && context.activeSuiteName?.trim()) {
    fields.push(`suite_name="${context.activeSuiteName.trim()}"`);
  }
  if (caseIds.length === 1) {
    fields.push(`case_id="${caseIds[0]}"`);
  } else if (caseIds.length > 1) {
    fields.push(`case_ids=${JSON.stringify(caseIds)}`);
  }
  if (jobId) {
    fields.push(`job_id="${jobId}"`);
  }

  const suiteArg = effectiveSuiteId ? `, suite_id="${effectiveSuiteId}"` : "";
  const jobArg = jobId ? `, job_id="${jobId}"` : "";

  let instruction = "";
  if (caseIds.length > 0 && suiteIds.length > 0) {
    const caseArg =
      caseIds.length === 1
        ? `case_id="${caseIds[0]}"`
        : `case_id="..."`;
    instruction = `Call get_eval_case_detail(${caseArg}, env="${context.env}"${suiteArg}${jobArg}) and/or get_eval_summary(env="${context.env}"${suiteArg}${jobArg}) to inspect full details.`;
  } else if (caseIds.length > 0) {
    const caseArg =
      caseIds.length === 1
        ? `case_id="${caseIds[0]}"`
        : `case_id="..."`;
    instruction = `Call get_eval_case_detail(${caseArg}, env="${context.env}"${suiteArg}${jobArg}) to inspect full turns, expected vs actual outputs, sources, and tool calls.`;
  } else {
    instruction = `Call get_eval_summary(env="${context.env}"${suiteArg}${jobArg}) or query_eval_cases(env="${context.env}"${suiteArg}${jobArg}) to inspect this suite.`;
  }

  return `${message}\n\n[Eval Context: ${fields.join(", ")} | ${instruction}]`;
}
