export interface ComputeCaseScoreDisplayInput {
  normalizedScore: number | null | undefined;
  turnCount?: number | null;
  turnScores?: Array<number | null | undefined>;
  isMultiRunMean?: boolean;
}

export function formatScoreUnit(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  if (Number.isInteger(rounded)) {
    return rounded.toFixed(1);
  }
  return String(rounded);
}

export function formatCaseTotalScoreLabel({
  normalizedScore,
  turnCount,
  turnScores,
  isMultiRunMean = false,
}: ComputeCaseScoreDisplayInput): string | null {
  if (typeof normalizedScore !== "number" || Number.isNaN(normalizedScore)) {
    return null;
  }

  const resolvedTurnCount =
    typeof turnCount === "number" && turnCount > 0 ? turnCount : 0;

  if (
    !isMultiRunMean &&
    turnScores &&
    turnScores.length > 0 &&
    (resolvedTurnCount === 0 || turnScores.length === resolvedTurnCount) &&
    turnScores.every((s): s is number => typeof s === "number" && !Number.isNaN(s))
  ) {
    const earned = turnScores.reduce((acc, s) => acc + s, 0);
    return `${formatScoreUnit(earned)}/${formatScoreUnit(turnScores.length)}`;
  }

  if (resolvedTurnCount > 0) {
    const earned = normalizedScore * resolvedTurnCount;
    return `${formatScoreUnit(earned)}/${formatScoreUnit(resolvedTurnCount)}`;
  }

  return `${formatScoreUnit(normalizedScore)}/1.0`;
}
