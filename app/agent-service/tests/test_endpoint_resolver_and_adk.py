from __future__ import annotations

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import threading
from typing import Any
from urllib.parse import urlparse

from fastapi.testclient import TestClient
import httpx
import pytest

from ask_workbench import eval_runner
from ask_workbench.ask_workbench_db import AskWorkbenchDB
from ask_workbench.config import Settings
from ask_workbench.endpoint_resolver import (
    detect_endpoint_target,
    resolve_endpoint_target_async,
)
from ask_workbench.main import create_app


def test_detect_endpoint_target_platforms() -> None:
    cr = detect_endpoint_target("https://my-agent-xyz.a.run.app/chat")
    assert cr.target_kind == "cloud_run"
    assert cr.auth_mode == "gcloud-id-token"
    assert cr.request_format == "gemini-contents"
    assert cr.response_mode == "sse"

    local = detect_endpoint_target("localhost:8080/chat")
    assert local.target_kind == "local"
    assert local.normalized_endpoint == "http://localhost:8080/chat"
    assert local.auth_mode == "none"

    wb = detect_endpoint_target("https://8080-ws-123.cluster.cloudworkstations.dev/chat")
    assert wb.target_kind == "workbench"
    assert wb.auth_mode == "none"

    re_direct = detect_endpoint_target(
        "projects/207977305026/locations/us-central1/reasoningEngines/1831851517938761728"
    )
    assert re_direct.target_kind == "vertex_agent_engine"
    assert (
        re_direct.normalized_endpoint
        == "https://us-central1-aiplatform.googleapis.com/v1/projects/207977305026/locations/us-central1/reasoningEngines/1831851517938761728:streamQuery?alt=sse"
    )
    assert re_direct.auth_mode == "gcloud-access-token"
    assert re_direct.request_format == "adk-reasoning-engine"
    assert re_direct.response_mode == "adk-stream"

    re_query = detect_endpoint_target(
        "https://us-central1-aiplatform.googleapis.com/v1/projects/207977305026/locations/us-central1/reasoningEngines/1831851517938761728:query"
    )
    assert re_query.target_kind == "vertex_agent_engine"
    assert re_query.response_mode == "adk-json"

    ve_console = detect_endpoint_target(
        "https://console.cloud.google.com/vertex-ai/agents/agent-engines/locations/us-central1/agent-engines/1831851517938761728?project=gcp-prj-appl-gem-dev"
    )
    assert ve_console.target_kind == "vertex_agent_engine"
    assert (
        ve_console.reasoning_engine_resource
        == "projects/gcp-prj-appl-gem-dev/locations/us-central1/reasoningEngines/1831851517938761728"
    )

    ge_console = detect_endpoint_target(
        "https://console.cloud.google.com/gemini-enterprise/locations/us/engines/andrew-testing-project_1794988674150/agentic/agents/8811782843636136239/details?project=gcp-prj-appl-gem-dev"
    )
    assert ge_console.target_kind == "gemini_enterprise"
    assert ge_console.needs_remote_resolution is True
    assert (
        ge_console.discovery_api_url
        == "https://us-discoveryengine.googleapis.com/v1alpha/projects/gcp-prj-appl-gem-dev/locations/us/collections/default_collection/engines/andrew-testing-project_1794988674150/assistants/default_assistant/agents/8811782843636136239"
    )

    with pytest.raises(ValueError, match="project"):
        detect_endpoint_target(
            "https://console.cloud.google.com/gemini-enterprise/locations/us/engines/app1/agentic/agents/123/details"
        )


@pytest.mark.asyncio
async def test_resolve_endpoint_target_async_gemini_enterprise(monkeypatch: pytest.MonkeyPatch) -> None:
    ge_url = (
        "https://console.cloud.google.com/gemini-enterprise/locations/us/engines/"
        "andrew-testing-project_1794988674150/agentic/agents/8811782843636136239/details"
        "?project=gcp-prj-appl-gem-dev"
    )

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.headers.get("Authorization") == "Bearer mock-access-token"
        assert request.headers.get("X-Goog-User-Project") == "gcp-prj-appl-gem-dev"
        return httpx.Response(
            200,
            json={
                "displayName": "powerpoint_generator_poc",
                "adkAgentDefinition": {
                    "provisionedReasoningEngine": {
                        "reasoningEngine": "projects/207977305026/locations/us-central1/reasoningEngines/1831851517938761728"
                    }
                },
            },
        )

    transport = httpx.MockTransport(handler)
    orig_async_client = httpx.AsyncClient

    class PatchedAsyncClient(orig_async_client):
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            kwargs["transport"] = transport
            super().__init__(*args, **kwargs)

    monkeypatch.setattr(httpx, "AsyncClient", PatchedAsyncClient)

    resolved = await resolve_endpoint_target_async(
        ge_url,
        access_token="mock-access-token",
    )
    assert resolved.display_name == "powerpoint_generator_poc"
    assert (
        resolved.normalized_endpoint
        == "https://us-central1-aiplatform.googleapis.com/v1/projects/207977305026/locations/us-central1/reasoningEngines/1831851517938761728:streamQuery?alt=sse"
    )
    assert resolved.auth_mode == "gcloud-access-token"
    assert resolved.request_format == "adk-reasoning-engine"
    assert resolved.response_mode == "adk-stream"


