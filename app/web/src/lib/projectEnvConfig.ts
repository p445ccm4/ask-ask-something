import type { EnvName, ProjectSummary } from "./types.ts";

const ENV_LIST: readonly EnvName[] = ["sbx", "dev", "uat", "prod"];

export interface EnvEndpointDraft {
  endpoint: string;
  resolvedEndpoint?: string;
  authOverride?: string;
  requestOverride?: string;
  responseOverride?: string;
  sourceTarget?: string;
  displayName?: string;
}

export function getRepoEnvs(
  project: Pick<ProjectSummary, "environments"> | null | undefined
): EnvName[] {
  if (!project?.environments) return [];
  return ENV_LIST.filter(
    (env) => Boolean((project.environments?.[env] || "").trim())
  );
}

export function getActiveRepoPath(
  project: Pick<ProjectSummary, "environments"> | null | undefined,
  activeEnv: EnvName
): string {
  return (project?.environments?.[activeEnv] || "").trim();
}

export function getProjectPrimaryEndpoint(
  project:
    | Pick<ProjectSummary, "active_env" | "configured_envs" | "env_endpoints" | "env_eval">
    | null
    | undefined
): string {
  if (!project) return "";
  const candidates: EnvName[] = [
    project.active_env,
    ...(project.configured_envs || []),
    ...ENV_LIST,
  ];
  const seen = new Set<EnvName>();
  for (const env of candidates) {
    if (!env || seen.has(env)) continue;
    seen.add(env);
    const epCfg = project.env_endpoints?.[env] as Record<string, unknown> | undefined;
    const rawEp = String(
      epCfg?.endpoint || project.env_eval?.[env]?.endpoint || ""
    ).trim();
    if (rawEp) return rawEp;
  }
  return "";
}

export function projectMatchesQuery(
  project: ProjectSummary,
  rawQuery: string
): boolean {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return true;
  if (
    project.name.toLowerCase().includes(q) ||
    project.id.toLowerCase().includes(q) ||
    project.path.toLowerCase().includes(q)
  ) {
    return true;
  }
  for (const env of ENV_LIST) {
    const repo = (project.environments?.[env] || "").toLowerCase();
    if (repo.includes(q)) return true;
    const epCfg = project.env_endpoints?.[env] as Record<string, unknown> | undefined;
    const ep = String(
      epCfg?.endpoint || project.env_eval?.[env]?.endpoint || ""
    ).toLowerCase();
    const displayName = String(epCfg?.display_name || "").toLowerCase();
    if (ep.includes(q) || displayName.includes(q)) return true;
  }
  return false;
}

export function inferProjectNameFromConfig(
  environments: Partial<Record<EnvName, string>>,
  envEndpoints?: Partial<Record<EnvName, Pick<EnvEndpointDraft, "endpoint" | "displayName">>>
): string {
  for (const env of ENV_LIST) {
    const val = (environments[env] || "").trim();
    if (!val) continue;
    const tail = val.split("/").filter(Boolean).pop();
    if (tail) return tail;
  }
  if (envEndpoints) {
    for (const env of ENV_LIST) {
      const ep = envEndpoints[env];
      if (!ep) continue;
      const dn = (ep.displayName || "").trim();
      if (dn) return dn;
      const rawUrl = (ep.endpoint || "").trim();
      if (!rawUrl) continue;
      try {
        const parsed = new URL(
          rawUrl.includes("://") ? rawUrl : `https://${rawUrl}`
        );
        if (parsed.hostname) return parsed.hostname;
      } catch {
        const firstToken = rawUrl.split("/").filter(Boolean)[0];
        if (firstToken) return firstToken;
      }
    }
  }
  return "New Project";
}

export function buildSaveEnvironmentsPayload(
  mode: "create" | "edit",
  environments: Partial<Record<EnvName, string>>
): Partial<Record<EnvName, string>> {
  if (mode === "edit") {
    return {
      sbx: (environments.sbx || "").trim(),
      dev: (environments.dev || "").trim(),
      uat: (environments.uat || "").trim(),
      prod: (environments.prod || "").trim(),
    };
  }
  const out: Partial<Record<EnvName, string>> = {};
  for (const env of ENV_LIST) {
    const val = (environments[env] || "").trim();
    if (val) out[env] = val;
  }
  return out;
}
