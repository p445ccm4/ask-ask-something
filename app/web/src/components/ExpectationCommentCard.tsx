"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  Loader2,
  Pencil,
  X,
} from "lucide-react";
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
  const scoreLabel =
    typeof review?.score === "number" ? ` ${review.score}` : "";

  const isStaleResult = Boolean(
    expectationEdited && !isDirty && hasEvaluatedStatus
  );

  // Subtle left-margin card styling (visually secondary to the bright main canvas)
  const cardToneClass = isMissing
    ? "border-solar-orange/65 bg-solar-orange/[0.04]"
    : isDirty
    ? "border-solar-red/55 bg-bea-card"
    : isStaleResult
    ? "border-solar-orange/55 bg-solar-orange/[0.03]"
    : "border-bea-border-strong/80 bg-bea-surface-subtle/75";

  // Draft / Follow-up mode (no per-turn save button) shows textarea directly when editable;
  // Saved-case mode shows quiet comment text until clicked (or while dirty/missing/errored).
  const showTextarea =
    editable &&
    Boolean(onChangeExpectation) &&
    (!onSaveExpectation || editing || isDirty || isMissing || Boolean(saveError));

  return (
    <aside
      aria-label={`Turn ${turnNumber} Expected Answer`}
      className={`w-full space-y-2 rounded-lg border border-dotted p-2.5 text-xs ${cardToneClass}`}
    >
      {/* Compact Header */}
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            className={`size-2 shrink-0 rounded-full ${
              isMissing ? "bg-solar-orange" : getReviewDotClass(review?.status)
            }`}
          />
          <span className="truncate font-mono text-[11px] font-semibold text-bea-text-secondary">
            T{turnNumber} · Expected
          </span>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1">
          {isDirty && (
            <span className="rounded bg-solar-red/10 px-1.5 py-0 text-[10px] font-semibold text-solar-red">
              Unsaved
            </span>
          )}
          {isStaleResult && (
            <span
              title="Expected answer edited since the last test run — run tests again to refresh score"
              className="tag tag-warning py-0 text-[10px]"
            >
              Edited
            </span>
          )}
          {hasEvaluatedStatus ? (
            <span
              className={`tag py-0 text-[10px] ${getReviewTagClass(statusUpper)} ${
                isStaleResult ? "opacity-65" : ""
              }`}
            >
              {statusUpper}
              {scoreLabel}
            </span>
          ) : isMissing ? (
            <span className="tag tag-warning py-0 text-[10px]">Required</span>
          ) : null}
        </div>
      </div>

      {/* Expectation Body (click-to-edit on saved cases, inline textarea on drafts) */}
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
          className="group/exp block w-full cursor-pointer rounded border border-transparent p-1 text-left transition-colors hover:border-bea-border-strong/70 hover:bg-bea-card/80"
        >
          <div className="flex items-start justify-between gap-1.5">
            <p className="min-w-0 flex-1 text-xs leading-relaxed whitespace-pre-wrap break-words text-bea-text-primary">
              {trimmed}
            </p>
            <Pencil
              className="mt-0.5 size-3 shrink-0 text-bea-text-secondary opacity-0 transition-opacity group-hover/exp:opacity-100 group-focus-visible/exp:opacity-100"
              aria-hidden="true"
            />
          </div>
        </button>
      ) : (
        <p className="text-xs leading-relaxed whitespace-pre-wrap break-words text-bea-text-primary">
          {trimmed || (
            <span className="italic text-bea-text-secondary">
              No expected answer specified
            </span>
          )}
        </p>
      )}

      {/* AI Review kept on the left below expected answer (dimmed slightly when stale) */}
      {review?.notes && (
        <div
          className={`space-y-1 border-t border-dotted border-bea-border-strong/70 pt-2 text-[11px] leading-relaxed break-words text-bea-text-secondary ${
            isStaleResult ? "opacity-65" : ""
          }`}
        >
          <div className="flex items-center justify-between gap-1.5 text-[10px] font-bold tracking-wide uppercase">
            <span>AI Review</span>
            {isStaleResult && (
              <span className="font-semibold text-solar-orange normal-case">
                Edited · Run tests to update
              </span>
            )}
          </div>
          <div className="text-bea-text-primary">{review.notes}</div>
        </div>
      )}
    </aside>
  );
});