def test_load_suite_eval_config_autodetect_and_legacy_preserve(tmp_path: Path) -> None:
    db = AskWorkbenchDB(tmp_path / "test.db")
    db.create_project(
        "Proj A",
        {"dev": str(tmp_path)},
        project_id="proj-a",
        active_env="dev",
    )

    # Auto-detect suite
    db.upsert_suite(
        "proj-a",
        "dev",
        "Auto ADK Suite",
        suite_id="proj-a__dev__auto",
        config={
            "endpoint": "projects/207977305026/locations/us-central1/reasoningEngines/1831851517938761728",
            "auth": {"mode": "auto"},
            "request": {"format": "auto"},
            "response": {"mode": "auto"},
        },
        rubric_md="",
        is_default=True,
    )
    loaded_auto, _ = eval_runner.load_suite_eval_config(db_path=db.db_path, suite_id="proj-a__dev__auto")
    assert loaded_auto["auth"]["mode"] == "gcloud-access-token"
    assert loaded_auto["request"]["format"] == "adk-reasoning-engine"
    assert loaded_auto["response"]["mode"] == "adk-stream"
    assert loaded_auto["endpoint"].endswith(":streamQuery?alt=sse")

    # Legacy explicit config stays intact
    db.upsert_suite(
        "proj-a",
        "dev",
        "Legacy Cloud Run",
        suite_id="proj-a__dev__legacy",
        config={
            "endpoint": "https://legacy-service.a.run.app/chat",
            "auth": {"mode": "gcloud-id-token"},
            "request": {"format": "openai-messages"},
            "response": {"mode": "json"},
        },
        rubric_md="",
        is_default=False,
    )
    loaded_legacy, _ = eval_runner.load_suite_eval_config(db_path=db.db_path, suite_id="proj-a__dev__legacy")
    assert loaded_legacy["auth"]["mode"] == "gcloud-id-token"
    assert loaded_legacy["request"]["format"] == "openai-messages"
    assert loaded_legacy["response"]["mode"] == "json"


