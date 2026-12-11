"use client";

import React from "react";
import { Check, Circle, Loader2, Scale } from "lucide-react";
import { LiveElapsedTimer } from "@/components/LiveElapsedTimer";
import type { EvalCaseProgress, EvalTurnResult } from "@/lib/types";

export interface LiveCaseStageStepperProps {
  progress: EvalCaseProgress;
  turns: readonly EvalTurnResult[];
  totalTurns: number;
  sidebarCollapsed?: boolean;
}

type StepStatus = "done" | "active" | "pending";

function getStepTone(status: StepStatus): {
  trackClass: string;
  textClass: string;
} {
  if (status === "done") {
    return {
      trackClass: "border-bea-emerald",
      textClass: "text-bea-teal",
    };
  }
  if (status === "active") {
    return {
      trackClass: "border-solar-orange",
      textClass: "text-bea-text-strong font-semibold",
    };
  }
  return {
    trackClass: "border-bea-border",
    textClass: "text-bea-text-secondary",
  };
}

function renderStageSummaryText(progress: EvalCaseProgress): string {
  const stage = (progress.stage || "").toLowerCase();
  if (stage === "creating_session") return "Creating session...";
  if (stage === "running_turn") {
    const cur = progress.current_turn || 1;
    const total = progress.total_turns || 1;
    return `Executing Turn ${cur} of ${total}`;
  }
  if (stage === "inspecting_artifacts") return "Inspecting session & artifacts...";
  if (stage === "judging") return "Finalizing AI reviews...";
  return "Starting case...";
}

