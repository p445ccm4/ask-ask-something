from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field
import re
from typing import Any
from urllib.parse import parse_qs, urlparse

import httpx

_REASONING_ENGINE_RE = re.compile(
    r"(?:^|/)projects/(?P<project>[^/]+)/locations/(?P<location>[^/]+)/reasoningEngines/(?P<engine_id>[^/:?\s]+)"
)
_VERTEX_CONSOLE_RE = re.compile(
    r"^/vertex-ai/agents/agent-engines/locations/(?P<location>[^/]+)/agent-engines/(?P<engine_id>[^/?\s]+)"
)
_VERTEX_LEGACY_CONSOLE_RE = re.compile(
    r"^/vertex-ai/reasoning-engines/locations/(?P<location>[^/]+)/reasoning-engines/(?P<engine_id>[^/?\s]+)"
)
_GEMINI_ENTERPRISE_CONSOLE_RE = re.compile(
    r"^/gemini-enterprise/locations/(?P<location>[^/]+)/engines/(?P<engine_id>[^/]+)(?:/agentic)?/agents/(?P<agent_id>[^/?\s]+)"
)
_DISCOVERY_AGENT_RE = re.compile(
    r"(?:^|/)projects/(?P<project>[^/]+)/locations/(?P<location>[^/]+)"
    r"(?:/collections/(?P<collection>[^/]+))?/engines/(?P<engine_id>[^/]+)"
    r"(?:/assistants/(?P<assistant>[^/]+))?/agents/(?P<agent_id>[^/:?\s]+)"
)
_LOCAL_HOSTS = {"localhost", "127.0.0.1", "0.0.0.0", "::1"}


@dataclass
class ResolvedEndpointTarget:
    raw_target: str
    normalized_endpoint: str
    query_endpoint: str | None = None
    target_kind: str = "custom_http"
    label: str = "Custom HTTP"
    auth_mode: str = "none"
    request_format: str = "gemini-contents"
    response_mode: str = "sse"
    needs_remote_resolution: bool = False
    reasoning_engine_resource: str | None = None
    discovery_agent_resource: str | None = None
    discovery_api_url: str | None = None
    user_project: str | None = None
    display_name: str | None = None
    resolved_from: str | None = None
    extra: dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return {
            "raw_target": self.raw_target,
            "normalized_endpoint": self.normalized_endpoint,
            "query_endpoint": self.query_endpoint,
            "target_kind": self.target_kind,
            "label": self.label,
            "auth_mode": self.auth_mode,
            "request_format": self.request_format,
            "response_mode": self.response_mode,
            "needs_remote_resolution": self.needs_remote_resolution,
            "reasoning_engine_resource": self.reasoning_engine_resource,
            "discovery_agent_resource": self.discovery_agent_resource,
            "discovery_api_url": self.discovery_api_url,
            "user_project": self.user_project,
            "display_name": self.display_name,
            "resolved_from": self.resolved_from,
        }


def _build_reasoning_engine_target(
    *,
    raw_target: str,
    project: str,
    location: str,
    engine_id: str,
    prefer_query: bool = False,
    display_name: str | None = None,
    resolved_from: str | None = None,
    discovery_agent_resource: str | None = None,
    custom_origin: str | None = None,
    custom_path_prefix: str | None = None,
) -> ResolvedEndpointTarget:
    resource = f"projects/{project}/locations/{location}/reasoningEngines/{engine_id}"
    if custom_origin:
        prefix = (custom_path_prefix if custom_path_prefix is not None else "/v1").rstrip("/")
        base_url = f"{custom_origin}{prefix}/{resource}"
    else:
        base_url = f"https://{location}-aiplatform.googleapis.com/v1/{resource}"
    stream_url = f"{base_url}:streamQuery?alt=sse"
    query_url = f"{base_url}:query"
    return ResolvedEndpointTarget(
        raw_target=raw_target,
        normalized_endpoint=query_url if prefer_query else stream_url,
        query_endpoint=query_url,
        target_kind="vertex_agent_engine",
        label=f"Vertex AI Agent Engine ({location})",
        auth_mode="gcloud-access-token",
        request_format="adk-reasoning-engine",
        response_mode="adk-json" if prefer_query else "adk-stream",
        needs_remote_resolution=False,
        reasoning_engine_resource=resource,
        discovery_agent_resource=discovery_agent_resource,
        user_project=project if not project.isdigit() else None,
        display_name=display_name,
        resolved_from=resolved_from,
    )


