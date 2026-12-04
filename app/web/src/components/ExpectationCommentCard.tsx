"use client";

import React, { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Loader2,
  MessageSquareText,
  Save,
  ShieldCheck,
} from "lucide-react";
import {
  areTurnAssertionsEqual,
  countActiveAssertions,
  normalizeTurnAssertions,
} from "@/lib/draftCases";
import type { EvalReview, EvalTurnAssertions } from "@/lib/types";

export interface ExpectationCommentCardProps {
  turnNumber: number;
  expectation: string;
  originalExpectation?: string;
  assertions?: EvalTurnAssertions;
  originalAssertions?: EvalTurnAssertions;
  editable?: boolean;
  expanded: boolean;
  onToggleExpand: () => void;
  onChangeExpectation?: (value: string) => void;
  onChangeAssertions?: (next: EvalTurnAssertions) => void;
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

function parseToolsCsv(raw: string): string[] {
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function arraysEqual(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

export const ExpectationCommentCard = React.memo(function ExpectationCommentCard({
  turnNumber,
  expectation,
  originalExpectation,
  assertions,
  originalAssertions,
  editable = true,
  expanded,
  onToggleExpand,
  onChangeExpectation,
  onChangeAssertions,
  onSaveExpectation,
  saving = false,
  saveError = null,
  review,
  placeholder = "Describe expected answer facts, required tool calls, sources, or behavior...",
}: ExpectationCommentCardProps) {
  const [assertionsOpen, setAssertionsOpen] = useState(false);

  const normalizedAssertions = useMemo(
    () => normalizeTurnAssertions(assertions),
    [assertions]
  );
  const activeAssertionsCount = useMemo(
    () => countActiveAssertions(normalizedAssertions),
    [normalizedAssertions]
  );

  const [reqToolsText, setReqToolsText] = useState(() =>
    (normalizedAssertions.required_tools || []).join(", ")
  );
  const [forbToolsText, setForbToolsText] = useState(() =>
    (normalizedAssertions.forbidden_tools || []).join(", ")
  );

  useEffect(() => {
    const extReq = normalizedAssertions.required_tools || [];
    setReqToolsText((prev) =>
      arraysEqual(parseToolsCsv(prev), extReq) ? prev : extReq.join(", ")
    );
    const extForb = normalizedAssertions.forbidden_tools || [];
    setForbToolsText((prev) =>
      arraysEqual(parseToolsCsv(prev), extForb) ? prev : extForb.join(", ")
    );
  }, [normalizedAssertions]);

  const trimmed = expectation.trim();
  const isMissing = trimmed.length === 0;
  const isExpectationDirty =
    originalExpectation !== undefined && expectation !== originalExpectation;
  const isAssertionsDirty =
    originalAssertions !== undefined &&
    !areTurnAssertionsEqual(normalizedAssertions, originalAssertions);
  const isDirty = isExpectationDirty || isAssertionsDirty;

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

  const emitAssertions = (patch: Partial<EvalTurnAssertions>) => {
    if (!onChangeAssertions) return;
    onChangeAssertions(
      normalizeTurnAssertions({
        ...normalizedAssertions,
        ...patch,
      })
    );
  };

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
            <div className="flex flex-wrap items-center gap-1.5">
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
              {activeAssertionsCount > 0 && (
                <span className="tag tag-neutral py-0 font-mono text-[10px]">
                  {activeAssertionsCount} checks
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
      </div>

      {/* Collapsible Deterministic Assertions */}
      {(editable || activeAssertionsCount > 0) && (
        <div className="rounded-lg border border-bea-border bg-bea-surface-subtle">
          <button
            type="button"
            onClick={() => setAssertionsOpen((v) => !v)}
            aria-expanded={assertionsOpen}
            className="flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-[11px] font-semibold text-bea-text-strong transition hover:bg-bea-card/60"
          >
            <span className="inline-flex items-center gap-1.5">
              <ShieldCheck
                className="size-3.5 shrink-0 text-bea-teal"
                aria-hidden="true"
              />
              <span>Assertions</span>
              {activeAssertionsCount > 0 && (
                <span className="tag tag-neutral py-0 font-mono text-[10px]">
                  {activeAssertionsCount}
                </span>
              )}
            </span>
            {assertionsOpen ? (
              <ChevronUp
                className="size-3.5 shrink-0 text-bea-text-secondary"
                aria-hidden="true"
              />
            ) : (
              <ChevronDown
                className="size-3.5 shrink-0 text-bea-text-secondary"
                aria-hidden="true"
              />
            )}
          </button>

          {assertionsOpen && (
            <div className="space-y-2 border-t border-bea-border/70 p-2.5 text-[11px]">
              <div>
                <label
                  htmlFor={`req-tools-turn-${turnNumber}`}
                  className="mb-1 block font-semibold text-bea-text-secondary"
                >
                  Required Tools (comma-separated)
                </label>
                <input
                  id={`req-tools-turn-${turnNumber}`}
                  type="text"
                  disabled={!editable || !onChangeAssertions || saving}
                  value={reqToolsText}
                  onChange={(e) => {
                    const nextRaw = e.target.value;
                    setReqToolsText(nextRaw);
                    emitAssertions({ required_tools: parseToolsCsv(nextRaw) });
                  }}
                  placeholder="render_html_preview, export_pptx"
                  className="input input-sm font-mono text-[11px]"
                />
              </div>

              <div>
                <label
                  htmlFor={`forb-tools-turn-${turnNumber}`}
                  className="mb-1 block font-semibold text-bea-text-secondary"
                >
                  Forbidden Tools (comma-separated)
                </label>
                <input
                  id={`forb-tools-turn-${turnNumber}`}
                  type="text"
                  disabled={!editable || !onChangeAssertions || saving}
                  value={forbToolsText}
                  onChange={(e) => {
                    const nextRaw = e.target.value;
                    setForbToolsText(nextRaw);
                    emitAssertions({ forbidden_tools: parseToolsCsv(nextRaw) });
                  }}
                  placeholder="delete_all"
                  className="input input-sm font-mono text-[11px]"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label
                    htmlFor={`min-slides-turn-${turnNumber}`}
                    className="mb-1 block font-semibold text-bea-text-secondary"
                  >
                    Min Slides
                  </label>
                  <input
                    id={`min-slides-turn-${turnNumber}`}
                    type="number"
                    min={0}
                    disabled={!editable || !onChangeAssertions || saving}
                    value={
                      typeof normalizedAssertions.min_slides === "number"
                        ? normalizedAssertions.min_slides
                        : ""
                    }
                    onChange={(e) => {
                      const raw = e.target.value.trim();
                      if (raw === "") {
                        emitAssertions({ min_slides: undefined });
                      } else {
                        const n = parseInt(raw, 10);
                        if (!Number.isNaN(n) && n >= 0) {
                          emitAssertions({ min_slides: n });
                        }
                      }
                    }}
                    placeholder="Optional"
                    className="input input-sm font-mono text-[11px]"
                  />
                </div>
                <div>
                  <label
                    htmlFor={`max-overlaps-turn-${turnNumber}`}
                    className="mb-1 block font-semibold text-bea-text-secondary"
                  >
                    Max Overlaps
                  </label>
                  <input
                    id={`max-overlaps-turn-${turnNumber}`}
                    type="number"
                    min={0}
                    disabled={!editable || !onChangeAssertions || saving}
                    value={
                      typeof normalizedAssertions.max_overlaps === "number"
                        ? normalizedAssertions.max_overlaps
                        : ""
                    }
                    onChange={(e) => {
                      const raw = e.target.value.trim();
                      if (raw === "") {
                        emitAssertions({ max_overlaps: undefined });
                      } else {
                        const n = parseInt(raw, 10);
                        if (!Number.isNaN(n) && n >= 0) {
                          emitAssertions({ max_overlaps: n });
                        }
                      }
                    }}
                    placeholder="0"
                    className="input input-sm font-mono text-[11px]"
                  />
                </div>
              </div>

              <div className="flex flex-col gap-1.5 pt-0.5">
                <label className="inline-flex cursor-pointer items-center gap-2 text-[11px] font-medium text-bea-text-strong">
                  <input
                    type="checkbox"
                    disabled={!editable || !onChangeAssertions || saving}
                    checked={Boolean(normalizedAssertions.require_html_preview)}
                    onChange={(e) =>
                      emitAssertions({ require_html_preview: e.target.checked })
                    }
                    className="checkbox"
                  />
                  <span>Require HTML Preview</span>
                </label>
                <label className="inline-flex cursor-pointer items-center gap-2 text-[11px] font-medium text-bea-text-strong">
                  <input
                    type="checkbox"
                    disabled={!editable || !onChangeAssertions || saving}
                    checked={Boolean(normalizedAssertions.require_pptx)}
                    onChange={(e) =>
                      emitAssertions({ require_pptx: e.target.checked })
                    }
                    className="checkbox"
                  />
                  <span>Require .pptx Output</span>
                </label>
              </div>
            </div>
          )}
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
            <span>
              {saving
                ? "Saving..."
                : isAssertionsDirty && isExpectationDirty
                ? "Save Changes"
                : isAssertionsDirty
                ? "Save Assertions"
                : "Save Expectation"}
            </span>
          </button>
        </div>
      )}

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
