import type { DraftCaseRecord } from "./draftCases.ts";
import type { StorageLike } from "./projectSelection.ts";
import type { EnvName, PlaygroundTurn } from "./types.ts";

export type EvalStatusFilterValue = "FAIL" | "PARTIAL" | "PASS" | "PENDING";
export type EvalTurnFilterValue = "ALL" | "MULTI" | "SINGLE";
export type EvalSortByValue = "ORDER" | "STATUS" | "ID";
export type EvalIterStatusFilterValue = "ALL" | "PASS" | "PARTIAL" | "FAIL";

export interface EvalDashboardPersistedState {
  draftCases: DraftCaseRecord[];
  statusFilters: EvalStatusFilterValue[];
  turnFilter: EvalTurnFilterValue;
  sortBy: EvalSortByValue;
  caseSearch: string;
  sidebarCollapsed: boolean;
  suiteRunCount: number;
  caseRunCount: number;
  iterStatusFilter: EvalIterStatusFilterValue;
  judgeSummaryExpanded: boolean;
}

export const DEFAULT_EVAL_DASHBOARD_STATE: EvalDashboardPersistedState = {
  draftCases: [],
  statusFilters: [],
  turnFilter: "ALL",
  sortBy: "ORDER",
  caseSearch: "",
  sidebarCollapsed: false,
  suiteRunCount: 1,
  caseRunCount: 1,
  iterStatusFilter: "ALL",
  judgeSummaryExpanded: false,
};

const EVAL_DASHBOARD_STORAGE_PREFIX = "ask-workbench:eval-dashboard:";
const WIDGET_OPEN_STORAGE_PREFIX = "ask-workbench:widget-open:";

const VALID_STATUS_FILTERS = new Set<EvalStatusFilterValue>([
  "FAIL",
  "PARTIAL",
  "PASS",
  "PENDING",
]);
const VALID_TURN_FILTERS = new Set<EvalTurnFilterValue>([
  "ALL",
  "MULTI",
  "SINGLE",
]);
const VALID_SORT_BY = new Set<EvalSortByValue>(["ORDER", "STATUS", "ID"]);
const VALID_ITER_STATUS = new Set<EvalIterStatusFilterValue>([
  "ALL",
  "PASS",
  "PARTIAL",
  "FAIL",
]);

