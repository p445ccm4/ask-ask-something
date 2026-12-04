"use client";

import React from "react";
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Loader2,
  MessageSquareText,
  Save,
} from "lucide-react";
import type { EvalReview } from "@/lib/types";

export interface ExpectationCommentCardProps {
  turnNumber: number;
  expectation: string;
  originalExpectation?: string;
  editable?: boolean;
  expanded: boolean;
  onToggleExpand: () => void;
  onChangeExpectation?: (value: string) => void;
  onSaveExpectation?: () => void | Promise<void>;
  saving?: boolean;
  saveError?: string | null;
  review?: EvalReview;
  placeholder?: string;
}

function getReviewTagClass(status?: string): string {
  const s = (status || "").toUpperCase();
  if (s === "PASS") return "tag-success";
  if (s === "PARTIAL") return "tag-warning";
  if (s === "FAIL") return "tag-danger";
  return "tag-neutral";
}

function getReviewDotClass(status?: string): string {
  const s = (status || "").toUpperCase();
  if (s === "PASS") return "bg-bea-emerald";
  if (s === "PARTIAL") return "bg-solar-orange";
  if (s === "FAIL") return "bg-solar-red";
  return "bg-bea-border-strong";
}

export const ExpectationCommentCard = React.memo(function ExpectationCommentCard({
  turnNumber,
  expectation,
  originalExpectation,
  editable = true,
  expanded,
  onToggleExpand,
  onChangeExpectation,
  onSaveExpectation,
  saving = false,
  saveError = null,
  review,
  placeholder = "Describe expected answer facts, required tool calls, sources, or behavior...",
}: ExpectationCommentCardProps) {
  const trimmed = expectation.trim();
  const isMissing = trimmed.length === 0;
  const isDirty =
    originalExpectation !== undefined &&
    expectation !== originalExpectation;
  const statusUpper = (review?.status || "PENDING").toUpperCase();
  const hasEvaluatedStatus =
    statusUpper === "PASS" || statusUpper === "PARTIAL" || statusUpper === "FAIL";
  const scoreLabel =
    typeof review?.score === "number" ? ` ${review.score}` : "";

  const borderToneClass = isMissing
    ? "border-solar-orange/75 ring-1 ring-solar-orange/20"
    : isDirty
    ? "border-solar-red/60 ring-1 ring-solar-red/15"
    : hasEvaluatedStatus && statusUpper === "FAIL"
    ? "border-solar-red/40"
    : hasEvaluatedStatus && statusUpper === "PASS"
    ? "border-bea-emerald/40"
    : "border-bea-border";

  if (!expanded) {
    return (
      <aside
        aria-label={`Turn ${turnNumber} Expectation Comment`}
        className={`relative w-full shrink-0 rounded-xl border bg-bea-card px-3 py-2 shadow-2xs transition hover:border-bea-border-strong md:w-[250px] lg:w-[280px] xl:w-[300px] ${borderToneClass}`}
      >
        <span
          aria-hidden="true"
          className="absolute top-4 -right-3 hidden h-px w-3 bg-bea-border-strong md:block"
        />
        <button
          type="button"
          onClick={onToggleExpand}
          aria-expanded={false}
          className="flex w-full items-start justify-between gap-2 text-left"
        >
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex items-center gap-1.5">
              <span
                className={`size-2 shrink-0 rounded-full ${
                  isMissing
                    ? "bg-solar-orange"
                    : getReviewDotClass(review?.status)
                }`}
              />
              <span className="truncate text-[11px] font-bold tracking-wide text-bea-text-strong uppercase">
                Turn {turnNumber} Expectation
              </span>
              {hasEvaluatedStatus && (
                <span className={`tag py-0 text-[10px] ${getReviewTagClass(statusUpper)}`}>
                  {statusUpper}
                  {scoreLabel}
                </span>
              )}
              {isMissing && (
                <span className="tag tag-warning py-0 text-[10px]">
                  Required
                </span>
              )}
            </div>
            <p className="line-clamp-2 text-xs leading-snug text-bea-text-secondary">
              {trimmed || "Add expected answer or behavior..."}
            </p>
          </div>
          <ChevronDown
            className="mt-0.5 size-3.5 shrink-0 text-bea-text-secondary"
            aria-hidden="true"
          />
        </button>
      </aside>
    );
  }

  return (
    <aside
      aria-label={`Turn ${turnNumber} Expectation Comment`}
      className={`relative w-full shrink-0 space-y-2.5 rounded-xl border bg-bea-card p-3 shadow-xs md:w-[270px] lg:w-[300px] xl:w-[320px] ${borderToneClass}`}
    >
      <span
        aria-hidden="true"
        className="absolute top-5 -right-3 hidden h-px w-3 bg-bea-border-strong md:block"
      />

      {/* Card Header */}
      <div className="flex items-center justify-between gap-2 border-b border-bea-border/70 pb-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <MessageSquareText
            className={`size-3.5 shrink-0 ${
              isMissing ? "text-solar-orange" : "text-solar-red"
            }`}
            aria-hidden="true"
          />
          <span className="truncate text-xs font-bold text-bea-text-strong">
            Turn {turnNumber} Expectation
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {hasEvaluatedStatus ? (
            <span className={`tag text-[10px] ${getReviewTagClass(statusUpper)}`}>
              {statusUpper}
              {scoreLabel}
            </span>
          ) : isMissing ? (
            <span className="tag tag-warning text-[10px]">Required</span>
          ) : null}

          <button
            type="button"
            onClick={onToggleExpand}
            aria-expanded={true}
            title={`Collapse Turn ${turnNumber} expectation`}
            aria-label={`Collapse Turn ${turnNumber} expectation`}
            className="btn btn-sm btn-icon btn-ghost size-6 min-h-0 text-bea-text-secondary"
          >
            <ChevronUp className="size-3.5 shrink-0" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Unified Expectation Field */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <label
            htmlFor={`expectation-turn-${turnNumber}`}
            className="text-[11px] font-bold tracking-wide text-bea-text-secondary uppercase"
          >
            Expected Answer &amp; Behavior <span className="text-solar-red">*</span>
          </label>
          {isDirty && (
            <span className="text-[10px] font-semibold text-solar-red">
              Unsaved
            </span>
          )}
        </div>

        {editable && onChangeExpectation ? (
          <textarea
            id={`expectation-turn-${turnNumber}`}
            rows={3}
            value={expectation}
            disabled={saving}
            onChange={(e) => onChangeExpectation(e.target.value)}
            placeholder={placeholder}
            className={`textarea min-h-[4.75rem] px-2.5 py-1.5 text-xs leading-relaxed ${
              isMissing
                ? "border-solar-orange/75 focus:border-solar-orange"
                : ""
            }`}
          />
        ) : (
          <div className="rounded-lg border border-bea-border bg-bea-surface-subtle p-2.5 text-xs leading-relaxed whitespace-pre-wrap break-words text-bea-text-strong">
            {trimmed || (
              <span className="italic text-bea-text-secondary">
                No expectation specified
              </span>
            )}
          </div>
        )}

        {isMissing && (
          <div className="flex items-start gap-1.5 rounded-md border border-solar-orange/40 bg-solar-orange/10 px-2 py-1.5 text-[11px] leading-snug text-bea-text-strong">
            <AlertTriangle
              className="mt-0.5 size-3.5 shrink-0 text-solar-orange"
              aria-hidden="true"
            />
            <span>
              Expectation is required before judging or saving this case.
            </span>
          </div>
        )}

        {saveError && (
          <div className="flex items-start gap-1.5 rounded-md border border-solar-red/40 bg-solar-red/10 px-2 py-1.5 text-[11px] leading-snug text-bea-burgundy">
            <AlertTriangle
              className="mt-0.5 size-3.5 shrink-0 text-solar-red"
              aria-hidden="true"
            />
            <span>{saveError}</span>
          </div>
        )}

        {onSaveExpectation && isDirty && (
          <div className="flex items-center justify-end gap-1.5 pt-0.5">
            <button
              type="button"
              disabled={saving || isMissing}
              onClick={() => void onSaveExpectation()}
              className="btn btn-sm btn-primary"
            >
              {saving ? (
                <Loader2
                  className="size-3.5 shrink-0 animate-spin"
                  aria-hidden="true"
                />
              ) : (
                <Save className="size-3.5 shrink-0" aria-hidden="true" />
              )}
              <span>{saving ? "Saving..." : "Save Expectation"}</span>
            </button>
          </div>
        )}
      </div>

      {/* Judge Breakdown (if evaluated) */}
      {(review?.behavior_check || review?.answer_check || review?.comment) && (
        <div className="space-y-1.5 rounded-lg border border-bea-border bg-bea-surface-subtle p-2.5 text-xs leading-relaxed break-words text-bea-text-primary">
          <div className="text-[10px] font-bold tracking-wide text-bea-text-secondary uppercase">
            Judge Check
          </div>
          {review.answer_check && (
            <div>
              <span className="font-semibold text-bea-text-strong">
                Answer:{" "}
              </span>
              {review.answer_check}
            </div>
          )}
          {review.behavior_check && (
            <div>
              <span className="font-semibold text-bea-text-strong">
                Behavior:{" "}
              </span>
              {review.behavior_check}
            </div>
          )}
          {review.comment && (
            <div>
              <span className="font-semibold text-bea-text-strong">
                Note:{" "}
              </span>
              {review.comment}
            </div>
          )}
        </div>
      )}
    </aside>
  );
});
