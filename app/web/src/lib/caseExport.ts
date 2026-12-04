import type { EvalCaseDetail, EvalReview, EvalTurnResult } from "./types";

export function sanitizeFilenamePart(value: string, fallback = "case"): string {
  const cleaned = (value || "")
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return cleaned || fallback;
}

export interface CaseExportOptions {
  env?: string;
  suiteName?: string;
  jobId?: string | null;
  runIndex?: number | null;
  turns?: EvalTurnResult[];
  evalReview?: EvalReview;
}

export function buildCaseTranscriptMarkdown(
  detail: EvalCaseDetail,
  options: CaseExportOptions = {}
): string {
  const review = options.evalReview ?? detail.eval_review ?? {};
  const turns = options.turns ?? detail.turns ?? [];
  const status = (review.status || "PENDING").toUpperCase();
  const score =
    typeof review.score === "number" ? `${review.score}` : "N/A";
  const lines: string[] = [
    `# Eval Case: ${detail.id}`,
    "",
    `- **Status**: ${status} (${score})`,
  ];
  if (options.suiteName) {
    lines.push(`- **Suite**: ${options.suiteName}`);
  }
  if (options.env) {
    lines.push(`- **Environment**: ${options.env.toUpperCase()}`);
  }
  if (options.jobId || detail.job_id) {
    lines.push(`- **Run Job**: ${options.jobId || detail.job_id}`);
  }
  if (options.runIndex && options.runIndex > 0) {
    lines.push(`- **Iteration**: R${options.runIndex}`);
  }
  if (review.comment) {
    lines.push(`- **Judge Summary**: ${review.comment}`);
  }
  lines.push("");

  for (const t of turns) {
    const trRev = t.eval_review || t.uat_review || {};
    const trStatus = (trRev.status || "PENDING").toUpperCase();
    lines.push(
      `## Turn ${t.turn} (${trStatus}${
        typeof trRev.score === "number" ? ` · ${trRev.score}` : ""
      })`
    );
    lines.push("");
    lines.push("### User");
    lines.push(t.question || "_(empty)_");
    lines.push("");
    lines.push("### Assistant");
    if (t.raw_response?.error) {
      lines.push(`> **Error**: ${t.raw_response.error}`);
      lines.push("");
    }
    lines.push(t.raw_response?.text || "_Not evaluated yet_");
    lines.push("");
    if (t.raw_response?.sources && t.raw_response.sources.length > 0) {
      lines.push("**Retrieved Sources:**");
      for (const s of t.raw_response.sources) {
        lines.push(`- \`${s}\``);
      }
      lines.push("");
    }
    const mergedExpectation =
      t.expected !== undefined
        ? t.expected.trim()
        : [t.expected_answer?.trim(), t.expected_behavior?.trim()]
            .filter(Boolean)
            .join("\n\n");
    if (mergedExpectation) {
      lines.push("### Expectation");
      lines.push(mergedExpectation);
      lines.push("");
    }
    if (trRev.behavior_check || trRev.answer_check || trRev.comment) {
      lines.push("### Judge Check");
      if (trRev.behavior_check) {
        lines.push(`- **Behavior Check**: ${trRev.behavior_check}`);
      }
      if (trRev.answer_check) {
        lines.push(`- **Answer Check**: ${trRev.answer_check}`);
      }
      if (trRev.comment) {
        lines.push(`- **Comment**: ${trRev.comment}`);
      }
      lines.push("");
    }
  }

  return lines.join("\n");
}

export function buildCaseExportJson(
  detail: EvalCaseDetail,
  options: CaseExportOptions = {}
): string {
  const payload = {
    case_id: detail.id,
    suite_id: detail.suite_id,
    suite_name: options.suiteName ?? null,
    env: options.env ?? null,
    job_id: options.jobId ?? detail.job_id ?? null,
    run_index: options.runIndex ?? null,
    eval_review: options.evalReview ?? detail.eval_review,
    turns: options.turns ?? detail.turns,
    iterations: detail.iterations ?? [],
    updated_at: detail.updated_at,
  };
  return JSON.stringify(payload, null, 2);
}

export function triggerTextFileDownload(
  content: string,
  filename: string,
  mimeType: string
): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
