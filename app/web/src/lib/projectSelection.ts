export const ACTIVE_PROJECT_STORAGE_KEY = "ask-workbench-active-project";

export type ProjectEnvName = "sbx" | "dev" | "uat" | "prod";

export const VALID_PROJECT_ENVS: readonly ProjectEnvName[] = [
  "sbx",
  "dev",
  "uat",
  "prod",
];

export interface SimpleProject {
  id: string;
  name: string;
  active_env: ProjectEnvName;
  configured_envs: readonly ProjectEnvName[];
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function getDefaultStorage(): StorageLike | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readStoredProjectId(
  storage: StorageLike | null = getDefaultStorage()
): string {
  if (!storage) return "";
  try {
    return (storage.getItem(ACTIVE_PROJECT_STORAGE_KEY) || "").trim();
  } catch {
    return "";
  }
}

export function writeStoredProjectId(
  projectId: string,
  storage: StorageLike | null = getDefaultStorage()
): void {
  if (!storage) return;
  try {
    const trimmed = projectId.trim();
    if (trimmed) {
      storage.setItem(ACTIVE_PROJECT_STORAGE_KEY, trimmed);
    } else {
      storage.removeItem(ACTIVE_PROJECT_STORAGE_KEY);
    }
  } catch {
    // Ignore storage quota or security errors
  }
}

export function isValidProjectEnv(value: string): value is ProjectEnvName {
  return (VALID_PROJECT_ENVS as readonly string[]).includes(value);
}

export function getHomePickerHref(): string {
  return "/?pick=1";
}

export function getNewProjectHref(): string {
  return "/new";
}

export function parseRunIndexParam(
  raw: string | null | undefined
): number | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const n = Number(trimmed);
  return Number.isSafeInteger(n) && n >= 1 ? n : null;
}

export function getProjectHref(
  projectId: string,
  opts?: {
    env?: string | null;
    suiteId?: string | null;
    jobId?: string | null;
    caseId?: string | null;
    runIndex?: number | null;
  }
): string {
  const trimmed = projectId.trim();
  if (!trimmed) return "/";
  const base = `/projects/${encodeURIComponent(trimmed)}`;
  const params = new URLSearchParams();

  const rawEnv = (opts?.env || "").trim().toLowerCase();
  if (isValidProjectEnv(rawEnv)) {
    params.set("env", rawEnv);
  }
  const suiteId = (opts?.suiteId || "").trim();
  if (suiteId) {
    params.set("suite", suiteId);
  }
  const jobId = (opts?.jobId || "").trim();
  if (jobId) {
    params.set("job", jobId);
  }
  const caseId = (opts?.caseId || "").trim();
  if (caseId) {
    params.set("case", caseId);
    if (
      typeof opts?.runIndex === "number" &&
      Number.isInteger(opts.runIndex) &&
      opts.runIndex >= 1
    ) {
      params.set("run", String(opts.runIndex));
    }
  }

  const qs = params.toString();
  return qs ? `${base}?${qs}` : base;
}

export function decodeProjectParam(
  rawParam: string | string[] | undefined
): string {
  const value = Array.isArray(rawParam) ? rawParam[0] : rawParam;
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  if (!trimmed) return "";
  try {
    return decodeURIComponent(trimmed).trim();
  } catch {
    return trimmed;
  }
}

export function resolveProjectEnv({
  project,
  requestedEnv,
  fallbackEnv,
}: {
  project: Pick<SimpleProject, "active_env" | "configured_envs">;
  requestedEnv?: string | null;
  fallbackEnv?: ProjectEnvName | null;
}): ProjectEnvName {
  const configured = project.configured_envs || [];
  const isAllowed = (env: string): env is ProjectEnvName => {
    if (!isValidProjectEnv(env)) return false;
    return configured.length === 0 || configured.includes(env);
  };

  const req = (requestedEnv || "").trim().toLowerCase();
  if (req && isAllowed(req)) {
    return req;
  }
  if (fallbackEnv && isAllowed(fallbackEnv)) {
    return fallbackEnv;
  }
  if (project.active_env && isAllowed(project.active_env)) {
    return project.active_env;
  }
  if (configured.length > 0) {
    return configured[0];
  }
  return "dev";
}

export function buildProjectDocumentTitle(projectName?: string): string {
  const trimmed = (projectName || "").trim();
  if (!trimmed) {
    return "AskAsk* Workbench — Multi-Env Eval & Maintainer";
  }
  return `${trimmed} · AskAsk* Workbench`;
}

export function resolveActiveProjectId({
  projects,
  routeProjectId,
  preferredId,
  currentId,
  storedId,
}: {
  projects: readonly SimpleProject[];
  routeProjectId?: string;
  preferredId?: string;
  currentId?: string;
  storedId?: string;
}): string {
  const has = (id?: string) =>
    Boolean(id && projects.some((p) => p.id === id));

  const trimmedRouteId = (routeProjectId || "").trim();
  if (trimmedRouteId) {
    return has(trimmedRouteId) ? trimmedRouteId : "";
  }

  if (has(preferredId)) return preferredId as string;
  if (has(currentId)) return currentId as string;
  if (has(storedId)) return storedId as string;
  return "";
}
