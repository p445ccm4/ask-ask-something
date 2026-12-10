import type {
  EvalAttachment,
  EvalCaseDetail,
  EvalCaseSummary,
  EvalReview,
  EvalTurnResult,
  PlaygroundTurn,
} from "./types.ts";

export interface DraftCaseRecord {
  draftId: string;
  sourceCaseId?: string | null;
  tags: string[];
  turns: PlaygroundTurn[];
  draftExpectations: Record<number, string>;
  expandedTurns: Record<number, boolean>;
  pendingAttachments: EvalAttachment[];
  sessionId: string | null;
  userId: string | null;
  streaming: boolean;
  judging: boolean;
  error: string | null;
  review: EvalReview | null;
  createdAt: number;
}

/**
 * Generate the next unique client-side temporary draft ID (e.g. `DRAFT-1`, `DRAFT-2`)
 * avoiding collisions with both existing unsaved drafts and saved SQLite case IDs.
 */
export function nextDraftCaseId(
  existingDrafts: readonly Pick<DraftCaseRecord, "draftId">[],
  savedCases: readonly Pick<EvalCaseSummary, "id">[] = []
): string {
  const taken = new Set<string>();
  for (const d of existingDrafts) {
    taken.add(d.draftId.trim().toUpperCase());
  }
  for (const c of savedCases) {
    taken.add(c.id.trim().toUpperCase());
  }
  let idx = 1;
  while (taken.has(`DRAFT-${idx}`)) {
    idx += 1;
  }
  return `DRAFT-${idx}`;
}

/**
 * Create a new empty unsaved draft case ready for live chat with the target agent.
 */
export function createDraftCase(
  existingDrafts: readonly Pick<DraftCaseRecord, "draftId">[],
  savedCases: readonly Pick<EvalCaseSummary, "id">[] = [],
  now = Date.now()
): DraftCaseRecord {
  return {
    draftId: nextDraftCaseId(existingDrafts, savedCases),
    sourceCaseId: null,
    tags: [],
    turns: [],
    draftExpectations: {},
    expandedTurns: {},
    pendingAttachments: [],
    sessionId: null,
    userId: null,
    streaming: false,
    judging: false,
    error: null,
    review: null,
    createdAt: now,
  };
}

/**
 * Fork an existing saved or snapshot case into an unsaved Playground draft
 * so users can freely CRUD turns/expectations and run AI Review without mutating DB.
 */
export function createDraftFromCase(
  caseDetail: Pick<EvalCaseDetail, "id" | "tags">,
  turns: readonly EvalTurnResult[],
  existingDrafts: readonly Pick<DraftCaseRecord, "draftId">[],
  savedCases: readonly Pick<EvalCaseSummary, "id">[] = [],
  now = Date.now()
): DraftCaseRecord {
  const draftExpectations: Record<number, string> = {};
  const expandedTurns: Record<number, boolean> = {};
  const clonedTurns: PlaygroundTurn[] = turns.map((t, idx) => {
    const turnNum = idx + 1;
    const exp = (
      t.expected ??
      [t.expected_answer, t.expected_behavior].filter(Boolean).join("\n\n")
    ).trim();
    draftExpectations[turnNum] = exp;
    expandedTurns[turnNum] = true;
    return {
      turn: turnNum,
      question: t.question || "",
      expected: exp,
      ...(t.attachments && t.attachments.length > 0
        ? { attachments: [...t.attachments] }
        : {}),
      raw_response: t.raw_response ? { ...t.raw_response } : undefined,
      eval_review: undefined,
    };
  });

  return {
    draftId: nextDraftCaseId(existingDrafts, savedCases),
    sourceCaseId: caseDetail.id,
    tags: [...(caseDetail.tags || [])],
    turns: clonedTurns,
    draftExpectations,
    expandedTurns,
    pendingAttachments: [],
    sessionId: null,
    userId: null,
    streaming: false,
    judging: false,
    error: null,
    review: null,
    createdAt: now,
  };
}

/**
 * True when a Playground turn has finished streaming with a valid agent response (no error).
 */