def detect_endpoint_target(raw_target: str | None) -> ResolvedEndpointTarget:
    """Detect platform, auth mode, request format, and canonical URL from any human-entered endpoint."""
    raw = (raw_target or "").strip()
    if not raw:
        return ResolvedEndpointTarget(
            raw_target="",
            normalized_endpoint="",
            target_kind="unconfigured",
            label="Not configured",
            auth_mode="none",
            request_format="gemini-contents",
            response_mode="sse",
        )

    # Allow bare localhost:8080/chat or 127.0.0.1:8080/chat without http://
    candidate = raw
    if not re.match(r"^[a-zA-Z][a-zA-Z0-9+.-]*://", candidate) and not candidate.startswith("projects/"):
        host_part = candidate.split("/", 1)[0].split(":", 1)[0].lower()
        if host_part in _LOCAL_HOSTS:
            candidate = f"http://{candidate}"

    parsed = urlparse(candidate)
    host = (parsed.hostname or "").lower()
    qs = parse_qs(parsed.query or "")

    # 1. Gemini Enterprise Console URL
    if host == "console.cloud.google.com":
        m_ge = _GEMINI_ENTERPRISE_CONSOLE_RE.match(parsed.path or "")
        if m_ge:
            location = m_ge.group("location")
            engine_id = m_ge.group("engine_id")
            agent_id = m_ge.group("agent_id")
            project = (qs.get("project") or [""])[0].strip()
            if not project:
                raise ValueError(
                    "Gemini Enterprise Console URL is missing the '?project=...' query parameter."
                )
            disc_res = (
                f"projects/{project}/locations/{location}/collections/default_collection"
                f"/engines/{engine_id}/assistants/default_assistant/agents/{agent_id}"
            )
            api_host = (
                "discoveryengine.googleapis.com"
                if location == "global"
                else f"{location}-discoveryengine.googleapis.com"
            )
            disc_url = f"https://{api_host}/v1alpha/{disc_res}"
            return ResolvedEndpointTarget(
                raw_target=raw,
                normalized_endpoint=raw,
                target_kind="gemini_enterprise",
                label=f"Gemini Enterprise Agent ({location})",
                auth_mode="gcloud-access-token",
                request_format="adk-reasoning-engine",
                response_mode="adk-stream",
                needs_remote_resolution=True,
                discovery_agent_resource=disc_res,
                discovery_api_url=disc_url,
                user_project=project if not project.isdigit() else None,
            )

        m_ve = _VERTEX_CONSOLE_RE.match(parsed.path or "") or _VERTEX_LEGACY_CONSOLE_RE.match(parsed.path or "")
        if m_ve:
            project = (qs.get("project") or [""])[0].strip()
            if not project:
                raise ValueError(
                    "Vertex AI Console URL is missing the '?project=...' query parameter."
                )
            return _build_reasoning_engine_target(
                raw_target=raw,
                project=project,
                location=m_ve.group("location"),
                engine_id=m_ve.group("engine_id"),
            )

    # 2. Direct Vertex AI Reasoning Engine resource path or API URL
    m_re = _REASONING_ENGINE_RE.search(parsed.path if parsed.scheme else candidate)
    if m_re:
        prefer_query = ":query" in candidate and ":streamQuery" not in candidate
        custom_origin = None
        custom_path_prefix = None
        if parsed.scheme and parsed.netloc and not host.endswith("aiplatform.googleapis.com"):
            custom_origin = f"{parsed.scheme}://{parsed.netloc}"
            path_before = (parsed.path or "")[:m_re.start()]
            custom_path_prefix = path_before.rstrip("/") or ""
        return _build_reasoning_engine_target(
            raw_target=raw,
            project=m_re.group("project"),
            location=m_re.group("location"),
            engine_id=m_re.group("engine_id"),
            prefer_query=prefer_query,
            custom_origin=custom_origin,
            custom_path_prefix=custom_path_prefix,
        )

    # 3. Discovery Engine / Gemini Enterprise Agent resource path or API URL
    m_disc = _DISCOVERY_AGENT_RE.search(parsed.path if parsed.scheme else candidate)
    if m_disc:
        project = m_disc.group("project")
        location = m_disc.group("location")
        collection = m_disc.group("collection") or "default_collection"
        engine_id = m_disc.group("engine_id")
        assistant = m_disc.group("assistant") or "default_assistant"
        agent_id = m_disc.group("agent_id")
        disc_res = (
            f"projects/{project}/locations/{location}/collections/{collection}"
            f"/engines/{engine_id}/assistants/{assistant}/agents/{agent_id}"
        )
        api_host = (
            "discoveryengine.googleapis.com"
            if location == "global"
            else f"{location}-discoveryengine.googleapis.com"
        )
        disc_url = f"https://{api_host}/v1alpha/{disc_res}"
        return ResolvedEndpointTarget(
            raw_target=raw,
            normalized_endpoint=raw,
            target_kind="gemini_enterprise",
            label=f"Gemini Enterprise Agent ({location})",
            auth_mode="gcloud-access-token",
            request_format="adk-reasoning-engine",
            response_mode="adk-stream",
            needs_remote_resolution=True,
            discovery_agent_resource=disc_res,
            discovery_api_url=disc_url,
            user_project=project if not project.isdigit() else None,
        )

    # 4. Cloud Run URL
    if host.endswith(".run.app") or host.endswith(".a.run.app"):
        return ResolvedEndpointTarget(
            raw_target=raw,
            normalized_endpoint=candidate,
            target_kind="cloud_run",
            label="Cloud Run",
            auth_mode="gcloud-id-token",
            request_format="gemini-contents",
            response_mode="sse",
        )

    # 5. Local or Workbench / Cloud Workstations HTTP
    if (
        host in _LOCAL_HOSTS
        or host.endswith(".cloudworkstations.dev")
        or host.endswith(".notebooks.googleusercontent.com")
        or "/proxy/" in (parsed.path or "")
    ):
        is_remote_wb = host not in _LOCAL_HOSTS
        return ResolvedEndpointTarget(
            raw_target=raw,
            normalized_endpoint=candidate,
            target_kind="workbench" if is_remote_wb else "local",
            label="Cloud Workbench" if is_remote_wb else "Local HTTP",
            auth_mode="none",
            request_format="gemini-contents",
            response_mode="sse",
        )

    # 6. Generic HTTP/HTTPS URL
    if parsed.scheme in {"http", "https"} and host:
        return ResolvedEndpointTarget(
            raw_target=raw,
            normalized_endpoint=candidate,
            target_kind="custom_http",
            label="Custom HTTP",
            auth_mode="none",
            request_format="gemini-contents",
            response_mode="sse",
        )

    raise ValueError(
        "Unrecognized agent endpoint. Paste a Cloud Run URL, localhost/Workbench URL, "
        "Vertex AI Reasoning Engine resource (projects/.../locations/.../reasoningEngines/...), "
        "or Gemini Enterprise Agent URL."
    )