function getDefaultSessionStorage(): StorageLike | null {
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

function clampRunCount(val: unknown): number {
  if (typeof val !== "number" || !Number.isFinite(val)) return 1;
  return Math.max(1, Math.min(1000, Math.round(val)));
}

export function getEvalDashboardStorageKey(
  projectId: string,
  env: EnvName | string,
  suiteId: string
): string {
  const pid = projectId.trim();
  const sid = suiteId.trim();
  const cleanEnv = env.trim().toLowerCase();
  if (!pid || !sid || !cleanEnv) return "";
  return `${EVAL_DASHBOARD_STORAGE_PREFIX}${encodeURIComponent(
    pid
  )}:${encodeURIComponent(cleanEnv)}:${encodeURIComponent(sid)}`;
}

export function sanitizeDraftCasesForStorage(
  drafts: readonly DraftCaseRecord[]
): DraftCaseRecord[] {
  const out: DraftCaseRecord[] = [];
  for (const raw of drafts) {
    if (!raw || typeof raw !== "object") continue;
    if (typeof raw.draftId !== "string" || !raw.draftId.trim()) continue;
    const rawTurns = Array.isArray(raw.turns) ? raw.turns : [];
    const cleanTurns: PlaygroundTurn[] = rawTurns
      .filter((t): t is PlaygroundTurn => Boolean(t && typeof t === "object"))
      .map((t, idx) => ({
        ...t,
        turn: typeof t.turn === "number" && t.turn >= 1 ? t.turn : idx + 1,
        question: typeof t.question === "string" ? t.question : "",
        streaming: false,
      }));
    out.push({
      draftId: raw.draftId.trim(),
      sourceCaseId:
        typeof raw.sourceCaseId === "string" ? raw.sourceCaseId : null,
      turns: cleanTurns,
      draftExpectations:
        raw.draftExpectations && typeof raw.draftExpectations === "object"
          ? { ...raw.draftExpectations }
          : {},
      expandedTurns:
        raw.expandedTurns && typeof raw.expandedTurns === "object"
          ? { ...raw.expandedTurns }
          : {},
      pendingAttachments: Array.isArray(raw.pendingAttachments)
        ? [...raw.pendingAttachments]
        : [],
      sessionId: typeof raw.sessionId === "string" ? raw.sessionId : null,
      userId: typeof raw.userId === "string" ? raw.userId : null,
      streaming: false,
      judging: false,
      error: typeof raw.error === "string" ? raw.error : null,
      review: raw.review && typeof raw.review === "object" ? raw.review : null,
      createdAt:
        typeof raw.createdAt === "number" && Number.isFinite(raw.createdAt)
          ? raw.createdAt
          : Date.now(),
    });
  }
  return out;
}

function isDefaultDashboardState(state: EvalDashboardPersistedState): boolean {
  return (
    state.draftCases.length === 0 &&
    state.statusFilters.length === 0 &&
    state.turnFilter === "ALL" &&
    state.sortBy === "ORDER" &&
    state.caseSearch === "" &&
    state.sidebarCollapsed === false &&
    state.suiteRunCount === 1 &&
    state.caseRunCount === 1 &&
    state.iterStatusFilter === "ALL" &&
    state.judgeSummaryExpanded === false
  );
}

export function readEvalDashboardState(
  storageKey: string,
  storage: StorageLike | null = getDefaultSessionStorage()
): EvalDashboardPersistedState {
  if (!storageKey || !storage) {
    return { ...DEFAULT_EVAL_DASHBOARD_STATE };
  }
  try {
    const raw = storage.getItem(storageKey);
    if (!raw) return { ...DEFAULT_EVAL_DASHBOARD_STATE };
    const parsed = JSON.parse(raw) as Partial<EvalDashboardPersistedState>;
    if (!parsed || typeof parsed !== "object") {
      return { ...DEFAULT_EVAL_DASHBOARD_STATE };
    }

    const statusFilters = Array.isArray(parsed.statusFilters)
      ? Array.from(
          new Set(
            parsed.statusFilters.filter(
              (s): s is EvalStatusFilterValue =>
                typeof s === "string" &&
                VALID_STATUS_FILTERS.has(s as EvalStatusFilterValue)
            )
          )
        )
      : [];

    return {
      draftCases: Array.isArray(parsed.draftCases)
        ? sanitizeDraftCasesForStorage(parsed.draftCases)
        : [],
      statusFilters:
        statusFilters.length >= VALID_STATUS_FILTERS.size ? [] : statusFilters,
      turnFilter:
        typeof parsed.turnFilter === "string" &&
        VALID_TURN_FILTERS.has(parsed.turnFilter as EvalTurnFilterValue)
          ? (parsed.turnFilter as EvalTurnFilterValue)
          : "ALL",
      sortBy:
        typeof parsed.sortBy === "string" &&
        VALID_SORT_BY.has(parsed.sortBy as EvalSortByValue)
          ? (parsed.sortBy as EvalSortByValue)
          : "ORDER",
      caseSearch: typeof parsed.caseSearch === "string" ? parsed.caseSearch : "",
      sidebarCollapsed: parsed.sidebarCollapsed === true,
      suiteRunCount: clampRunCount(parsed.suiteRunCount),
      caseRunCount: clampRunCount(parsed.caseRunCount),
      iterStatusFilter:
        typeof parsed.iterStatusFilter === "string" &&
        VALID_ITER_STATUS.has(
          parsed.iterStatusFilter as EvalIterStatusFilterValue
        )
          ? (parsed.iterStatusFilter as EvalIterStatusFilterValue)
          : "ALL",
      judgeSummaryExpanded: parsed.judgeSummaryExpanded === true,
    };
  } catch {
    return { ...DEFAULT_EVAL_DASHBOARD_STATE };
  }
}

export function writeEvalDashboardState(
  storageKey: string,
  state: EvalDashboardPersistedState,
  storage: StorageLike | null = getDefaultSessionStorage()
): void {
  if (!storageKey || !storage) return;
  try {
    const normalized: EvalDashboardPersistedState = {
      ...state,
      draftCases: sanitizeDraftCasesForStorage(state.draftCases),
      suiteRunCount: clampRunCount(state.suiteRunCount),
      caseRunCount: clampRunCount(state.caseRunCount),
    };
    if (isDefaultDashboardState(normalized)) {
      storage.removeItem(storageKey);
      return;
    }
    storage.setItem(storageKey, JSON.stringify(normalized));
  } catch {
    // Ignore storage quota or security errors
  }
}

export function getWidgetOpenStorageKey(projectId: string): string {
  const pid = projectId.trim();
  return pid ? `${WIDGET_OPEN_STORAGE_PREFIX}${encodeURIComponent(pid)}` : "";
}

export function readStoredWidgetOpen(
  projectId: string,
  storage: StorageLike | null = getDefaultSessionStorage()
): boolean {
  const key = getWidgetOpenStorageKey(projectId);
  if (!key || !storage) return false;
  try {
    return storage.getItem(key) === "true";
  } catch {
    return false;
  }
}

export function writeStoredWidgetOpen(
  projectId: string,
  open: boolean,
  storage: StorageLike | null = getDefaultSessionStorage()
): void {
  const key = getWidgetOpenStorageKey(projectId);
  if (!key || !storage) return;
  try {
    if (open) {
      storage.setItem(key, "true");
    } else {
      storage.removeItem(key);
    }
  } catch {
    // Ignore storage quota or security errors
  }
}