export function hasCompletedAgentResponse(
  turn: Pick<PlaygroundTurn, "streaming" | "error" | "raw_response">
): boolean {
  if (turn.streaming || turn.error) return false;
  if (!turn.raw_response) return false;
  if (turn.raw_response.error) return false;
  return true;
}

/**
 * Suggest the next available `PG-NNN` ID when promoting a draft case to SQLite.
 */
export function suggestPromoteCaseId(
  savedCases: readonly Pick<EvalCaseSummary, "id">[]
): string {
  let maxPg = 0;
  for (const c of savedCases) {
    const m = /^PG-(\d+)$/i.exec(c.id.trim());
    if (m) {
      const n = parseInt(m[1], 10);
      if (n > maxPg) maxPg = n;
    }
  }
  return `PG-${String(maxPg + 1).padStart(3, "0")}`;
}

/**
 * Count how many turns in a draft still lack a non-empty expectation.
 */
export function countDraftMissingExpectations(
  draft: Pick<DraftCaseRecord, "turns" | "draftExpectations">
): number {
  let missing = 0;
  for (const t of draft.turns) {
    const exp = (draft.draftExpectations[t.turn] ?? t.expected ?? "").trim();
    if (!exp) missing += 1;
  }
  return missing;
}

/**
 * Filter draft cases by the sidebar search query (case-insensitive substring match
 * against draftId, tags, turn questions, expectations, or judge notes).
 */
export function filterDraftCases(
  drafts: readonly DraftCaseRecord[],
  search: string
): DraftCaseRecord[] {
  const q = search.trim().toLowerCase();
  if (!q) return [...drafts];
  return drafts.filter((d) => {
    if (d.draftId.toLowerCase().includes(q)) return true;
    if (d.tags.some((tag) => tag.toLowerCase().includes(q))) return true;
    if (d.review?.notes && d.review.notes.toLowerCase().includes(q)) return true;
    return d.turns.some(
      (t) =>
        (t.question || "").toLowerCase().includes(q) ||
        (d.draftExpectations[t.turn] ?? t.expected ?? "").toLowerCase().includes(q)
    );
  });
}

/**
 * Merge a draft's turns with its in-progress expectation edits
 * for `/playground/judge` or `/playground/promote` API calls.
 */
export function mergeDraftTurnsForApi(
  draft: Pick<DraftCaseRecord, "turns" | "draftExpectations">
): Array<{
  turn: number;
  question: string;
  expected: string;
  attachments?: EvalAttachment[];
  raw_response?: PlaygroundTurn["raw_response"];
  eval_review?: PlaygroundTurn["eval_review"];
}> {
  return draft.turns.map((t) => ({
    turn: t.turn,
    question: t.question,
    expected: (draft.draftExpectations[t.turn] ?? t.expected ?? "").trim(),
    ...(t.attachments && t.attachments.length > 0
      ? { attachments: t.attachments }
      : {}),
    raw_response: t.raw_response,
    eval_review: t.eval_review,
  }));
}

/**
 * Remove a turn from a draft (by its `turn` number) and compact turn numbers
 * while keeping draftExpectations and expandedTurns aligned.
 */
export function removeTurnFromDraft(
  draft: DraftCaseRecord,
  turnNumberToRemove: number,
  startTurnNumber = 1
): DraftCaseRecord {
  const remaining = draft.turns.filter((t) => t.turn !== turnNumberToRemove);
  const nextExpectations: Record<number, string> = {};
  const nextExpanded: Record<number, boolean> = {};

  const renumberedTurns: PlaygroundTurn[] = remaining.map((t, idx) => {
    const oldNum = t.turn;
    const newNum = startTurnNumber + idx;
    if (oldNum in draft.draftExpectations) {
      nextExpectations[newNum] = draft.draftExpectations[oldNum];
    }
    if (oldNum in draft.expandedTurns) {
      nextExpanded[newNum] = draft.expandedTurns[oldNum];
    }
    return { ...t, turn: newNum };
  });

  return {
    ...draft,
    turns: renumberedTurns,
    draftExpectations: nextExpectations,
    expandedTurns: nextExpanded,
    review: null,
  };
}
