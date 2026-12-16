import {
  normalizeThemePreference,
  type ThemePreference,
} from "./theme.ts";

export const DEFAULT_EVAL_CONCURRENCY = 50;
export const MIN_EVAL_CONCURRENCY = 1;
export const MAX_EVAL_CONCURRENCY = 200;
export const CONCURRENCY_PRESETS = [10, 25, 50, 100] as const;
export const DEFAULT_THEME: ThemePreference = "system";

export interface AppSettingsData {
  eval_concurrency: number;
  theme: ThemePreference;
}

export interface ConcurrencyParseResult {
  valid: boolean;
  value: number | null;
  error: string | null;
}

export function parseConcurrencyInput(
  raw: string | number
): ConcurrencyParseResult {
  if (typeof raw === "number") {
    if (!Number.isInteger(raw)) {
      return {
        valid: false,
        value: null,
        error: `Concurrency must be a whole number between ${MIN_EVAL_CONCURRENCY} and ${MAX_EVAL_CONCURRENCY}.`,
      };
    }
    if (raw < MIN_EVAL_CONCURRENCY || raw > MAX_EVAL_CONCURRENCY) {
      return {
        valid: false,
        value: null,
        error: `Concurrency must be between ${MIN_EVAL_CONCURRENCY} and ${MAX_EVAL_CONCURRENCY}.`,
      };
    }
    return { valid: true, value: raw, error: null };
  }

  const trimmed = String(raw ?? "").trim();
  if (!trimmed || !/^\d+$/.test(trimmed)) {
    return {
      valid: false,
      value: null,
      error: `Enter a whole number between ${MIN_EVAL_CONCURRENCY} and ${MAX_EVAL_CONCURRENCY}.`,
    };
  }
  const num = Number.parseInt(trimmed, 10);
  if (num < MIN_EVAL_CONCURRENCY || num > MAX_EVAL_CONCURRENCY) {
    return {
      valid: false,
      value: null,
      error: `Concurrency must be between ${MIN_EVAL_CONCURRENCY} and ${MAX_EVAL_CONCURRENCY}.`,
    };
  }
  return { valid: true, value: num, error: null };
}

export function normalizeEvalConcurrency(
  raw: unknown,
  fallback: number = DEFAULT_EVAL_CONCURRENCY
): number {
  if (
    typeof raw === "number" &&
    Number.isInteger(raw) &&
    raw >= MIN_EVAL_CONCURRENCY &&
    raw <= MAX_EVAL_CONCURRENCY
  ) {
    return raw;
  }
  return fallback;
}

export function normalizeAppSettings(raw: unknown): AppSettingsData {
  const obj =
    raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    eval_concurrency: normalizeEvalConcurrency(obj.eval_concurrency),
    theme: normalizeThemePreference(
      typeof obj.theme === "string" ? obj.theme : undefined
    ),
  };
}
