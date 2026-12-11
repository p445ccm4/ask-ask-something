import { apiUrl } from "@/lib/basePath";
import type { ProjectConfigSavePayload } from "@/components/ProjectConfigForm";
import {
  detectEndpointTarget,
  type RemoteResolvedEndpoint,
} from "@/lib/endpointTarget";
import type { EnvName, ProjectSummary } from "@/lib/types";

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

function buildSuiteMetadataConfig(
  baseConfig: Record<string, unknown>,
  resolved: { endpoint: string; sourceTarget?: string; displayName?: string },
  overrides: {
    authOverride: string;
    requestOverride: string;
    responseOverride: string;
  }
): Record<string, unknown> {
  const nextConfig: Record<string, unknown> = {
    ...baseConfig,
    endpoint: resolved.endpoint,
    auth: {
      ...((baseConfig.auth as Record<string, unknown>) || {}),
      mode: overrides.authOverride || "auto",
    },
    request: {
      ...((baseConfig.request as Record<string, unknown>) || {}),
      format: overrides.requestOverride || "auto",
    },
    response: {
      ...((baseConfig.response as Record<string, unknown>) || {}),
      mode: overrides.responseOverride || "auto",
    },
  };
  if (resolved.sourceTarget) {
    nextConfig.source_target = resolved.sourceTarget;
  } else {
    delete nextConfig.source_target;
  }
  if (resolved.displayName) {
    nextConfig.display_name = resolved.displayName;
  } else {
    delete nextConfig.display_name;
  }
  return nextConfig;
}

export async function saveProjectAndSyncSuites(
  payload: ProjectConfigSavePayload,
  currentActiveEnv?: EnvName
): Promise<ProjectSummary> {
  const refEnv = currentActiveEnv || payload.active_env;
  const { sharedSuite, envSuiteConfigs } = payload;

  // Pre-resolve remote targets (e.g. Gemini Enterprise Console URLs) before saving project/suites
  const resolvedPerEnv: Partial<
    Record<
      EnvName,
      { endpoint: string; sourceTarget?: string; displayName?: string }
    >
  > = {};
  for (const env of Object.keys(payload.environments) as EnvName[]) {
    const envCfg = envSuiteConfigs[env];
    if (!envCfg) continue;
    resolvedPerEnv[env] = await resolveEndpointTargetIfNeeded(
      envCfg.endpoint,
      envCfg.sourceTarget,
      envCfg.displayName,
      envCfg.resolvedEndpoint
    );
  }

  const isEdit = payload.mode === "edit" && Boolean(payload.projectId);

  // If editing and an environment is being unset while its suite endpoint was also cleared,
  // clear that suite's endpoint before PATCH removes the env from project_environments.
  if (isEdit && payload.projectId) {
    for (const env of Object.keys(envSuiteConfigs) as EnvName[]) {
      const repoVal = (payload.environments[env] || "").trim();
      const envCfg = envSuiteConfigs[env];
      if (repoVal || !envCfg?.suiteId || envCfg.endpoint.trim()) continue;
      const clearedConfig = buildSuiteMetadataConfig(
        envCfg.extraConfig || {},
        { endpoint: "" },
        {
          authOverride: envCfg.authOverride,
          requestOverride: envCfg.requestOverride,
          responseOverride: envCfg.responseOverride,
        }
      );
      await fetch(
        apiUrl(
          `/api/projects/${encodeURIComponent(
            payload.projectId
          )}/eval/suites/${encodeURIComponent(envCfg.suiteId)}`
        ),
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ config: clearedConfig }),
        }
      ).catch(() => {});
    }
  }

  const requestEnvironments: Partial<Record<EnvName, string>> = isEdit
    ? {
        sbx: (payload.environments.sbx || "").trim(),
        dev: (payload.environments.dev || "").trim(),
        uat: (payload.environments.uat || "").trim(),
        prod: (payload.environments.prod || "").trim(),
      }
    : payload.environments;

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
    }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.detail || "Failed to save project");
  const savedProj = data.project as ProjectSummary;

  for (const env of savedProj.configured_envs) {
    const envCfg = envSuiteConfigs[env];
    if (!envCfg) continue;

    const resolvedEndpoint = resolvedPerEnv[env] || {
      endpoint: envCfg.endpoint.trim(),
      sourceTarget: envCfg.sourceTarget,
      displayName: envCfg.displayName,
    };
    const shouldApplyShared =
      sharedSuite.applyToAllEnvs || env === refEnv || env === payload.active_env;
    const existingExtra = envCfg.extraConfig || {};

    if (envCfg.suiteId) {
      const baseWithEndpoint = buildSuiteMetadataConfig(
        existingExtra,
        resolvedEndpoint,
        {
          authOverride: envCfg.authOverride,
          requestOverride: envCfg.requestOverride,
          responseOverride: envCfg.responseOverride,
        }
      );

      const nextJudge: Record<string, unknown> = {
        ...((existingExtra.judge as Record<string, unknown>) || {}),
        model: sharedSuite.judgeModel,
        location: sharedSuite.judgeLocation,
      };
      if (sharedSuite.judgeProjectId) {
        nextJudge.project_id = sharedSuite.judgeProjectId;
      } else {
        delete nextJudge.project_id;
      }

      const nextConfig: Record<string, unknown> = shouldApplyShared
        ? {
            ...baseWithEndpoint,
            judge: nextJudge,
          }
        : baseWithEndpoint;

      const patchBody: Record<string, unknown> = {
        config: nextConfig,
      };
      if (env === refEnv || env === payload.active_env) {
        patchBody.name = sharedSuite.name;
      }
      if (shouldApplyShared) {
        patchBody.rubric_md = sharedSuite.rubricMd;
      }

      const sRes = await fetch(
        apiUrl(
          `/api/projects/${encodeURIComponent(
            savedProj.id
          )}/eval/suites/${encodeURIComponent(envCfg.suiteId)}`
        ),
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(patchBody),
        }
      );
      if (!sRes.ok) {
        const sErr = await sRes.json().catch(() => ({}));
        throw new Error(
          sErr.detail || `Failed to save ${env.toUpperCase()} suite config`
        );
      }
    } else if (
      resolvedEndpoint.endpoint ||
      ((env === payload.active_env || env === refEnv) &&
        (sharedSuite.rubricMd.trim() || sharedSuite.name.trim()))
    ) {
      const createConfig = buildSuiteMetadataConfig(
        {
          judge: {
            model: sharedSuite.judgeModel,
            location: sharedSuite.judgeLocation,
            ...(sharedSuite.judgeProjectId
              ? { project_id: sharedSuite.judgeProjectId }
              : {}),
          },
        },
        resolvedEndpoint,
        {
          authOverride: envCfg.authOverride,
          requestOverride: envCfg.requestOverride,
          responseOverride: envCfg.responseOverride,
        }
      );
      const sRes = await fetch(
        apiUrl(`/api/projects/${encodeURIComponent(savedProj.id)}/eval/suites`),
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            env,
            name: envCfg.suiteName || sharedSuite.name || "Default Eval Suite",
            config: createConfig,
            rubric_md: shouldApplyShared ? sharedSuite.rubricMd : "",
            is_default: true,
          }),
        }
      );
      if (!sRes.ok) {
        const sErr = await sRes.json().catch(() => ({}));
        throw new Error(
          sErr.detail || `Failed to create ${env.toUpperCase()} suite config`
        );
      }
    }
  }

  return savedProj;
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
