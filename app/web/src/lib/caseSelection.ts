export interface VisibleSelectionState {
  totalVisible: number;
  selectedVisibleCount: number;
  selectedTotalCount: number;
  allVisibleSelected: boolean;
  someVisibleSelected: boolean;
}

export function toggleCaseSelection(
  selected: ReadonlySet<string>,
  caseId: string
): Set<string> {
  const id = caseId.trim();
  if (!id) return new Set(selected);
  const next = new Set(selected);
  if (next.has(id)) {
    next.delete(id);
  } else {
    next.add(id);
  }
  return next;
}

export function getVisibleSelectionState(
  visibleCaseIds: readonly string[],
  selected: ReadonlySet<string>
): VisibleSelectionState {
  const totalVisible = visibleCaseIds.length;
  let selectedVisibleCount = 0;
  for (const id of visibleCaseIds) {
    if (selected.has(id)) {
      selectedVisibleCount += 1;
    }
  }
  const allVisibleSelected =
    totalVisible > 0 && selectedVisibleCount === totalVisible;
  const someVisibleSelected =
    selectedVisibleCount > 0 && selectedVisibleCount < totalVisible;
  return {
    totalVisible,
    selectedVisibleCount,
    selectedTotalCount: selected.size,
    allVisibleSelected,
    someVisibleSelected,
  };
}

export function toggleSelectAllVisible(
  visibleCaseIds: readonly string[],
  selected: ReadonlySet<string>
): Set<string> {
  if (visibleCaseIds.length === 0) {
    return new Set(selected);
  }
  const { allVisibleSelected } = getVisibleSelectionState(
    visibleCaseIds,
    selected
  );
  const next = new Set(selected);
  if (allVisibleSelected) {
    for (const id of visibleCaseIds) {
      next.delete(id);
    }
  } else {
    for (const id of visibleCaseIds) {
      if (id) next.add(id);
    }
  }
  return next;
}

export function pruneSelectionToKnownIds(
  selected: Set<string>,
  knownIds: Iterable<string>
): Set<string> {
  if (selected.size === 0) return selected;
  const allowed = new Set(knownIds);
  let changed = false;
  const next = new Set<string>();
  for (const id of selected) {
    if (allowed.has(id)) {
      next.add(id);
    } else {
      changed = true;
    }
  }
  return changed ? next : selected;
}

export function orderSelectedCaseIds(
  selected: ReadonlySet<string>,
  orderedCases: ReadonlyArray<{ id: string }>
): string[] {
  if (selected.size === 0) return [];
  const ordered: string[] = [];
  const seen = new Set<string>();
  for (const item of orderedCases) {
    if (selected.has(item.id) && !seen.has(item.id)) {
      ordered.push(item.id);
      seen.add(item.id);
    }
  }
  for (const id of selected) {
    if (!seen.has(id)) {
      ordered.push(id);
      seen.add(id);
    }
  }
  return ordered;
}

export function dedupeCaseIds(caseIds: readonly string[]): string[] {
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const raw of caseIds) {
    const id = String(raw || "").trim();
    if (id && !seen.has(id)) {
      seen.add(id);
      cleaned.push(id);
    }
  }
  return cleaned;
}

export function parseCaseIdsFilter(
  raw: string | readonly string[] | null | undefined
): string[] {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return dedupeCaseIds(raw);
  }
  const text = String(raw).trim();
  if (!text) return [];
  if (text.startsWith("[")) {
    try {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed)) {
        return dedupeCaseIds(parsed.map((item) => String(item ?? "")));
      }
    } catch {
      // Fall back to comma splitting below.
    }
  }
  return dedupeCaseIds(text.split(","));
}

export function serializeCaseIdsFilter(
  raw: string | readonly string[] | null | undefined
): string {
  const items = parseCaseIdsFilter(raw);
  if (items.length === 0) return "";
  if (items.some((cid) => cid.includes(",") || cid.startsWith("["))) {
    return JSON.stringify(items);
  }
  return items.join(",");
}

export function formatCaseIdsFilterDisplay(
  raw: string | readonly string[] | null | undefined
): string {
  return parseCaseIdsFilter(raw).join(", ");
}

export function formatCaseIdsParam(caseIds: readonly string[]): string {
  return dedupeCaseIds(caseIds).join(",");
}
