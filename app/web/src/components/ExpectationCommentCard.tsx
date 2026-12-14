"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Loader2,
  Pencil,
  Scale,
  Target,
  X,
  XCircle,
} from "lucide-react";
import { EvalMarkdown } from "@/components/EvalMarkdown";
import { formatScoreUnit } from "@/lib/caseScoreDisplay";
import {
  RECESSED_BUBBLE_BASE_CLASS,
  RECESSED_BUBBLE_DEFAULT_BORDER_CLASS,
  RECESSED_BUBBLE_EMPTY_TEXT_CLASS,
  RECESSED_BUBBLE_HEADER_CLASS,
  RECESSED_BUBBLE_HEADER_LABEL_CLASS,
  RECESSED_BUBBLE_INLINE_EDIT_TRIGGER_CLASS,
  RECESSED_BUBBLE_TOGGLE_BTN_CLASS,
} from "@/lib/evalBubbleStyles";
import { resolveExpectationEditTransition } from "@/lib/expectationEditState";
import type { EvalReview } from "@/lib/types";

export interface ExpectationCommentCardProps {
  turnNumber: number;
  expectation: string;
  originalExpectation?: string;
  expectationEdited?: boolean;
  editable?: boolean;
  onChangeExpectation?: (value: string) => void;
  onSaveExpectation?: () => void | Promise<void>;
  saving?: boolean;
  saveError?: string | null;
  review?: EvalReview;
  reviewing?: boolean;
  placeholder?: string;
}

function getReviewToneClasses(status?: string): {
  textClass: string;
  stripeClass: string;
} {
  const s = (status || "").toUpperCase();
  if (s === "PASS") {
    return {
      textClass: "text-bea-teal",
      stripeClass: "border-l-bea-emerald",
    };
  }
  if (s === "PARTIAL") {
    return {
      textClass: "text-solar-orange",
      stripeClass: "border-l-solar-orange",
    };
  }
  if (s === "FAIL") {
    return {
      textClass: "text-solar-red",
      stripeClass: "border-l-solar-red",
    };
  }
  return {
    textClass: "text-bea-text-secondary",
    stripeClass: "border-l-bea-border-strong",
  };
}

function renderStatusIcon(status: string) {
  if (status === "PASS") {
    return (
      <CheckCircle2
        className="size-3.5 shrink-0 text-bea-emerald"
        aria-hidden="true"
      />
    );
  }
  if (status === "PARTIAL") {
    return (
      <AlertCircle
        className="size-3.5 shrink-0 text-solar-orange"
        aria-hidden="true"
      />
    );
  }
  if (status === "FAIL") {
    return (
      <XCircle
        className="size-3.5 shrink-0 text-solar-red"
        aria-hidden="true"
      />
    );
  }
  return null;
}

function isCollapsibleExpectation(text: string): boolean {
  if (!text) return false;
  return text.length > 130 || text.split("\n").length > 3;
}

