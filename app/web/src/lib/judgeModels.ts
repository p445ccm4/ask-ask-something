import type { ModelOption } from "../../../vendor/antigravity-workbench/ui/src/types";

export const DEFAULT_JUDGE_MODEL_ID = "gemini-2.5-flash";

/**
 * Derives concrete Judge Model `<select>` options from the workbench's shared
 * `availableModels` list (whose fallback is `DEFAULT_MODEL_OPTIONS`), stripping
 * the empty `"Auto"` agent option and preserving any non-matching saved model ID.
 */
export function resolveJudgeModelOptions(
  availableModels: readonly ModelOption[],
  currentModel?: string | null
): ModelOption[] {
  const options: ModelOption[] = [];
  const seen = new Set<string>();

  for (const item of availableModels) {
    const id = (item?.id || "").trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    options.push({
      id,
      label: (item.label || "").trim() || id,
    });
  }

  const current = (currentModel || "").trim();
  if (current && !seen.has(current)) {
    options.push({ id: current, label: current });
  }

  return options;
}
