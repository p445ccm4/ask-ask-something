import type { EnvName } from "./types.ts";

const VALID_ENVS = new Set(["sbx", "dev", "uat", "prod"]);

const SUITE_MUTATING_TOOLS = new Set([
  "import_xlsx_suite",
  "create_or_update_eval_suite",
  "upsert_eval_cases",
  "run_eval_check",
]);

export interface EvalToolSuiteSync {
  suiteId?: string;
  jobId?: string;
  env?: EnvName;
  navigateToSuite: boolean;
}

function matchJsonStringField(raw: string, key: string): string | undefined {
  const re = new RegExp(`"${key}"\\s*:\\s*"([^"]+)"`);
  const m = raw.match(re);
  return m && m[1]?.trim() ? m[1].trim() : undefined;
}

export function extractSuiteSyncFromToolEvent(
  ev: Record<string, unknown> | null | undefined
): EvalToolSuiteSync | null {
  if (!ev || ev.type !== "tool_result" || ev.error) return null;
  const toolName = typeof ev.name === "string" ? ev.name : "";
  if (!SUITE_MUTATING_TOOLS.has(toolName)) return null;

  const rawText = typeof ev.result === "string" ? ev.result.trim() : "";
  if (!rawText) return null;

  let suiteId: string | undefined;
  let jobId: string | undefined;
  let env: EnvName | undefined;

  try {
    const parsed = JSON.parse(rawText) as Record<string, unknown>;
    if (typeof parsed.error === "string" && parsed.error.trim()) {
      return null;
    }
    if (typeof parsed.suite_id === "string" && parsed.suite_id.trim()) {
      suiteId = parsed.suite_id.trim();
    } else if (
      parsed.suite &&
      typeof parsed.suite === "object" &&
      typeof (parsed.suite as Record<string, unknown>).id === "string"
    ) {
      suiteId = ((parsed.suite as Record<string, unknown>).id as string).trim();
    }
    if (
      toolName === "run_eval_check" &&
      typeof parsed.job_id === "string" &&
      parsed.job_id.trim()
    ) {
      jobId = parsed.job_id.trim();
    }
    const rawEnv =
      (typeof parsed.env === "string" && parsed.env.trim().toLowerCase()) ||
      (parsed.suite &&
      typeof parsed.suite === "object" &&
      typeof (parsed.suite as Record<string, unknown>).env === "string"
        ? ((parsed.suite as Record<string, unknown>).env as string)
            .trim()
            .toLowerCase()
        : "");
    if (rawEnv && VALID_ENVS.has(rawEnv)) {
      env = rawEnv as EnvName;
    }
  } catch {
    // Fallback for truncated tool_result JSON payloads (>8000 chars)
    if (matchJsonStringField(rawText, "error")) {
      return null;
    }
    suiteId = matchJsonStringField(rawText, "suite_id");
    if (toolName === "run_eval_check") {
      jobId = matchJsonStringField(rawText, "job_id");
    }
    const rawEnv = matchJsonStringField(rawText, "env")?.toLowerCase();
    if (rawEnv && VALID_ENVS.has(rawEnv)) {
      env = rawEnv as EnvName;
    }
  }

  if (!suiteId && !jobId) return null;
  return {
    suiteId,
    jobId,
    env,
    navigateToSuite: true,
  };
}

export function shouldPollLiveEvalJobOnEvent(
  ev: Record<string, unknown> | null | undefined
): boolean {
  if (!ev) return false;
  if (ev.type === "tool_call" && ev.name === "run_eval_check") {
    return true;
  }
  if (ev.type === "approval_resolved" && ev.approved === true) {
    return true;
  }
  return false;
}