@pytest.mark.asyncio
async def test_run_eval_batch_adk_reasoning_engine_multi_turn_mock(tmp_path: Path) -> None:
    """Verify full ADK lifecycle: create_session -> multi-turn async_stream_query -> get_session -> delete_session."""
    calls: list[dict[str, Any]] = []
    lock = threading.Lock()

    class MockADKHandler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            return

        def do_POST(self) -> None:
            length = int(self.headers.get("Content-Length") or 0)
            body = json.loads(self.rfile.read(length).decode("utf-8"))
            parsed = urlparse(self.path)
            auth = self.headers.get("Authorization")
            method = body.get("class_method")
            with lock:
                calls.append({"path": parsed.path, "query": parsed.query, "method": method, "body": body, "auth": auth})

            if parsed.path.endswith(":query"):
                if method == "create_session":
                    resp = {"output": {"id": "sess-xyz-999"}}
                    data = json.dumps(resp).encode("utf-8")
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(data)))
                    self.end_headers()
                    self.wfile.write(data)
                    return
                if method == "get_session":
                    data = json.dumps({"output": {"id": "sess-xyz-999", "state": {}}}).encode("utf-8")
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(data)))
                    self.end_headers()
                    self.wfile.write(data)
                    return
                if method == "delete_session":
                    data = json.dumps({"output": {}}).encode("utf-8")
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(data)))
                    self.end_headers()
                    self.wfile.write(data)
                    return

            if parsed.path.endswith(":streamQuery"):
                inp = body.get("input") or {}
                msg = inp.get("message", "")
                sid = inp.get("session_id")
                events = [
                    # Thought chunk must be ignored
                    {
                        "author": "agent",
                        "partial": False,
                        "content": {"role": "model", "parts": [{"text": "Internal thought...", "thought": True}]},
                    },
                    # Streaming partial chunk
                    {
                        "author": "agent",
                        "partial": True,
                        "content": {"role": "model", "parts": [{"text": f"Partial ({sid}): "}]},
                    },
                    # Final consolidated non-partial event must supersede partial chunks without duplication
                    {
                        "author": "agent",
                        "partial": False,
                        "content": {
                            "role": "model",
                            "parts": [{"text": f"Answer for [{msg}] in session {sid}"}],
                        },
                        "grounding_metadata": {
                            "grounding_chunks": [
                                {"web": {"uri": "https://example.com/slides", "title": "Slides Ref"}}
                            ]
                        },
                    },
                ]
                payload = "\n".join(f"data: {json.dumps(ev)}\n" for ev in events).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)
                return

            self.send_response(404)
            self.end_headers()

    server = ThreadingHTTPServer(("127.0.0.1", 0), MockADKHandler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()

    try:
        base_re = f"http://127.0.0.1:{port}/v1/projects/123/locations/us-central1/reasoningEngines/456"
        input_file = tmp_path / "input.json"
        output_file = tmp_path / "output.json"
        input_file.write_text(
            json.dumps(
                [
                    {
                        "id": "TC001",
                        "turns": [
                            {"question": "Turn 1 hello", "expected_answer": "greet"},
                            {"question": "Turn 2 follow-up", "expected_answer": "follow"},
                        ],
                    }
                ]
            ),
            encoding="utf-8",
        )

        cfg = {
            "agent_name": "MockADK",
            "endpoint": f"{base_re}:streamQuery?alt=sse",
            "auth": {"mode": "gcloud-access-token"},
            "request": {"format": "adk-reasoning-engine"},
            "response": {"mode": "adk-stream"},
            "concurrency": 1,
            "timeout_seconds": 10,
        }
        results = await eval_runner.run_eval_batch(
            config=cfg,
            input_path=input_file,
            output_path=output_file,
            explicit_token="test-token-123",
            evaluate=False,
        )
    finally:
        server.shutdown()
        server.server_close()

    assert len(results) == 1
    turns = results[0]["turns"]
    assert len(turns) == 2
    assert turns[0]["raw_response"]["text"] == "Answer for [Turn 1 hello] in session sess-xyz-999"
    assert turns[1]["raw_response"]["text"] == "Answer for [Turn 2 follow-up] in session sess-xyz-999"
    assert "Internal thought" not in turns[0]["raw_response"]["text"]
    assert "Partial" not in turns[0]["raw_response"]["text"]
    assert len(turns[0]["raw_response"]["sources"]) == 1

    methods = [c["method"] for c in calls]
    assert methods == [
        "create_session",
        "async_stream_query",
        "async_stream_query",
        "get_session",
        "delete_session",
    ]
    assert all(c["auth"] == "Bearer test-token-123" for c in calls)


def test_resolve_endpoint_api_route(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    app = create_app(Settings(data_dir=tmp_path / "data"))
    client = TestClient(app)

    # Local detection (probe=False skips remote HTTP)
    res1 = client.post(
        "/eval/resolve-endpoint",
        json={
            "target": "projects/207977305026/locations/us-central1/reasoningEngines/1831851517938761728",
            "probe": False,
        },
    )
    assert res1.status_code == 200
    body1 = res1.json()["resolved"]
    assert body1["target_kind"] == "vertex_agent_engine"
    assert body1["auth_mode"] == "gcloud-access-token"

    # Remote resolution mocked for both Discovery Engine & Vertex Reasoning Engine metadata
    from ask_workbench import main as main_mod

    monkeypatch.setattr(main_mod, "get_gcloud_access_token", lambda *a, **k: "tok-123")
    monkeypatch.setattr(eval_runner, "get_gcloud_access_token", lambda *a, **k: "tok-123")

    seen_urls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        seen_urls.append(url)
        if "discoveryengine.googleapis.com" in url:
            return httpx.Response(
                200,
                json={
                    "displayName": "powerpoint_generator_poc",
                    "adkAgentDefinition": {
                        "provisionedReasoningEngine": {
                            "reasoningEngine": "projects/207977305026/locations/us-central1/reasoningEngines/1831851517938761728"
                        }
                    },
                },
            )
        if url == "https://us-central1-aiplatform.googleapis.com/v1/projects/207977305026/locations/us-central1/reasoningEngines/1831851517938761728":
            return httpx.Response(
                200,
                json={
                    "name": "projects/207977305026/locations/us-central1/reasoningEngines/1831851517938761728",
                    "displayName": "powerpoint_generator_v5_poc",
                },
            )
        return httpx.Response(404, json={"error": "unexpected url"})

    transport = httpx.MockTransport(handler)
    orig_async_client = httpx.AsyncClient

    class PatchedAsyncClient(orig_async_client):
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            kwargs["transport"] = transport
            super().__init__(*args, **kwargs)

    monkeypatch.setattr(httpx, "AsyncClient", PatchedAsyncClient)

    res2 = client.post(
        "/eval/resolve-endpoint",
        json={
            "target": "https://console.cloud.google.com/gemini-enterprise/locations/us/engines/app1/agentic/agents/999/details?project=my-proj",
            "probe": True,
        },
    )
    assert res2.status_code == 200
    body2 = res2.json()["resolved"]
    assert body2["display_name"] == "powerpoint_generator_poc"
    assert (
        body2["reasoning_engine_resource"]
        == "projects/207977305026/locations/us-central1/reasoningEngines/1831851517938761728"
    )

    res3 = client.post(
        "/eval/resolve-endpoint",
        json={
            "target": "https://us-central1-aiplatform.googleapis.com/v1/projects/207977305026/locations/us-central1/reasoningEngines/1831851517938761728:streamQuery?alt=sse",
            "probe": True,
        },
    )
    assert res3.status_code == 200
    body3 = res3.json()["resolved"]
    assert body3["display_name"] == "powerpoint_generator_v5_poc"
    assert (
        body3["reasoning_engine_resource"]
        == "projects/207977305026/locations/us-central1/reasoningEngines/1831851517938761728"
    )
    assert (
        "https://us-central1-aiplatform.googleapis.com/v1/projects/207977305026/locations/us-central1/reasoningEngines/1831851517938761728"
        in seen_urls
    )