def _resolve_discovery_agent_payload(
    detected: ResolvedEndpointTarget,
    payload: dict[str, Any],
) -> ResolvedEndpointTarget:
    display_name = str(payload.get("displayName") or "").strip() or None
    adk_def = payload.get("adkAgentDefinition") or {}
    prov = adk_def.get("provisionedReasoningEngine") or {}
    re_resource = str(prov.get("reasoningEngine") or "").strip()
    if not re_resource:
        raise ValueError(
            f"Gemini Enterprise agent '{display_name or detected.discovery_agent_resource}' does not expose "
            "adkAgentDefinition.provisionedReasoningEngine.reasoningEngine; only Reasoning Engine ADK agents "
            "or direct HTTP endpoints are supported."
        )
    m_re = _REASONING_ENGINE_RE.search(re_resource)
    if not m_re:
        raise ValueError(f"Invalid reasoningEngine reference returned by Gemini Enterprise: '{re_resource}'")
    resolved = _build_reasoning_engine_target(
        raw_target=detected.raw_target,
        project=m_re.group("project"),
        location=m_re.group("location"),
        engine_id=m_re.group("engine_id"),
        display_name=display_name,
        resolved_from=detected.discovery_agent_resource,
        discovery_agent_resource=detected.discovery_agent_resource,
    )
    resolved.label = (
        f"Gemini Enterprise -> Agent Engine ({m_re.group('location')})"
        if not display_name
        else f"Gemini Enterprise ({display_name})"
    )
    return resolved


def _reasoning_engine_metadata_url(detected: ResolvedEndpointTarget) -> str | None:
    if detected.target_kind != "vertex_agent_engine" or not detected.reasoning_engine_resource:
        return None
    candidate = detected.query_endpoint or detected.normalized_endpoint
    if not candidate:
        return None
    for suffix in (":streamQuery?alt=sse", ":streamQuery", ":query"):
        if candidate.endswith(suffix):
            return candidate[: -len(suffix)]
    if ":streamQuery" in candidate:
        return candidate.split(":streamQuery", 1)[0]
    if ":query" in candidate:
        return candidate.split(":query", 1)[0]
    return f"https://aiplatform.googleapis.com/v1/{detected.reasoning_engine_resource}"


