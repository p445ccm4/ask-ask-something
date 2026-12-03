export type EndpointTargetKind =
  | "unconfigured"
  | "cloud_run"
  | "local"
  | "workbench"
  | "vertex_agent_engine"
  | "gemini_enterprise"
  | "custom_http"
  | "invalid";

export interface DetectedEndpointInfo {
  rawTarget: string;
  normalizedEndpoint: string;
  targetKind: EndpointTargetKind;
  label: string;
  authMode: string;
  authLabel: string;
  requestFormat: string;
  requestLabel: string;
  responseMode: string;
  responseLabel: string;
  needsRemoteResolution: boolean;
  supportsRemoteVerify: boolean;
  reasoningEngineResource: string | null;
  discoveryAgentResource: string | null;
  error: string | null;
}

export interface RemoteResolvedEndpoint {
  raw_target: string;
  normalized_endpoint: string;
  query_endpoint?: string | null;
  target_kind: string;
  label: string;
  auth_mode: string;
  request_format: string;
  response_mode: string;
  needs_remote_resolution: boolean;
  reasoning_engine_resource?: string | null;
  discovery_agent_resource?: string | null;
  display_name?: string | null;
  resolved_from?: string | null;
}

const REASONING_ENGINE_RE =
  /(?:^|\/)projects\/([^/]+)\/locations\/([^/]+)\/reasoningEngines\/([^/:?\s]+)/;
const VERTEX_CONSOLE_RE =
  /^\/vertex-ai\/agents\/agent-engines\/locations\/([^/]+)\/agent-engines\/([^/?\s]+)/;
const VERTEX_LEGACY_CONSOLE_RE =
  /^\/vertex-ai\/reasoning-engines\/locations\/([^/]+)\/reasoning-engines\/([^/?\s]+)/;
const GEMINI_ENTERPRISE_CONSOLE_RE =
  /^\/gemini-enterprise\/locations\/([^/]+)\/engines\/([^/]+)(?:\/agentic)?\/agents\/([^/?\s]+)/;
const DISCOVERY_AGENT_RE =
  /(?:^|\/)projects\/([^/]+)\/locations\/([^/]+)(?:\/collections\/([^/]+))?\/engines\/([^/]+)(?:\/assistants\/([^/]+))?\/agents\/([^/:?\s]+)/;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "0.0.0.0", "::1"]);

export const AUTH_MODE_LABELS: Record<string, string> = {
  auto: "Auto-detected",
  none: "No Auth",
  "gcloud-id-token": "GCP ID Token",
  "gcloud-access-token": "GCP Access Token",
  "bearer-env": "Bearer Env",
  "header-env": "Header Env",
};

export const REQUEST_FORMAT_LABELS: Record<string, string> = {
  auto: "Auto-detected",
  "gemini-contents": "Gemini Contents",
  "adk-reasoning-engine": "ADK Agent Engine",
  "openai-messages": "OpenAI Messages",
  "simple-chat": "Simple Chat",
};

export const RESPONSE_MODE_LABELS: Record<string, string> = {
  auto: "Auto-detected",
  sse: "SSE Stream",
  json: "JSON",
  "adk-stream": "ADK Event Stream",
  "adk-json": "ADK JSON",
};

function labelAuth(mode: string): string {
  return AUTH_MODE_LABELS[mode] || mode;
}

function labelReq(fmt: string): string {
  return REQUEST_FORMAT_LABELS[fmt] || fmt;
}

function labelResp(mode: string): string {
  return RESPONSE_MODE_LABELS[mode] || mode;
}

