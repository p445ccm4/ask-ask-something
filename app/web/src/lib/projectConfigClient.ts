import { apiUrl } from "@/lib/basePath";
import type { ProjectConfigSavePayload } from "@/components/ProjectConfigForm";
import {
  detectEndpointTarget,
  type RemoteResolvedEndpoint,
} from "@/lib/endpointTarget";
import { buildSaveEnvironmentsPayload } from "@/lib/projectEnvConfig";
import { ENV_ORDER, type EnvName, type ProjectSummary } from "@/lib/types";

export async function resolveEndpointTargetIfNeeded(
  rawEndpoint: string,
  currentSourceTarget?: string,
  currentDisplayName?: string,
  cachedResolvedEndpoint?: string
): Promise<{
  endpoint: string;
  sourceTarget?: string;
  displayName?: string;
}> {
  const trimmed = rawEndpoint.trim();
  if (!trimmed) {
    return { endpoint: "" };
  }
  const detected = detectEndpointTarget(trimmed);
  if (detected.targetKind === "invalid" && detected.error) {
    throw new Error(detected.error);
  }

  if (
    cachedResolvedEndpoint &&
    ((currentSourceTarget && currentSourceTarget.trim() === trimmed) ||
      cachedResolvedEndpoint.trim() === trimmed)
  ) {
    return {
      endpoint: cachedResolvedEndpoint,
      sourceTarget:
        currentSourceTarget &&
        currentSourceTarget.trim() !== cachedResolvedEndpoint.trim()
          ? currentSourceTarget
          : undefined,
      displayName: currentDisplayName || undefined,
    };
  }

  if (detected.needsRemoteResolution) {
    const res = await fetch(apiUrl("/api/eval/resolve-endpoint"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target: trimmed, probe: true }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.detail || "Failed to resolve endpoint target");
    }
    const resolved = data.resolved as RemoteResolvedEndpoint;
    return {
      endpoint: resolved.normalized_endpoint,
      sourceTarget:
        resolved.raw_target &&
        resolved.raw_target.trim() !== resolved.normalized_endpoint.trim()
          ? resolved.raw_target
          : undefined,
      displayName: resolved.display_name || undefined,
    };
  }

  const normalized = detected.normalizedEndpoint || trimmed;
  let resolvedDisplayName = currentDisplayName || undefined;
  if (detected.supportsRemoteVerify && !resolvedDisplayName) {
    try {
      const res = await fetch(apiUrl("/api/eval/resolve-endpoint"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target: trimmed, probe: true }),
      });
      if (res.ok) {
        const data = await res.json().catch(() => ({}));
        const resolved = data.resolved as RemoteResolvedEndpoint | undefined;
        if (resolved?.display_name) {
          resolvedDisplayName = resolved.display_name;
        }
      }
    } catch {
      // Best-effort metadata lookup on Save: do not block saving a direct Vertex AI endpoint
      // if caller only has query permission without reasoningEngines.get.
    }
  }

  const fallbackSource =
    currentSourceTarget && currentSourceTarget.trim() !== normalized
      ? currentSourceTarget
      : normalized !== trimmed
      ? trimmed
      : undefined;
  return {
    endpoint: normalized,
    sourceTarget: fallbackSource,
    displayName: resolvedDisplayName,
  };
}

function buildEnvEndpointConfig(
  resolved: { endpoint: string; sourceTarget?: string; displayName?: string },
  overrides: {
    authOverride: string;
    requestOverride: string;
    responseOverride: string;
  }
): Record<string, unknown> {
  if (!resolved.endpoint.trim()) {
    return { endpoint: "" };
  }
  const cfg: Record<string, unknown> = {
    endpoint: resolved.endpoint,
    auth: { mode: overrides.authOverride || "auto" },
    request: { format: overrides.requestOverride || "auto" },
    response: { mode: overrides.responseOverride || "auto" },
  };
  if (resolved.sourceTarget) {
    cfg.source_target = resolved.sourceTarget;
  }
  if (resolved.displayName) {
    cfg.display_name = resolved.displayName;
  }
  return cfg;
}

export async function saveProjectAndSyncSuites(
  payload: ProjectConfigSavePayload
): Promise<ProjectSummary> {
  const { envEndpoints } = payload;
  const isEdit = payload.mode === "edit" && Boolean(payload.projectId);

  // Pre-resolve remote targets (e.g. Gemini Enterprise Console URLs) before saving project.
  // Supports repo-only, endpoint-only, and repo+endpoint configurations for every env.
  const envEndpointsPayload: Partial<Record<EnvName, Record<string, unknown>>> =
    {};
  for (const env of ENV_ORDER) {
    const epCfg = envEndpoints[env];
    if (!epCfg) continue;
    const rawEp = (epCfg.endpoint || "").trim();
    if (!rawEp) {
      if (isEdit) {
        envEndpointsPayload[env] = { endpoint: "" };
      }
      continue;
    }
    const resolved = await resolveEndpointTargetIfNeeded(
      rawEp,
      epCfg.sourceTarget,
      epCfg.displayName,
      epCfg.resolvedEndpoint
    );
    envEndpointsPayload[env] = buildEnvEndpointConfig(resolved, {
      authOverride: epCfg.authOverride,
      requestOverride: epCfg.requestOverride,
      responseOverride: epCfg.responseOverride,
    });
  }

  const requestEnvironments = buildSaveEnvironmentsPayload(
    isEdit ? "edit" : "create",
    payload.environments
  );

  const url = isEdit
    ? apiUrl(`/api/projects/${encodeURIComponent(payload.projectId!)}`)
    : apiUrl("/api/projects");
  const res = await fetch(url, {
    method: isEdit ? "PATCH" : "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: payload.name,
      environments: requestEnvironments,
      active_env: payload.active_env,
      env_endpoints: envEndpointsPayload,
    }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.detail || "Failed to save project");
  return data.project as ProjectSummary;
}

export async function deleteProjectById(projectId: string): Promise<void> {
  const res = await fetch(
    apiUrl(`/api/projects/${encodeURIComponent(projectId)}`),
    { method: "DELETE" }
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.detail || "Failed to delete project");
  }
}
