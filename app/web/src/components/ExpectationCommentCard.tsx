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
  placeholder = "Describe what a good answer should include...",
}: ExpectationCommentCardProps) {
  const [editing, setEditing] = useState(false);
  const saveInFlightRef = useRef(false);

  const trimmed = expectation.trim();
  const isMissing = trimmed.length === 0;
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
  const hasNumericScore = typeof review?.score === "number";
  const formattedScore = hasNumericScore
    ? formatScoreUnit(review!.score as number)
    : "";

  const isStaleResult = Boolean(
    expectationEdited && !isDirty && hasEvaluatedStatus
  );

  const cardBorderClass = isMissing
    ? "border-solar-orange/65"
    : isDirty
    ? "border-solar-red/60"
    : isStaleResult
    ? "border-solar-orange/55"
    : "border-bea-border";

  const { textClass, stripeClass } = getReviewToneClasses(statusUpper);

  // Draft / Follow-up mode (no per-turn save button) shows textarea directly when editable;
  // Saved-case mode shows crisp editable text until clicked (or while dirty/missing/errored).
  const showTextarea =
    editable &&
    Boolean(onChangeExpectation) &&
    (!onSaveExpectation || editing || isDirty || isMissing || Boolean(saveError));

  const showReviewSection = Boolean(review?.notes || hasEvaluatedStatus);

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
              <span className="text-[11px] font-semibold text-solar-red">
                Unsaved
              </span>
            )}
            {isStaleResult && (
              <span
                title="Expected answer edited since the last test run — run tests again to refresh score"
                className="text-[11px] font-semibold text-solar-orange"
              >
                Edited
              </span>
            )}
            {!hasEvaluatedStatus && isMissing && (
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-solar-orange">
                <AlertTriangle className="size-3 shrink-0" aria-hidden="true" />
                <span>Required</span>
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
                  !isMissing &&
                  isDirty
                ) {
                  e.preventDefault();
                  void onSaveExpectation();
                }
              }}
              placeholder={placeholder}
              className={`textarea min-h-[4.25rem] bg-bea-card px-2 py-1.5 text-xs leading-relaxed ${
                isMissing
                  ? "border-solar-orange/75 focus:border-solar-orange"
                  : ""
              }`}
            />

            {isMissing && (
              <div className="flex items-start gap-1.5 rounded border border-solar-orange/40 bg-solar-orange/10 px-2 py-1 text-[11px] leading-snug text-bea-text-strong">
                <AlertTriangle
                  className="mt-0.5 size-3 shrink-0 text-solar-orange"
                  aria-hidden="true"
                />
                <span>Expected answer required before checking or saving.</span>
              </div>
            )}

            {saveError && (
              <div className="flex items-start gap-1.5 rounded border border-solar-red/40 bg-solar-red/10 px-2 py-1 text-[11px] leading-snug text-bea-burgundy">
                <AlertTriangle
                  className="mt-0.5 size-3 shrink-0 text-solar-red"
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
                  disabled={saving || isMissing || !isDirty}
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
          <button
            type="button"
            onClick={() => setEditing(true)}
            title="Click to edit expected answer"
            className="group/exp -mx-1.5 -my-0.5 block w-[calc(100%+0.75rem)] cursor-pointer rounded-md border border-transparent px-1.5 py-0.5 text-left transition-colors hover:border-bea-border hover:bg-bea-surface-subtle"
          >
            <div className="flex items-start justify-between gap-1.5">
              <p className="min-w-0 flex-1 text-xs font-medium leading-relaxed whitespace-pre-wrap break-words text-bea-text-strong">
                {trimmed}
              </p>
              <Pencil
                className="mt-0.5 size-3 shrink-0 text-bea-text-secondary opacity-0 transition-opacity group-hover/exp:opacity-100 group-focus-visible/exp:opacity-100"
                aria-hidden="true"
              />
            </div>
          </button>
        ) : (
          <p className="text-xs font-medium leading-relaxed whitespace-pre-wrap break-words text-bea-text-strong">
            {trimmed || (
              <span className="font-normal italic text-bea-text-secondary">
                No expected answer specified
              </span>
            )}
          </p>
        )}
      </div>

      {/* Bottom Zone: AI Review (System verdict on subtle tinted surface with semantic left stripe) */}
      {showReviewSection && (
        <div
          className={`space-y-1.5 border-t border-bea-border border-l-[3px] bg-bea-surface-subtle p-3 ${stripeClass} ${
            isStaleResult ? "opacity-70" : ""
          }`}
        >
          <div className="flex min-h-[20px] items-center justify-between gap-2">
            <div className="inline-flex min-w-0 items-center gap-1.5 text-xs font-semibold text-bea-text-secondary">
              <Scale className="size-3.5 shrink-0" aria-hidden="true" />
              <span>AI Review</span>
            </div>

            {hasEvaluatedStatus && (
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
            )}
          </div>

          {review?.notes && (
            <div className="text-[11px] leading-relaxed break-words text-bea-text-secondary">
              {review.notes}
            </div>
          )}

          {isStaleResult && (
            <div className="text-[11px] font-medium text-solar-orange">
              Run tests to refresh review
            </div>
          )}
        </div>
      )}
    </aside>
  );
});
