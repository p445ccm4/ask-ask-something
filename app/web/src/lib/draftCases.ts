import type {
  EvalAttachment,
  EvalCaseSummary,
  EvalReview,
  EvalTurnAssertions,
  PlaygroundTurn,
} from "./types.ts";

export interface DraftCaseRecord {
  draftId: string;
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
 * Normalize deterministic assertions so empty/undefined fields are omitted cleanly.
 */
export function normalizeTurnAssertions(
  raw?: EvalTurnAssertions | null
): EvalTurnAssertions {
  if (!raw) return {};
  const out: EvalTurnAssertions = {};
  if (Array.isArray(raw.required_tools)) {
    const req = raw.required_tools.map((s) => s.trim()).filter(Boolean);
    if (req.length > 0) out.required_tools = req;
  }
  if (Array.isArray(raw.forbidden_tools)) {
    const forb = raw.forbidden_tools.map((s) => s.trim()).filter(Boolean);
    if (forb.length > 0) out.forbidden_tools = forb;
  }
  if (raw.require_html_preview) out.require_html_preview = true;
  if (raw.require_pptx) out.require_pptx = true;
  if (typeof raw.min_slides === "number" && Number.isFinite(raw.min_slides) && raw.min_slides >= 0) {
    out.min_slides = Math.trunc(raw.min_slides);
  }
  if (typeof raw.max_overlaps === "number" && Number.isFinite(raw.max_overlaps) && raw.max_overlaps >= 0) {
    out.max_overlaps = Math.trunc(raw.max_overlaps);
  }
  return out;
}

/**
 * Count how many active deterministic assertion constraints are configured.
 */
export function countActiveAssertions(raw?: EvalTurnAssertions | null): number {
  const n = normalizeTurnAssertions(raw);
  let count = 0;
  if (n.required_tools && n.required_tools.length > 0) count += 1;
  if (n.forbidden_tools && n.forbidden_tools.length > 0) count += 1;
  if (n.require_html_preview) count += 1;
  if (n.require_pptx) count += 1;
  if (typeof n.min_slides === "number") count += 1;
  if (typeof n.max_overlaps === "number") count += 1;
  return count;
}

/**
 * Compare two EvalTurnAssertions objects after normalization.
 */
export function areTurnAssertionsEqual(
  a?: EvalTurnAssertions | null,
  b?: EvalTurnAssertions | null
): boolean {
  const na = normalizeTurnAssertions(a);
  const nb = normalizeTurnAssertions(b);
  const arrEq = (x?: string[], y?: string[]) => {
    const lx = x || [];
    const ly = y || [];
    return lx.length === ly.length && lx.every((v, i) => v === ly[i]);
  };
  return (
    arrEq(na.required_tools, nb.required_tools) &&
    arrEq(na.forbidden_tools, nb.forbidden_tools) &&
    Boolean(na.require_html_preview) === Boolean(nb.require_html_preview) &&
    Boolean(na.require_pptx) === Boolean(nb.require_pptx) &&
    na.min_slides === nb.min_slides &&
    na.max_overlaps === nb.max_overlaps
  );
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
 * against draftId, tags, turn questions, expectations, or judge comment).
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
    if (d.review?.comment && d.review.comment.toLowerCase().includes(q)) return true;
    return d.turns.some(
      (t) =>
        (t.question || "").toLowerCase().includes(q) ||
        (d.draftExpectations[t.turn] ?? t.expected ?? "").toLowerCase().includes(q)
    );
  });
}

/**
 * Merge a draft's turns with its in-progress expectation & assertion edits
 * for `/playground/judge` or `/playground/promote` API calls.
 */
export function mergeDraftTurnsForApi(
  draft: Pick<DraftCaseRecord, "turns" | "draftExpectations">
): Array<{
  turn: number;
  question: string;
  expected: string;
  attachments?: EvalAttachment[];
  assertions?: EvalTurnAssertions;
  raw_response?: PlaygroundTurn["raw_response"];
  eval_review?: PlaygroundTurn["eval_review"];
}> {
  return draft.turns.map((t) => {
    const normAssertions = normalizeTurnAssertions(t.assertions);
    return {
      turn: t.turn,
      question: t.question,
      expected: (draft.draftExpectations[t.turn] ?? t.expected ?? "").trim(),
      ...(t.attachments && t.attachments.length > 0
        ? { attachments: t.attachments }
        : {}),
      ...(Object.keys(normAssertions).length > 0
        ? { assertions: normAssertions }
        : {}),
      raw_response: t.raw_response,
      eval_review: t.eval_review,
    };
  });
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
