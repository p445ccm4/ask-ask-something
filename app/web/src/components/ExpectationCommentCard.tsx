"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  Loader2,
  Pencil,
  Scale,
  Target,
  X,
  XCircle,
} from "lucide-react";
import { EvalMarkdown } from "@/components/EvalMarkdown";
import { formatScoreUnit } from "@/lib/caseScoreDisplay";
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
    stripeClass: "border-l-transparent",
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

  const cardBorderClass = isDirty
    ? "border-solar-red/60"
    : isReviewing
    ? "ag-streaming-card border-solar-orange/60"
    : isStaleResult
    ? "border-solar-orange/55"
    : "border-bea-border";

  const { textClass, stripeClass } = getReviewToneClasses(
    isReviewing ? "PARTIAL" : statusUpper
  );

  // Playground mode (no per-turn save button) shows textarea directly when editable;
  // Saved-case mode shows crisp read-only text when frozen, or editable text when editable.
  const showTextarea =
    editable &&
    Boolean(onChangeExpectation) &&
    (!onSaveExpectation || editing || isDirty || Boolean(saveError));

  const showReviewSection = Boolean(
    review?.notes || hasEvaluatedStatus || isReviewing
  );

  return (
    <aside
      aria-label={`Turn ${turnNumber} Expected Answer`}
      className={`w-full overflow-hidden rounded-xl border bg-bea-card text-xs shadow-2xs ${cardBorderClass}`}
    >
      {/* Top Zone: Expected Answer (User-authored ground truth on crisp white surface) */}
      <div className="space-y-1.5 bg-bea-card p-3">
        <div className="flex min-h-[20px] flex-wrap items-center justify-between gap-1.5">
          <div className="inline-flex min-w-0 items-center gap-1.5 text-xs font-semibold text-bea-text-secondary">
            <Target className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">Expected</span>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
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
                Edited
              </span>
            )}
          </div>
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
              <div className="flex items-start gap-1.5 rounded border border-solar-red/40 bg-solar-red/10 px-2 py-1 text-[11px] leading-snug text-bea-burgundy">
                <AlertTriangle
                  className="mt-0.5 size-3.5 shrink-0 text-solar-red"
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
            className="group/exp -mx-1.5 -my-0.5 block w-[calc(100%+0.75rem)] cursor-pointer rounded-md border border-transparent px-1.5 py-0.5 text-left transition-colors hover:border-bea-border hover:bg-bea-surface-subtle focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solar-red"
          >
            <div className="flex items-start justify-between gap-1.5">
              {trimmed ? (
                <EvalMarkdown
                  content={trimmed}
                  compact
                  className="min-w-0 flex-1 text-xs font-medium text-bea-text-strong"
                />
              ) : (
                <p className="min-w-0 flex-1 text-xs font-normal italic leading-relaxed text-bea-text-secondary">
                  No expectation specified
                </p>
              )}
              <Pencil
                className="mt-0.5 size-3 shrink-0 text-bea-text-secondary opacity-0 transition-opacity group-hover/exp:opacity-100 group-focus-visible/exp:opacity-100"
                aria-hidden="true"
              />
            </div>
          </div>
        ) : trimmed ? (
          <EvalMarkdown
            content={trimmed}
            compact
            className="text-xs font-medium text-bea-text-strong"
          />
        ) : (
          <p className="text-xs font-normal italic leading-relaxed text-bea-text-secondary">
            No expectation specified
          </p>
        )}
      </div>

      {/* Bottom Zone: AI Review (System verdict on subtle tinted surface with semantic left stripe) */}
      <div className={`ag-drawer-grid ${showReviewSection ? "is-open" : ""}`}>
        <div className="ag-drawer-inner">
          {showReviewSection && (
            <div
              className={`space-y-1.5 border-t border-bea-border border-l-[3px] bg-bea-surface-subtle p-3 ${stripeClass} ${
                justReviewed
                  ? statusUpper === "PASS"
                    ? "ag-animate-step-done"
                    : statusUpper === "FAIL"
                    ? "ag-animate-step-error"
                    : "ag-animate-pill-fade"
                  : ""
              } ${isStaleResult ? "opacity-70" : ""}`}
            >
              <div className="flex min-h-[20px] items-center justify-between gap-2">
                <span
                  title="AI Review"
                  aria-label="AI Review"
                  className="inline-flex shrink-0 items-center text-bea-text-secondary"
                >
                  <Scale className="size-3.5 shrink-0" aria-hidden="true" />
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
                <div className="space-y-1.5 pt-0.5" aria-hidden="true">
                  <div className="eval-skeleton-line h-2.5 w-[92%]" />
                  <div className="eval-skeleton-line h-2.5 w-[68%]" />
                </div>
              ) : (
                review?.notes && (
                  <EvalMarkdown
                    content={review.notes}
                    compact
                    className="text-[11px] text-bea-text-secondary"
                  />
                )
              )}

              {!isReviewing && isStaleResult && (
                <div className="text-[11px] font-medium text-solar-orange">
                  Run tests to refresh review
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </aside>
  );
});