function buildReasoningEngineInfo(
  rawTarget: string,
  project: string,
  location: string,
  engineId: string,
  preferQuery = false
): DetectedEndpointInfo {
  const resource = `projects/${project}/locations/${location}/reasoningEngines/${engineId}`;
  const baseUrl = `https://${location}-aiplatform.googleapis.com/v1/${resource}`;
  const responseMode = preferQuery ? "adk-json" : "adk-stream";
  const normalizedEndpoint = preferQuery
    ? `${baseUrl}:query`
    : `${baseUrl}:streamQuery?alt=sse`;
  return {
    rawTarget,
    normalizedEndpoint,
    targetKind: "vertex_agent_engine",
    label: `Vertex AI Agent Engine (${location})`,
    authMode: "gcloud-access-token",
    authLabel: labelAuth("gcloud-access-token"),
    requestFormat: "adk-reasoning-engine",
    requestLabel: labelReq("adk-reasoning-engine"),
    responseMode,
    responseLabel: labelResp(responseMode),
    needsRemoteResolution: false,
    supportsRemoteVerify: true,
    reasoningEngineResource: resource,
    discoveryAgentResource: null,
    error: null,
  };
}

export function detectEndpointTarget(
  rawTarget: string | null | undefined
): DetectedEndpointInfo {
  const raw = (rawTarget || "").trim();
  if (!raw) {
    return {
      rawTarget: "",
      normalizedEndpoint: "",
      targetKind: "unconfigured",
      label: "Not configured",
      authMode: "none",
      authLabel: labelAuth("none"),
      requestFormat: "gemini-contents",
      requestLabel: labelReq("gemini-contents"),
      responseMode: "sse",
      responseLabel: labelResp("sse"),
      needsRemoteResolution: false,
      supportsRemoteVerify: false,
      reasoningEngineResource: null,
      discoveryAgentResource: null,
      error: null,
    };
  }

  let candidate = raw;
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(candidate) && !candidate.startsWith("projects/")) {
    const hostPart = candidate.split("/", 1)[0].split(":", 1)[0].toLowerCase();
    if (LOCAL_HOSTS.has(hostPart)) {
      candidate = `http://${candidate}`;
    }
  }

  let parsed: URL | null = null;
  try {
    parsed = new URL(candidate);
  } catch {
    parsed = null;
  }

  const host = (parsed?.hostname || "").toLowerCase();
  const pathname = parsed?.pathname || "";

  // 1. GCP Console URLs
  if (host === "console.cloud.google.com" && parsed) {
    const project = (parsed.searchParams.get("project") || "").trim();
    const mGe = GEMINI_ENTERPRISE_CONSOLE_RE.exec(pathname);
    if (mGe) {
      const [, location, engineId, agentId] = mGe;
      if (!project) {
        return {
          rawTarget: raw,
          normalizedEndpoint: "",
          targetKind: "invalid",
          label: "Invalid Gemini Enterprise URL",
          authMode: "gcloud-access-token",
          authLabel: labelAuth("gcloud-access-token"),
          requestFormat: "adk-reasoning-engine",
          requestLabel: labelReq("adk-reasoning-engine"),
          responseMode: "adk-stream",
          responseLabel: labelResp("adk-stream"),
          needsRemoteResolution: false,
          supportsRemoteVerify: false,
          reasoningEngineResource: null,
          discoveryAgentResource: null,
          error: "Gemini Enterprise Console URL is missing '?project=...'.",
        };
      }
      const discRes = `projects/${project}/locations/${location}/collections/default_collection/engines/${engineId}/assistants/default_assistant/agents/${agentId}`;
      return {
        rawTarget: raw,
        normalizedEndpoint: raw,
        targetKind: "gemini_enterprise",
        label: `Gemini Enterprise Agent (${location})`,
        authMode: "gcloud-access-token",
        authLabel: labelAuth("gcloud-access-token"),
        requestFormat: "adk-reasoning-engine",
        requestLabel: labelReq("adk-reasoning-engine"),
        responseMode: "adk-stream",
        responseLabel: labelResp("adk-stream"),
        needsRemoteResolution: true,
        supportsRemoteVerify: true,
        reasoningEngineResource: null,
        discoveryAgentResource: discRes,
        error: null,
      };
    }

    const mVe =
      VERTEX_CONSOLE_RE.exec(pathname) ||
      VERTEX_LEGACY_CONSOLE_RE.exec(pathname);
    if (mVe) {
      const [, location, engineId] = mVe;
      if (!project) {
        return {
          rawTarget: raw,
          normalizedEndpoint: "",
          targetKind: "invalid",
          label: "Invalid Vertex AI URL",
          authMode: "gcloud-access-token",
          authLabel: labelAuth("gcloud-access-token"),
          requestFormat: "adk-reasoning-engine",
          requestLabel: labelReq("adk-reasoning-engine"),
          responseMode: "adk-stream",
          responseLabel: labelResp("adk-stream"),
          needsRemoteResolution: false,
          supportsRemoteVerify: false,
          reasoningEngineResource: null,
          discoveryAgentResource: null,
          error: "Vertex AI Console URL is missing '?project=...'.",
        };
      }
      return buildReasoningEngineInfo(raw, project, location, engineId, false);
    }
  }

  // 2. Vertex AI Reasoning Engine resource ID or direct API URL
  const reSource = parsed ? pathname : candidate;
  const mRe = REASONING_ENGINE_RE.exec(reSource);
  if (mRe) {
    const [, project, location, engineId] = mRe;
    const preferQuery =
      candidate.includes(":query") && !candidate.includes(":streamQuery");
    return buildReasoningEngineInfo(raw, project, location, engineId, preferQuery);
  }

  // 3. Discovery Engine / Gemini Enterprise resource path or API URL
  const mDisc = DISCOVERY_AGENT_RE.exec(reSource);
  if (mDisc) {
    const [, project, location, collection, engineId, assistant, agentId] = mDisc;
    const discRes = `projects/${project}/locations/${location}/collections/${
      collection || "default_collection"
    }/engines/${engineId}/assistants/${
      assistant || "default_assistant"
    }/agents/${agentId}`;
    return {
      rawTarget: raw,
      normalizedEndpoint: raw,
      targetKind: "gemini_enterprise",
      label: `Gemini Enterprise Agent (${location})`,
      authMode: "gcloud-access-token",
      authLabel: labelAuth("gcloud-access-token"),
      requestFormat: "adk-reasoning-engine",
      requestLabel: labelReq("adk-reasoning-engine"),
      responseMode: "adk-stream",
      responseLabel: labelResp("adk-stream"),
      needsRemoteResolution: true,
      supportsRemoteVerify: true,
      reasoningEngineResource: null,
      discoveryAgentResource: discRes,
      error: null,
    };
  }

  // 4. Cloud Run
  if (host.endsWith(".run.app") || host.endsWith(".a.run.app")) {
    return {
      rawTarget: raw,
      normalizedEndpoint: candidate,
      targetKind: "cloud_run",
      label: "Cloud Run",
      authMode: "gcloud-id-token",
      authLabel: labelAuth("gcloud-id-token"),
      requestFormat: "gemini-contents",
      requestLabel: labelReq("gemini-contents"),
      responseMode: "sse",
      responseLabel: labelResp("sse"),
      needsRemoteResolution: false,
      supportsRemoteVerify: false,
      reasoningEngineResource: null,
      discoveryAgentResource: null,
      error: null,
    };
  }

  // 5. Localhost or Workbench proxy
  if (
    LOCAL_HOSTS.has(host) ||
    host.endsWith(".cloudworkstations.dev") ||
    host.endsWith(".notebooks.googleusercontent.com") ||
    pathname.includes("/proxy/")
  ) {
    const isWb = !LOCAL_HOSTS.has(host);
    return {
      rawTarget: raw,
      normalizedEndpoint: candidate,
      targetKind: isWb ? "workbench" : "local",
      label: isWb ? "Cloud Workbench" : "Local HTTP",
      authMode: "none",
      authLabel: labelAuth("none"),
      requestFormat: "gemini-contents",
      requestLabel: labelReq("gemini-contents"),
      responseMode: "sse",
      responseLabel: labelResp("sse"),
      needsRemoteResolution: false,
      supportsRemoteVerify: false,
      reasoningEngineResource: null,
      discoveryAgentResource: null,
      error: null,
    };
  }

  // 6. Custom HTTP/HTTPS
  if (parsed && (parsed.protocol === "http:" || parsed.protocol === "https:") && host) {
    return {
      rawTarget: raw,
      normalizedEndpoint: candidate,
      targetKind: "custom_http",
      label: "Custom HTTP",
      authMode: "none",
      authLabel: labelAuth("none"),
      requestFormat: "gemini-contents",
      requestLabel: labelReq("gemini-contents"),
      responseMode: "sse",
      responseLabel: labelResp("sse"),
      needsRemoteResolution: false,
      supportsRemoteVerify: false,
      reasoningEngineResource: null,
      discoveryAgentResource: null,
      error: null,
    };
  }

  return {
    rawTarget: raw,
    normalizedEndpoint: raw,
    targetKind: "invalid",
    label: "Unrecognized target",
    authMode: "none",
    authLabel: labelAuth("none"),
    requestFormat: "gemini-contents",
    requestLabel: labelReq("gemini-contents"),
    responseMode: "sse",
    responseLabel: labelResp("sse"),
    needsRemoteResolution: false,
    supportsRemoteVerify: false,
    reasoningEngineResource: null,
    discoveryAgentResource: null,
    error:
      "Enter a Cloud Run URL, localhost/Workbench URL, Vertex AI Agent Engine resource ID, or Gemini Enterprise Agent URL.",
  };
}