export const LiveCaseStageStepper = React.memo(function LiveCaseStageStepper({
  progress,
  turns,
  totalTurns,
  sidebarCollapsed = false,
}: LiveCaseStageStepperProps) {
  const stage = (progress.stage || "").toLowerCase();
  const safeTotalTurns = Math.max(1, progress.total_turns || totalTurns || 1);
  const currentTurn = Math.max(0, progress.current_turn || 0);

  const pastSetup =
    stage === "running_turn" ||
    stage === "inspecting_artifacts" ||
    stage === "judging";
  const setupStatus: StepStatus = pastSetup ? "done" : "active";

  const pastTurns = stage === "inspecting_artifacts" || stage === "judging";
  const inspectStatus: StepStatus =
    stage === "judging"
      ? "done"
      : stage === "inspecting_artifacts"
      ? "active"
      : "pending";
  const finalizeStatus: StepStatus = stage === "judging" ? "active" : "pending";

  const turnByNum = new Map<number, EvalTurnResult>();
  for (const t of turns) {
    turnByNum.set(t.turn, t);
  }

  const reviewingCount = turns.filter((t) => Boolean(t.reviewing)).length;

  return (
    <div
      role="status"
      aria-live="polite"
      className={`ag-animate-step-enter shrink-0 border-b border-bea-border bg-bea-surface-subtle/75 py-2 transition-[padding] duration-200 ease-out motion-reduce:transition-none ${
        sidebarCollapsed ? "pr-4 pl-12" : "px-4"
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        {/* Horizontal underline step track (non-clickable passive progress, no pill boxes) */}
        <ol
          aria-label="Case execution stages"
          className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1.5"
        >
          {/* Setup */}
          {(() => {
            const { trackClass, textClass } = getStepTone(setupStatus);
            return (
              <li
                className={`inline-flex items-center gap-1.5 border-b-2 pb-1 text-xs leading-none ${trackClass} ${textClass}`}
              >
                {setupStatus === "done" ? (
                  <Check
                    className="size-3.5 shrink-0 text-bea-emerald"
                    aria-hidden="true"
                  />
                ) : (
                  <Loader2
                    className="size-3.5 shrink-0 animate-spin text-solar-orange motion-reduce:animate-none"
                    aria-hidden="true"
                  />
                )}
                <span>Setup</span>
              </li>
            );
          })()}

          {/* Turn 1 .. N */}
          {Array.from({ length: safeTotalTurns }, (_, i) => {
            const tNum = i + 1;
            const tr = turnByNum.get(tNum);
            const tStatus: StepStatus = pastTurns
              ? "done"
              : stage === "running_turn"
              ? tNum < currentTurn
                ? "done"
                : tNum === currentTurn
                ? "active"
                : "pending"
              : "pending";
            const { trackClass, textClass } = getStepTone(tStatus);
            const revStatus = (tr?.eval_review?.status || "").toUpperCase();
            const isReviewed =
              revStatus === "PASS" ||
              revStatus === "PARTIAL" ||
              revStatus === "FAIL";
            const isReviewing = Boolean(tr?.reviewing) && !isReviewed;

            return (
              <li
                key={tNum}
                className={`inline-flex items-center gap-1.5 border-b-2 pb-1 text-xs leading-none ${trackClass} ${textClass}`}
              >
                {tStatus === "done" ? (
                  <Check
                    className="size-3.5 shrink-0 text-bea-emerald"
                    aria-hidden="true"
                  />
                ) : tStatus === "active" ? (
                  <Loader2
                    className="size-3.5 shrink-0 animate-spin text-solar-orange motion-reduce:animate-none"
                    aria-hidden="true"
                  />
                ) : (
                  <Circle
                    className="size-3 shrink-0 text-bea-border-strong"
                    aria-hidden="true"
                  />
                )}
                <span className="tabular-nums">Turn {tNum}</span>
                {isReviewing && (
                  <span
                    title={`AI reviewing Turn ${tNum}`}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-solar-orange"
                  >
                    <Scale className="size-3 shrink-0" aria-hidden="true" />
                    <span>Reviewing</span>
                  </span>
                )}
                {!isReviewing && isReviewed && (
                  <span
                    title={`Turn ${tNum} AI review: ${revStatus}`}
                    className={`font-mono text-[11px] font-semibold ${
                      revStatus === "PASS"
                        ? "text-bea-teal"
                        : revStatus === "PARTIAL"
                        ? "text-solar-orange"
                        : "text-solar-red"
                    }`}
                  >
                    {revStatus === "PASS"
                      ? "Pass"
                      : revStatus === "PARTIAL"
                      ? "Partial"
                      : "Fail"}
                  </span>
                )}
              </li>
            );
          })}

          {/* Inspect */}
          {(() => {
            const { trackClass, textClass } = getStepTone(inspectStatus);
            return (
              <li
                className={`inline-flex items-center gap-1.5 border-b-2 pb-1 text-xs leading-none ${trackClass} ${textClass}`}
              >
                {inspectStatus === "done" ? (
                  <Check
                    className="size-3.5 shrink-0 text-bea-emerald"
                    aria-hidden="true"
                  />
                ) : inspectStatus === "active" ? (
                  <Loader2
                    className="size-3.5 shrink-0 animate-spin text-solar-orange motion-reduce:animate-none"
                    aria-hidden="true"
                  />
                ) : (
                  <Circle
                    className="size-3 shrink-0 text-bea-border-strong"
                    aria-hidden="true"
                  />
                )}
                <span>Inspect</span>
              </li>
            );
          })()}

          {/* Finalize / Judge */}
          {(() => {
            const { trackClass, textClass } = getStepTone(finalizeStatus);
            return (
              <li
                className={`inline-flex items-center gap-1.5 border-b-2 pb-1 text-xs leading-none ${trackClass} ${textClass}`}
              >
                {finalizeStatus === "active" ? (
                  <Loader2
                    className="size-3.5 shrink-0 animate-spin text-solar-orange motion-reduce:animate-none"
                    aria-hidden="true"
                  />
                ) : (
                  <Circle
                    className="size-3 shrink-0 text-bea-border-strong"
                    aria-hidden="true"
                  />
                )}
                <span>Judge</span>
              </li>
            );
          })()}
        </ol>

        {/* Right summary: borderless status text + elapsed timer */}
        <div className="flex shrink-0 items-center gap-3 text-xs text-bea-text-secondary">
          {reviewingCount > 0 && stage !== "judging" && (
            <span className="inline-flex items-center gap-1 font-medium text-solar-orange">
              <Loader2
                className="size-3 shrink-0 animate-spin motion-reduce:animate-none"
                aria-hidden="true"
              />
              <span>
                {reviewingCount} {reviewingCount === 1 ? "turn" : "turns"} reviewing
              </span>
            </span>
          )}
          <span className="font-medium text-bea-text-primary">
            {renderStageSummaryText(progress)}
          </span>
          <LiveElapsedTimer
            startedAt={progress.started_at}
            active
            className="font-mono text-xs font-semibold text-bea-text-strong tabular-nums"
          />
        </div>
      </div>
    </div>
  );
});
