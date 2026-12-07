const EVAL_ACTOR_STORAGE_KEY = "ask-eval:actor-name";

export function readEvalActorName(): string {
  if (typeof window === "undefined") return "";
  try {
    return window.localStorage.getItem(EVAL_ACTOR_STORAGE_KEY) || "";
  } catch {
    return "";
  }
}

export function writeEvalActorName(name: string): void {
  if (typeof window === "undefined") return;
  try {
    const trimmed = name.trim();
    if (trimmed) {
      window.localStorage.setItem(EVAL_ACTOR_STORAGE_KEY, trimmed);
    } else {
      window.localStorage.removeItem(EVAL_ACTOR_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
}