export function extractOverrideModesFromConfig(
  cfg: Record<string, unknown> | null | undefined
): {
  authOverride: string;
  requestOverride: string;
  responseOverride: string;
} {
  if (!cfg) {
    return {
      authOverride: "auto",
      requestOverride: "auto",
      responseOverride: "auto",
    };
  }
  const endpoint = String(cfg.endpoint || "").trim();
  if (!endpoint) {
    return {
      authOverride: "auto",
      requestOverride: "auto",
      responseOverride: "auto",
    };
  }

  const detected = detectEndpointTarget(endpoint);
  const authMode = String(
    ((cfg.auth as Record<string, unknown>) || {}).mode || "auto"
  ).toLowerCase();
  const reqFormat = String(
    ((cfg.request as Record<string, unknown>) || {}).format || "auto"
  ).toLowerCase();
  const respMode = String(
    ((cfg.response as Record<string, unknown>) || {}).mode || "auto"
  ).toLowerCase();

  return {
    authOverride:
      authMode === "auto" ||
      (detected.targetKind !== "invalid" && authMode === detected.authMode)
        ? "auto"
        : authMode,
    requestOverride:
      reqFormat === "auto" ||
      (detected.targetKind !== "invalid" && reqFormat === detected.requestFormat)
        ? "auto"
        : reqFormat,
    responseOverride:
      respMode === "auto" ||
      (detected.targetKind !== "invalid" && respMode === detected.responseMode)
        ? "auto"
        : respMode,
  };
}

export function isRemoteTargetReadyForAutoResolve(
  detected: DetectedEndpointInfo
): boolean {
  if (!detected.supportsRemoteVerify) {
    return false;
  }
  if (detected.needsRemoteResolution && detected.discoveryAgentResource) {
    const m = DISCOVERY_AGENT_RE.exec(detected.discoveryAgentResource);
    if (!m) return false;
    const [, project, , , engineId, , agentId] = m;
    return (
      (project || "").trim().length >= 4 &&
      (engineId || "").trim().length >= 3 &&
      (agentId || "").trim().length >= 3
    );
  }
  if (detected.targetKind === "vertex_agent_engine" && detected.reasoningEngineResource) {
    const m = REASONING_ENGINE_RE.exec(detected.reasoningEngineResource);
    if (!m) return false;
    const [, project, location, engineId] = m;
    return (
      (project || "").trim().length >= 4 &&
      (location || "").trim().length >= 2 &&
      (engineId || "").trim().length >= 4
    );
  }
  return false;
}
