import { apiUrl } from "@/lib/basePath";
import type { ProjectConfigSavePayload } from "@/components/ProjectConfigForm";
import type { EnvName, ProjectSummary } from "@/lib/types";

export async function saveProjectAndSyncSuites(
  payload: ProjectConfigSavePayload,
  currentActiveEnv?: EnvName
): Promise<ProjectSummary> {
  const isEdit = payload.mode === "edit" && Boolean(payload.projectId);
  const url = isEdit
    ? apiUrl(`/api/projects/${encodeURIComponent(payload.projectId!)}`)
    : apiUrl("/api/projects");
  const res = await fetch(url, {
    method: isEdit ? "PATCH" : "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: payload.name,
      environments: payload.environments,
      active_env: payload.active_env,
    }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.detail || "Failed to save project");
  const savedProj = data.project as ProjectSummary;

  const refEnv = currentActiveEnv || payload.active_env;
  const { sharedSuite, envSuiteConfigs } = payload;

  for (const env of savedProj.configured_envs) {
    const envCfg = envSuiteConfigs[env];
    if (!envCfg) continue;

    const shouldApplyShared =
      sharedSuite.applyToAllEnvs || env === refEnv || env === payload.active_env;
    const existingExtra = envCfg.extraConfig || {};

    if (envCfg.suiteId) {
      const nextConfig: Record<string, unknown> = shouldApplyShared
        ? {
            ...existingExtra,
            endpoint: envCfg.endpoint,
            auth: {
              ...((existingExtra.auth as Record<string, unknown>) || {}),
              mode: sharedSuite.authMode,
            },
            response: {
              ...((existingExtra.response as Record<string, unknown>) || {}),
              mode: sharedSuite.responseMode,
            },
            judge: {
              ...((existingExtra.judge as Record<string, unknown>) || {}),
              model: sharedSuite.judgeModel,
              location: sharedSuite.judgeLocation,
              ...(sharedSuite.judgeProjectId
                ? { project_id: sharedSuite.judgeProjectId }
                : {}),
            },
          }
        : {
            ...existingExtra,
            endpoint: envCfg.endpoint,
          };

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
      envCfg.endpoint ||
      ((env === payload.active_env || env === refEnv) &&
        (sharedSuite.rubricMd.trim() || sharedSuite.name.trim()))
    ) {
      const createConfig: Record<string, unknown> = {
        endpoint: envCfg.endpoint,
        auth: { mode: sharedSuite.authMode },
        response: { mode: sharedSuite.responseMode },
        judge: {
          model: sharedSuite.judgeModel,
          location: sharedSuite.judgeLocation,
          ...(sharedSuite.judgeProjectId
            ? { project_id: sharedSuite.judgeProjectId }
            : {}),
        },
      };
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