export const ExpectationCommentCard = React.memo(function ExpectationCommentCard({
  turnNumber,
  expectation,
  originalExpectation,
  expectationEdited = false,
  editable = true,
  onChangeExpectation,
  onSaveExpectation,
  saving = false,
  saveError = null,
  review,
  reviewing = false,
  placeholder = "Optional: list point-form expectations (e.g. - Covers Q3 metrics)...",
}: ExpectationCommentCardProps) {
  const [editing, setEditing] = useState(false);
  const [expectedExpanded, setExpectedExpanded] = useState(false);
  const [justReviewed, setJustReviewed] = useState(false);
  const saveInFlightRef = useRef(false);
  const wasReviewingRef = useRef(false);

  const trimmed = expectation.trim();
  const isDirty =
    originalExpectation !== undefined && expectation !== originalExpectation;
  const hasSaveHandler = Boolean(onSaveExpectation);
  const hasSaveError = Boolean(saveError);

  // Exit inline edit mode automatically once an in-flight save completes cleanly
  useEffect(() => {
    const next = resolveExpectationEditTransition({
      editing,
      saveInFlight: saveInFlightRef.current,
      editable,
      hasSaveHandler,
      saving,
      isDirty,
      hasSaveError,
    });
    saveInFlightRef.current = next.saveInFlight;
    if (next.editing !== editing) {
      setEditing(next.editing);
    }
  }, [editing, editable, hasSaveHandler, saving, isDirty, hasSaveError]);

  const statusUpper = (review?.status || "PENDING").toUpperCase();
  const hasEvaluatedStatus =
    statusUpper === "PASS" || statusUpper === "PARTIAL" || statusUpper === "FAIL";
  const isReviewing = Boolean(reviewing) && !hasEvaluatedStatus;
  const hasNumericScore = typeof review?.score === "number";
  const formattedScore = hasNumericScore
    ? formatScoreUnit(review!.score as number)
    : "";

  useEffect(() => {
    if (isReviewing) {
      wasReviewingRef.current = true;
      setJustReviewed(false);
      return;
    }
    if (wasReviewingRef.current && hasEvaluatedStatus) {
      wasReviewingRef.current = false;
      setJustReviewed(true);
      const t = window.setTimeout(() => setJustReviewed(false), 800);
      return () => window.clearTimeout(t);
    }
  }, [isReviewing, hasEvaluatedStatus]);

  const isStaleResult = Boolean(
    expectationEdited && !isDirty && hasEvaluatedStatus
  );

  const reviewBorderClass = isReviewing
    ? "ag-streaming-card border-solar-orange/60"
    : "border-bea-border";

  const expectedBorderClass = isDirty
    ? "border-solar-red/60"
    : isStaleResult
    ? "border-solar-orange/55"
    : RECESSED_BUBBLE_DEFAULT_BORDER_CLASS;

  const { textClass, stripeClass } = getReviewToneClasses(
    isReviewing ? "PARTIAL" : statusUpper
  );

  const showTextarea =
    editable &&
    Boolean(onChangeExpectation) &&
    (!onSaveExpectation || editing || isDirty || Boolean(saveError));

  const showReviewSection = Boolean(
    review?.notes || hasEvaluatedStatus || isReviewing
  );

  const canToggleExpected = !showTextarea && isCollapsibleExpectation(trimmed);
  const clampExpected = canToggleExpected && !expectedExpanded;

  return (
    <aside
      aria-label={`Turn ${turnNumber} AI Review and Expected Answer`}
      className="w-full text-xs"
    >
      {/* Top Zone (Tier 1 Focal): AI Review on crisp elevated white card with semantic left stripe */}
      <div className={`ag-drawer-grid ${showReviewSection ? "is-open" : ""}`}>
        <div className="ag-drawer-inner">
          {showReviewSection && (
            <div className="pb-2">
              <div
                className={`space-y-1.5 rounded-xl border border-l-[4px] bg-bea-card p-3 shadow-xs ${reviewBorderClass} ${stripeClass} ${
                  justReviewed
                    ? statusUpper === "PASS"
                      ? "ag-animate-step-done"
                      : statusUpper === "FAIL"
                      ? "ag-animate-step-error"
                      : "ag-animate-pill-fade"
                    : ""
                } ${isStaleResult ? "opacity-75" : ""}`}
              >
                <div className="flex min-h-[20px] items-center justify-between gap-2">
                  <span className="inline-flex shrink-0 items-center gap-1.5 text-xs font-bold leading-none text-bea-text-strong">
                    <Scale
                      className="size-3.5 shrink-0 text-bea-text-secondary"
                      aria-hidden="true"
                    />
                    <span>AI Review</span>
                  </span>

                  {isReviewing ? (
                    <span className="inline-flex shrink-0 items-center gap-1.5 text-xs font-medium leading-none text-solar-orange">
                      <Loader2
                        className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
                        aria-hidden="true"
                      />
                      <span>AI Reviewing...</span>
                    </span>
                  ) : (
                    hasEvaluatedStatus && (
                      <span
                        title={`${statusUpper}${
                          formattedScore ? ` · ${formattedScore}` : ""
                        }${isStaleResult ? " (Edited · Run tests to update)" : ""}`}
                        aria-label={`${statusUpper}${
                          formattedScore ? ` score ${formattedScore}` : ""
                        }`}
                        className={`inline-flex shrink-0 items-center gap-1 text-xs font-bold leading-none tabular-nums ${textClass}`}
                      >
                        {renderStatusIcon(statusUpper)}
                        <span>{formattedScore || statusUpper}</span>
                      </span>
                    )
                  )}
                </div>

                {isReviewing ? (
                  <div className="space-y-1.5 pt-0.5" aria-busy="true">
                    <span className="sr-only" role="status">
                      Loading...
                    </span>
                    <div className="skeleton h-2.5 w-[92%]" aria-hidden="true" />
                    <div className="skeleton h-2.5 w-[68%]" aria-hidden="true" />
                  </div>
                ) : (
                  review?.notes && (
                    <EvalMarkdown
                      content={review.notes}
                      compact
                      className="text-xs text-bea-text-strong"
                    />
                  )
                )}

                {!isReviewing && isStaleResult && (
                  <div className="text-[11px] font-medium text-solar-orange">
                    Run tests to refresh review
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Bottom Zone (Tier 2 Recessed): Expected Answer bubble aligned with User Input Bubble */}
      <div className={`${RECESSED_BUBBLE_BASE_CLASS} ${expectedBorderClass}`}>
        <div className={RECESSED_BUBBLE_HEADER_CLASS}>
          <div className={RECESSED_BUBBLE_HEADER_LABEL_CLASS}>
            <Target className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">Expected</span>
          </div>

          {(isDirty || isStaleResult || canToggleExpected) && (
            <div className="flex shrink-0 items-center gap-1.5">
              {isDirty && (
                <span className="text-[11px] font-medium text-solar-red">
                  Unsaved
                </span>
              )}
              {isStaleResult && (
                <span
                  title="Expected answer edited since the last test run — rerun tests to refresh score"
                  className="tag tag-neutral py-0 text-[10px] font-normal"
                >
                  <span>Edited</span>
                </span>
              )}
              {canToggleExpected && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setExpectedExpanded((prev) => !prev);
                  }}
                  aria-expanded={expectedExpanded}
                  aria-label={
                    expectedExpanded ? "Collapse expected" : "Expand expected"
                  }
                  title={
                    expectedExpanded ? "Collapse expected" : "Expand expected"
                  }
                  className={RECESSED_BUBBLE_TOGGLE_BTN_CLASS}
                >
                  {expectedExpanded ? (
                    <ChevronUp className="size-3.5 shrink-0" aria-hidden="true" />
                  ) : (
                    <ChevronDown
                      className="size-3.5 shrink-0"
                      aria-hidden="true"
                    />
                  )}
                </button>
              )}
            </div>
          )}
        </div>

        {showTextarea && onChangeExpectation ? (
          <div className="space-y-1.5">
            <textarea
              id={`expectation-turn-${turnNumber}`}
              rows={3}
              autoFocus={editing}
              value={expectation}
              disabled={saving}
              onChange={(e) => onChangeExpectation(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape" && onSaveExpectation && !saving) {
                  e.preventDefault();
                  if (originalExpectation !== undefined) {
                    onChangeExpectation(originalExpectation);
                  }
                  setEditing(false);
                } else if (
                  e.key === "Enter" &&
                  (e.metaKey || e.ctrlKey) &&
                  onSaveExpectation &&
                  !saving &&
                  isDirty
                ) {
                  e.preventDefault();
                  void onSaveExpectation();
                }
              }}
              placeholder={placeholder}
              className="textarea min-h-[4.25rem] bg-bea-card px-2 py-1.5 text-xs leading-relaxed"
            />

            {saveError && (
              <div className="alert alert-danger items-start gap-2 px-2.5 py-1.5 text-[11px] leading-snug">
                <AlertTriangle
                  className="mt-0.5 size-3.5 shrink-0"
                  aria-hidden="true"
                />
                <span>{saveError}</span>
              </div>
            )}

            {onSaveExpectation && (isDirty || editing) && (
              <div className="flex items-center justify-end gap-1.5 pt-0.5">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => {
                    if (originalExpectation !== undefined) {
                      onChangeExpectation(originalExpectation);
                    }
                    setEditing(false);
                  }}
                  className="btn btn-sm btn-ghost h-6 min-h-0 px-2 text-[11px]"
                >
                  <X className="size-3.5 shrink-0" aria-hidden="true" />
                  <span>Cancel</span>
                </button>
                <button
                  type="button"
                  disabled={saving || !isDirty}
                  onClick={() => void onSaveExpectation()}
                  className="btn btn-sm btn-primary h-6 min-h-0 px-2 text-[11px]"
                >
                  {saving ? (
                    <Loader2
                      className="size-3.5 shrink-0 animate-spin"
                      aria-hidden="true"
                    />
                  ) : (
                    <Check className="size-3.5 shrink-0" aria-hidden="true" />
                  )}
                  <span>{saving ? "Saving..." : "Save"}</span>
                </button>
              </div>
            )}
          </div>
        ) : editable && onChangeExpectation ? (
          <div
            role="button"
            tabIndex={0}
            onClick={(e) => {
              if ((e.target as HTMLElement).closest("a, button")) return;
              setEditing(true);
            }}
            onKeyDown={(e) => {
              if ((e.target as HTMLElement).closest("a, button")) return;
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                setEditing(true);
              }
            }}
            title="Click to edit expected answer"
            className={RECESSED_BUBBLE_INLINE_EDIT_TRIGGER_CLASS}
          >
            <div className="flex items-start justify-between gap-1.5">
              {trimmed ? (
                <div
                  className={`min-w-0 flex-1 ${
                    clampExpected ? "eval-markdown-clamped-3" : ""
                  }`}
                >
                  <EvalMarkdown
                    content={trimmed}
                    compact
                    className="text-xs font-normal text-bea-text-secondary"
                  />
                </div>
              ) : (
                <p className={`min-w-0 flex-1 ${RECESSED_BUBBLE_EMPTY_TEXT_CLASS}`}>
                  No expectation specified
                </p>
              )}
              <Pencil
                className="mt-0.5 size-3.5 shrink-0 text-bea-text-secondary opacity-0 transition-opacity group-hover/editable:opacity-100 group-focus-visible/editable:opacity-100"
                aria-hidden="true"
              />
            </div>
          </div>
        ) : trimmed ? (
          <div className={clampExpected ? "eval-markdown-clamped-3" : ""}>
            <EvalMarkdown
              content={trimmed}
              compact
              className="text-xs font-normal text-bea-text-secondary"
            />
          </div>
        ) : (
          <p className={RECESSED_BUBBLE_EMPTY_TEXT_CLASS}>
            No expectation specified
          </p>
        )}
      </div>
    </aside>
  );
});
