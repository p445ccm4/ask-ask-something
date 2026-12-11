"use client";

import React, { Suspense, useMemo } from "react";
import {
  prepareCaseReviewMarkdown,
  prepareEvalReviewMarkdown,
} from "@/lib/evalMarkdown";

const MarkdownContent = React.lazy(() =>
  import("@ag-workbench/components/MarkdownContent").then((m) => ({
    default: m.MarkdownContent,
  }))
);

export interface EvalMarkdownProps {
  content: string;
  compact?: boolean;
  caseNotes?: boolean;
  clamped?: boolean;
  className?: string;
}

export const EvalMarkdown = React.memo(function EvalMarkdown({
  content,
  compact = true,
  caseNotes = false,
  clamped = false,
  className = "",
}: EvalMarkdownProps) {
  const prepared = useMemo(() => {
    if (!content) return "";
    return caseNotes
      ? prepareCaseReviewMarkdown(content)
      : prepareEvalReviewMarkdown(content);
  }, [content, caseNotes]);

  if (!prepared) return null;

  const wrapperClass = [
    "prose-bea",
    compact ? "eval-markdown-compact" : "",
    clamped ? "eval-markdown-clamped" : "",
    className,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={wrapperClass}>
      <Suspense
        fallback={
          <div className="whitespace-pre-wrap break-words leading-relaxed">
            {prepared}
          </div>
        }
      >
        <MarkdownContent content={prepared} />
      </Suspense>
    </div>
  );
});