def _apply_reasoning_engine_metadata(
    detected: ResolvedEndpointTarget,
    payload: dict[str, Any],
) -> ResolvedEndpointTarget:
    display_name = str(payload.get("displayName") or "").strip() or None
    if display_name:
        detected.display_name = display_name
    detected.resolved_from = detected.resolved_from or detected.reasoning_engine_resource
    return detected


def resolve_endpoint_target_sync(
    raw_target: str | None,
    *,
    fetch_remote: bool = True,
    probe_metadata: bool = False,
    token_provider: Callable[[], str] | None = None,
    access_token: str | None = None,
) -> ResolvedEndpointTarget:
    """Detect and optionally resolve Gemini Enterprise or Vertex Reasoning Engine metadata."""
    detected = detect_endpoint_target(raw_target)
    should_resolve_discovery = (
        fetch_remote and detected.needs_remote_resolution and bool(detected.discovery_api_url)
    )
    meta_url = (
        _reasoning_engine_metadata_url(detected)
        if (fetch_remote and probe_metadata and detected.target_kind == "vertex_agent_engine")
        else None
    )
    if not should_resolve_discovery and not meta_url:
        return detected

    token = access_token or (token_provider() if token_provider else "")
    if not token:
        raise RuntimeError(
            "Verifying a Gemini Enterprise or Vertex AI Agent requires a GCP OAuth2 access token."
        )
    headers = {"Authorization": f"Bearer {token}"}
    if detected.user_project:
        headers["X-Goog-User-Project"] = detected.user_project

    if should_resolve_discovery and detected.discovery_api_url:
        with httpx.Client(timeout=20.0) as client:
            resp = client.get(detected.discovery_api_url, headers=headers)
            if resp.status_code != 200:
                raise RuntimeError(
                    f"Failed to resolve Gemini Enterprise agent ({resp.status_code}): {resp.text.strip()}"
                )
            payload = resp.json()
        return _resolve_discovery_agent_payload(detected, payload)

    assert meta_url is not None
    with httpx.Client(timeout=20.0) as client:
        resp = client.get(meta_url, headers=headers)
        if resp.status_code != 200:
            raise RuntimeError(
                f"Failed to verify Vertex AI Agent Engine ({resp.status_code}): {resp.text.strip()}"
            )
        payload = resp.json()
    return _apply_reasoning_engine_metadata(detected, payload)


async def resolve_endpoint_target_async(
    raw_target: str | None,
    *,
    fetch_remote: bool = True,
    probe_metadata: bool = False,
    async_token_provider: Callable[[], Any] | None = None,
    access_token: str | None = None,
) -> ResolvedEndpointTarget:
    """Async variant of `resolve_endpoint_target_sync` for FastAPI & async eval runner."""
    detected = detect_endpoint_target(raw_target)
    should_resolve_discovery = (
        fetch_remote and detected.needs_remote_resolution and bool(detected.discovery_api_url)
    )
    meta_url = (
        _reasoning_engine_metadata_url(detected)
        if (fetch_remote and probe_metadata and detected.target_kind == "vertex_agent_engine")
        else None
    )
    if not should_resolve_discovery and not meta_url:
        return detected

    token = access_token
    if not token and async_token_provider is not None:
        token = await async_token_provider()
    if not token:
        raise RuntimeError(
            "Verifying a Gemini Enterprise or Vertex AI Agent requires a GCP OAuth2 access token."
        )
    headers = {"Authorization": f"Bearer {token}"}
    if detected.user_project:
        headers["X-Goog-User-Project"] = detected.user_project

    if should_resolve_discovery and detected.discovery_api_url:
        async with httpx.AsyncClient(timeout=20.0) as client:
            resp = await client.get(detected.discovery_api_url, headers=headers)
            if resp.status_code != 200:
                raise RuntimeError(
                    f"Failed to resolve Gemini Enterprise agent ({resp.status_code}): {resp.text.strip()}"
                )
            payload = resp.json()
        return _resolve_discovery_agent_payload(detected, payload)

    assert meta_url is not None
    async with httpx.AsyncClient(timeout=20.0) as client:
        resp = await client.get(meta_url, headers=headers)
        if resp.status_code != 200:
            raise RuntimeError(
                f"Failed to verify Vertex AI Agent Engine ({resp.status_code}): {resp.text.strip()}"
            )
        payload = resp.json()
    return _apply_reasoning_engine_metadata(detected, payload)
