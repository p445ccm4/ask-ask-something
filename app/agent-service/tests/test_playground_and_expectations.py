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
from ask_workbench.ask_workbench_db import AskWorkbenchDB, merge_expected_fields
from ask_workbench.config import Settings
from ask_workbench.main import create_app


def _seed_project_and_suite(
    tmp_path: Path,
    *,
    endpoint: str = "https://example.run.app/chat",
    req_format: str = "gemini-contents",
    resp_mode: str = "sse",
) -> tuple[TestClient, str, str, Path]:
    dev_repo = tmp_path / "repo-dev"
    dev_repo.mkdir(parents=True, exist_ok=True)
    (dev_repo / ".git").mkdir(exist_ok=True)

    settings = Settings(data_dir=tmp_path / "data")
    app = create_app(settings)
    client = TestClient(app)

    proj_resp = client.post(
        "/projects",
        json={"name": "PlaygroundProj", "environments": {"dev": str(dev_repo)}},
    )
    assert proj_resp.status_code == 200
    pid = proj_resp.json()["project"]["id"]

    suite_resp = client.post(
        f"/projects/{pid}/eval/suites",
        json={
            "env": "dev",
            "name": "Playground Suite",
            "config": {
                "agent_name": "TestAgent",
                "endpoint": endpoint,
                "auth": {"mode": "none"},
                "request": {"format": req_format},
                "response": {"mode": resp_mode},
            },
            "rubric_md": "Be concise and accurate.",
            "is_default": True,
        },
    )
    assert suite_resp.status_code == 200
    sid = suite_resp.json()["suite"]["id"]
    return client, pid, sid, settings.data_dir / "ask_workbench.db"


def test_merge_expected_fields_and_optional_expectations(tmp_path: Path) -> None:
    assert merge_expected_fields({"expected": "Unified text"}) == "Unified text"
    # Authoritative empty "expected" overrides legacy fields
    assert (
        merge_expected_fields(
            {"expected": "", "expected_answer": "Legacy A", "expected_behavior": "Legacy B"}
        )
        == ""
    )
    assert (
        merge_expected_fields(
            {"expected_answer": "18 days", "expected_behavior": "Cite HR handbook"}
        )
        == "18 days\n\nCite HR handbook"
    )
    assert merge_expected_fields({"expected_answer": "Only answer"}) == "Only answer"
    assert merge_expected_fields({"expected_behavior": "Only behavior"}) == "Only behavior"

    client, pid, sid, db_path = _seed_project_and_suite(tmp_path)

    # POST /cases allows empty expectations (expectations are optional)
    optional_post = client.post(
        f"/projects/{pid}/eval/suites/{sid}/cases",
        json={"cases": [{"id": "C-OPT", "turns": [{"question": "Hi?", "expected": ""}]}]},
    )
    assert optional_post.status_code == 200
    assert optional_post.json()["upserted_count"] == 1

    # POST /cases still rejects missing question turns (HTTP 400)
    bad_no_q = client.post(
        f"/projects/{pid}/eval/suites/{sid}/cases",
        json={"cases": [{"id": "C-NOQ", "turns": [{"question": "   ", "expected": "x"}]}]},
    )
    assert bad_no_q.status_code == 400

    # POST /cases succeeds with unified "expected"
    good_post = client.post(
        f"/projects/{pid}/eval/suites/{sid}/cases",
        json={
            "cases": [
                {
                    "id": "C-OK",
                    "tags": ["smoke"],
                    "turns": [
                        {"question": "What is SLA?", "expected": "Response within 24 hours."},
                        {"question": "Follow up?", "expected": "Escalates to Tier 2."},
                    ],
                }
            ]
        },
    )
    assert good_post.status_code == 200
    assert good_post.json()["upserted_count"] == 1

    detail = client.get(f"/projects/{pid}/eval/suites/{sid}/cases/C-OK").json()["case"]
    assert detail["turns"][0]["expected"] == "Response within 24 hours."
    assert detail["turns"][1]["expected"] == "Escalates to Tier 2."

    # Legacy DB row auto-merges on read
    db = AskWorkbenchDB(db_path)
    db.upsert_cases(
        sid,
        [
            {
                "id": "C-LEGACY",
                "turns": [
                    {
                        "question": "Legacy Q",
                        "expected_answer": "Ans A",
                        "expected_behavior": "Beh B",
                    }
                ],
            }
        ],
    )
    legacy_detail = client.get(f"/projects/{pid}/eval/suites/{sid}/cases/C-LEGACY").json()["case"]
    assert legacy_detail["turns"][0]["expected"] == "Ans A\n\nBeh B"

    # PATCH /cases/{id} allows clearing expectation to empty and updating text
    clear_patch = client.patch(
        f"/projects/{pid}/eval/suites/{sid}/cases/C-OK",
        json={
            "turns": [
                {"question": "What is SLA?", "expected": "   "},
                {"question": "Follow up?", "expected": "Escalates to Tier 2."},
            ]
        },
    )
    assert clear_patch.status_code == 200
    assert clear_patch.json()["case"]["turns"][0]["expected"] == ""

    good_patch = client.patch(
        f"/projects/{pid}/eval/suites/{sid}/cases/C-OK",
        json={
            "turns": [
                {"question": "What is SLA?", "expected": "Response within 12 hours."},
                {"question": "Follow up?", "expected": "Escalates to Tier 2."},
            ]
        },
    )
    assert good_patch.status_code == 200
    patched_case = good_patch.json()["case"]
    assert patched_case["turns"][0]["expected"] == "Response within 12 hours."


@pytest.mark.asyncio
async def test_adk_tool_events_extracted_in_parse_and_execute_turn() -> None:
    tool_events: list[dict[str, Any]] = []
    partial_parts: list[str] = []
    final_parts: list[str] = []
    sources: list[Any] = []
    grounding: list[dict[str, Any]] = []

    sample_events = [
        {
            "author": "agent",
            "content": {
                "role": "model",
                "parts": [
                    {
                        "functionCall": {
                            "id": "call-1",
                            "name": "search_slides",
                            "args": {"query": "Q4 revenue"},
                        }
                    }
                ],
            },
        },
        {
            "author": "agent",
            "content": {
                "role": "model",
                "parts": [
                    {
                        "functionResponse": {
                            "id": "call-1",
                            "name": "search_slides",
                            "response": {"hits": 3},
                        }
                    }
                ],
            },
        },
        {
            "author": "agent",
            "partial": False,
            "content": {"role": "model", "parts": [{"text": "Found 3 slides."}]},
        },
    ]

    eval_runner._parse_adk_event(
        sample_events,
        partial_parts,
        final_parts,
        sources,
        grounding,
        tool_events=tool_events,
    )
    assert len(tool_events) == 2
    assert tool_events[0] == {
        "type": "tool_call",
        "name": "search_slides",
        "args": {"query": "Q4 revenue"},
        "id": "call-1",
        "call_id": "call-1",
    }
    assert tool_events[1]["type"] == "tool_result"
    assert tool_events[1]["name"] == "search_slides"
    assert tool_events[1]["call_id"] == "call-1"
    assert '"hits": 3' in tool_events[1]["result"]
    assert final_parts == ["Found 3 slides."]

    # Also verify execute_turn attaches raw_response.tool_events via HTTP ADK stream
    class MockHandler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            return

        def do_POST(self) -> None:
            payload_bytes = "\n".join(
                f"data: {json.dumps(ev)}" for ev in sample_events
            ).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Content-Length", str(len(payload_bytes)))
            self.end_headers()
            self.wfile.write(payload_bytes)

    server = ThreadingHTTPServer(("127.0.0.1", 0), MockHandler)
    port = server.server_address[1]
    t = threading.Thread(target=server.serve_forever, daemon=True)
    t.start()
    try:
        async with httpx.AsyncClient() as http_client:
            res = await eval_runner.execute_turn(
                history_turns=[],
                question="Find Q4 slides",
                client=http_client,
                config={
                    "endpoint": f"http://127.0.0.1:{port}/v1/reasoningEngines/1:streamQuery?alt=sse",
                    "auth": {"mode": "none"},
                    "request": {"format": "adk-reasoning-engine"},
                    "response": {"mode": "adk-stream"},
                },
                session_id="sess-1",
                user_id="tester",
            )
        raw = res["raw_response"]
        assert raw["text"] == "Found 3 slides."
        assert len(raw["tool_events"]) == 2
        assert raw["tool_events"][0]["name"] == "search_slides"
    finally:
        server.shutdown()
        server.server_close()


def test_playground_stream_session_judge_and_promote_flow(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    observed_calls: list[dict[str, Any]] = []
    lock = threading.Lock()

    class MockAgentServer(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            return

        def do_POST(self) -> None:
            length = int(self.headers.get("Content-Length") or 0)
            body = json.loads(self.rfile.read(length).decode("utf-8"))
            parsed = urlparse(self.path)
            with lock:
                observed_calls.append({"path": parsed.path, "body": body})

            if parsed.path.endswith(":query"):
                method = body.get("class_method")
                if method == "create_session":
                    data = json.dumps({"output": {"id": "pg-sess-42"}}).encode("utf-8")
                elif method == "delete_session":
                    data = json.dumps({"output": {}}).encode("utf-8")
                else:
                    data = json.dumps({}).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
                return

            events = [
                {
                    "author": "agent",
                    "content": {
                        "role": "model",
                        "parts": [
                            {
                                "functionCall": {
                                    "id": "fc-1",
                                    "name": "lookup_policy",
                                    "args": {"topic": "leave"},
                                }
                            }
                        ],
                    },
                },
                {
                    "author": "agent",
                    "content": {
                        "role": "model",
                        "parts": [
                            {
                                "functionResponse": {
                                    "id": "fc-1",
                                    "name": "lookup_policy",
                                    "response": {"days": 18},
                                }
                            }
                        ],
                    },
                },
                {
                    "author": "agent",
                    "partial": True,
                    "content": {"role": "model", "parts": [{"text": "You receive "}]},
                },
                {
                    "author": "agent",
                    "partial": True,
                    "content": {"role": "model", "parts": [{"text": "18 days."}]},
                },
                {
                    "author": "agent",
                    "partial": False,
                    "content": {
                        "role": "model",
                        "parts": [{"text": "You receive 18 days."}],
                    },
                    "grounding_metadata": {
                        "grounding_chunks": [
                            {"retrieved_context": {"title": "HR_Handbook.pdf"}}
                        ]
                    },
                },
            ]
            body_bytes = "\n".join(f"data: {json.dumps(e)}" for e in events).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Content-Length", str(len(body_bytes)))
            self.end_headers()
            self.wfile.write(body_bytes)

    server = ThreadingHTTPServer(("127.0.0.1", 0), MockAgentServer)
    port = server.server_address[1]
    t = threading.Thread(target=server.serve_forever, daemon=True)
    t.start()

    try:
        client, pid, sid, _ = _seed_project_and_suite(
            tmp_path,
            endpoint=f"http://127.0.0.1:{port}/v1/projects/p/locations/us/reasoningEngines/1:streamQuery?alt=sse",
            req_format="adk-reasoning-engine",
            resp_mode="adk-stream",
        )

        # 1. Stream turn 1 via /playground/chat SSE endpoint
        sse_events: list[dict[str, Any]] = []
        with client.stream(
            "POST",
            f"/projects/{pid}/eval/suites/{sid}/playground/chat",
            json={
                "env": "dev",
                "question": "How many annual leave days?",
                "history": [],
            },
        ) as resp:
            assert resp.status_code == 200
            for raw_line in resp.iter_lines():
                line = raw_line.strip()
                if line.startswith("data:"):
                    sse_events.append(json.loads(line[len("data:") :].strip()))

        types = [e["type"] for e in sse_events]
        assert "session" in types
        assert "tool_event" in types
        assert "sources" in types
        assert "delta" in types
        assert types[-1] == "done"

        deltas = "".join(e["text"] for e in sse_events if e["type"] == "delta")
        assert deltas == "You receive 18 days."

        done_ev = sse_events[-1]
        assert done_ev["session_id"] == "pg-sess-42"
        raw_resp = done_ev["raw_response"]
        assert raw_resp["text"] == "You receive 18 days."
        assert raw_resp["sources"] == ["HR_Handbook.pdf"]
        assert len(raw_resp["tool_events"]) == 2

        # 2. Close session with DELETE query parameters
        del_resp = client.delete(
            f"/projects/{pid}/eval/suites/{sid}/playground/session",
            params={"session_id": "pg-sess-42", "user_id": done_ev["user_id"], "env": "dev"},
        )
        assert del_resp.status_code == 200
        assert any(
            c["body"].get("class_method") == "delete_session"
            and c["body"].get("input", {}).get("session_id") == "pg-sess-42"
            for c in observed_calls
        )

        # 3. Configure mock Gemini judge client/evaluator
        async def _fake_get_judge_client(_judge_cfg: dict[str, Any]) -> object:
            return object()

        evaluated_turns: list[dict[str, Any]] = []

        async def _fake_eval_turn(
            record: dict[str, Any], **kwargs: Any
        ) -> dict[str, Any]:
            evaluated_turns.append(record)
            return {
                "status": "PASS",
                "score": 1.0,
                "notes": f"Called lookup_policy. Matched expectation: {record['expected']}",
            }

        monkeypatch.setattr(eval_runner, "_get_judge_client_async", _fake_get_judge_client)
        monkeypatch.setattr(eval_runner, "evaluate_turn_result", _fake_eval_turn)

        # 3a. Judge succeeds when NO turn has expectations (falls back to suite rubric / general quality)
        evaluated_turns.clear()
        rubric_only_judge = client.post(
            f"/projects/{pid}/eval/suites/{sid}/playground/judge",
            json={
                "env": "dev",
                "turns": [
                    {
                        "turn": 1,
                        "question": "How many annual leave days?",
                        "expected": "",
                        "raw_response": raw_resp,
                    }
                ],
            },
        )
        assert rubric_only_judge.status_code == 200
        rubric_judged = rubric_only_judge.json()
        assert len(evaluated_turns) == 1
        assert rubric_judged["eval_review"]["status"] == "PASS"
        assert rubric_judged["turns"][0]["eval_review"]["status"] == "PASS"

        # 3b. Multi-turn Judge skips empty-expectation turns without penalty when another turn has expectations
        evaluated_turns.clear()
        mixed_judge = client.post(
            f"/projects/{pid}/eval/suites/{sid}/playground/judge",
            json={
                "env": "dev",
                "case_id": "PG-MIXED",
                "turns": [
                    {
                        "turn": 1,
                        "question": "Warmup question",
                        "expected": "",
                        "raw_response": raw_resp,
                    },
                    {
                        "turn": 2,
                        "question": "How many annual leave days?",
                        "expected": "Must state 18 days from HR handbook.",
                        "raw_response": raw_resp,
                    },
                ],
            },
        )
        assert mixed_judge.status_code == 200
        mixed_judged = mixed_judge.json()
        assert len(evaluated_turns) == 1
        assert evaluated_turns[0]["turn"] == 2
        assert mixed_judged["turns"][0]["eval_review"] is None
        assert mixed_judged["turns"][1]["eval_review"]["status"] == "PASS"
        assert mixed_judged["eval_review"]["status"] == "PASS"
        assert mixed_judged["eval_review"]["score"] == 1.0

        # 4. Judge succeeds when expectations are non-empty
        evaluated_turns.clear()
        good_judge = client.post(
            f"/projects/{pid}/eval/suites/{sid}/playground/judge",
            json={
                "env": "dev",
                "case_id": "PG-001",
                "turns": [
                    {
                        "turn": 1,
                        "question": "How many annual leave days?",
                        "expected": "Must state 18 days from HR handbook.",
                        "raw_response": raw_resp,
                    }
                ],
            },
        )
        assert good_judge.status_code == 200
        judged = good_judge.json()
        assert judged["eval_review"]["status"] == "PASS"
        assert judged["eval_review"]["score"] == 1.0
        assert judged["turns"][0]["eval_review"]["status"] == "PASS"

        # 5. Promote succeeds WITHOUT expectations and WITHOUT AI Review, creating a PENDING_REVIEW job_id
        unreviewed_promote = client.post(
            f"/projects/{pid}/eval/suites/{sid}/playground/promote",
            json={
                "env": "dev",
                "case_id": "PG-UNREV",
                "triggered_by": "qa.tester@example.com",
                "turns": [
                    {
                        "turn": 1,
                        "question": "How many annual leave days?",
                        "expected": "   ",
                        "raw_response": raw_resp,
                    }
                ],
            },
        )
        assert unreviewed_promote.status_code == 200
        unrev_body = unreviewed_promote.json()
        assert unrev_body["job_id"] and unrev_body["job_id"].startswith("eval_")
        assert unrev_body["case"]["id"] == "PG-UNREV"
        assert unrev_body["case"]["eval_review"]["status"] == "PENDING"
        assert unrev_body["case"]["job_id"] == unrev_body["job_id"]

        unrev_runs = client.get(f"/projects/{pid}/eval/suites/{sid}/runs").json()["runs"]
        matching_unrev_run = next(r for r in unrev_runs if r["job_id"] == unrev_body["job_id"])
        assert matching_unrev_run["status"] == "completed"
        assert matching_unrev_run["triggered_by"] == "qa.tester@example.com"

        # 6. Promote succeeds with AI Review and saves job_id + result snapshot + tool_events into SQLite
        good_promote = client.post(
            f"/projects/{pid}/eval/suites/{sid}/playground/promote",
            json={
                "env": "dev",
                "case_id": "PG-001",
                "tags": ["playground"],
                "triggered_by": "alice@example.com",
                "eval_review": judged["eval_review"],
                "turns": judged["turns"],
            },
        )
        assert good_promote.status_code == 200
        good_body = good_promote.json()
        assert good_body["job_id"] and good_body["job_id"].startswith("eval_")
        promoted_case = good_body["case"]
        assert promoted_case["id"] == "PG-001"
        assert promoted_case["eval_review"]["status"] == "PASS"
        assert len(promoted_case["turns"][0]["raw_response"]["tool_events"]) == 2
        assert good_body["summary"]["pass_count"] == 1

        runs_after_good = client.get(f"/projects/{pid}/eval/suites/{sid}/runs").json()["runs"]
        matching_good_run = next(r for r in runs_after_good if r["job_id"] == good_body["job_id"])
        assert matching_good_run["status"] == "completed"
        assert matching_good_run["triggered_by"] == "alice@example.com"
        assert matching_good_run["case_ids_filter"] == "PG-001"

        # 7. Duplicate ID returns 409 unless overwrite=True
        dup_promote = client.post(
            f"/projects/{pid}/eval/suites/{sid}/playground/promote",
            json={
                "env": "dev",
                "case_id": "PG-001",
                "overwrite": False,
                "turns": judged["turns"],
            },
        )
        assert dup_promote.status_code == 409

        overwrite_promote = client.post(
            f"/projects/{pid}/eval/suites/{sid}/playground/promote",
            json={
                "env": "dev",
                "case_id": "PG-001",
                "overwrite": True,
                "eval_review": judged["eval_review"],
                "turns": judged["turns"],
            },
        )
        assert overwrite_promote.status_code == 200
        assert overwrite_promote.json()["job_id"].startswith("eval_")

        fetched = client.get(f"/projects/{pid}/eval/suites/{sid}/cases/PG-001")
        assert fetched.status_code == 200
        assert fetched.json()["case"]["eval_review"]["status"] == "PASS"
    finally:
        server.shutdown()
        server.server_close()


def test_playground_attachments_preserved_through_chat_judge_and_promote(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    observed_bodies: list[dict[str, Any]] = []

    class MockAttachmentAgent(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            return

        def do_POST(self) -> None:
            length = int(self.headers.get("Content-Length") or 0)
            body = json.loads(self.rfile.read(length).decode("utf-8"))
            observed_bodies.append(body)
            payload = (
                "data: "
                + json.dumps({"text": "Read brief.png."})
                + "\n\n"
            ).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

    server = ThreadingHTTPServer(("127.0.0.1", 0), MockAttachmentAgent)
    port = server.server_address[1]
    t = threading.Thread(target=server.serve_forever, daemon=True)
    t.start()

    try:
        client, pid, sid, _ = _seed_project_and_suite(
            tmp_path,
            endpoint=f"http://127.0.0.1:{port}/chat",
            req_format="gemini-contents",
            resp_mode="sse",
        )

        # Upload a PNG fixture
        png_bytes = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR"
        up_resp = client.post(
            f"/projects/{pid}/eval/fixtures",
            files={"file": ("brief.png", png_bytes, "image/png")},
            data={"suite_id": sid},
        )
        assert up_resp.status_code == 200
        fx = up_resp.json()["fixture"]
        att = {
            "name": fx["name"],
            "mime_type": fx["mime_type"],
            "fixture_id": fx["fixture_id"],
            "url": fx["url"],
            "size_bytes": fx["size_bytes"],
        }

        # Stream attachment-only turn via playground/chat
        sse_events: list[dict[str, Any]] = []
        with client.stream(
            "POST",
            f"/projects/{pid}/eval/suites/{sid}/playground/chat",
            json={"env": "dev", "question": "", "attachments": [att], "history": []},
        ) as resp:
            assert resp.status_code == 200
            for raw_line in resp.iter_lines():
                line = raw_line.strip()
                if line.startswith("data:"):
                    sse_events.append(json.loads(line[len("data:") :].strip()))

        assert sse_events[-1]["type"] == "done"
        raw_resp = sse_events[-1]["raw_response"]
        assert raw_resp["text"] == "Read brief.png."

        # Verify inline_data part was forwarded to the target agent
        assert len(observed_bodies) == 1
        user_parts = observed_bodies[0]["contents"][-1]["parts"]
        assert any(
            isinstance(p, dict) and "inline_data" in p and p["inline_data"]["mime_type"] == "image/png"
            for p in user_parts
        )

        # Judge sees _runtime_attachments and returns clean attachments metadata
        seen_runtime_atts: list[Any] = []

        async def _fake_get_judge_client(_judge_cfg: dict[str, Any]) -> object:
            return object()

        async def _fake_eval_turn(record: dict[str, Any], **kwargs: Any) -> dict[str, Any]:
            seen_runtime_atts.append(record.get("_runtime_attachments"))
            return {
                "status": "PASS",
                "score": 1.0,
                "notes": "Inspected image and confirmed brief.png.",
            }

        monkeypatch.setattr(eval_runner, "_get_judge_client_async", _fake_get_judge_client)
        monkeypatch.setattr(eval_runner, "evaluate_turn_result", _fake_eval_turn)

        judge_resp = client.post(
            f"/projects/{pid}/eval/suites/{sid}/playground/judge",
            json={
                "env": "dev",
                "case_id": "PG-ATT-1",
                "turns": [
                    {
                        "turn": 1,
                        "question": "[Attached brief.png]",
                        "expected": "Confirm brief.png contents.",
                        "attachments": [att],
                        "raw_response": raw_resp,
                    }
                ],
            },
        )
        assert judge_resp.status_code == 200
        assert len(seen_runtime_atts) == 1
        assert seen_runtime_atts[0][0]["data_b64"]
        judged = judge_resp.json()
        assert "_runtime_attachments" not in judged["turns"][0]
        assert judged["turns"][0]["attachments"][0]["fixture_id"] == fx["fixture_id"]

        # Promote preserves attachments on saved case
        promote_resp = client.post(
            f"/projects/{pid}/eval/suites/{sid}/playground/promote",
            json={
                "env": "dev",
                "case_id": "PG-ATT-1",
                "eval_review": judged["eval_review"],
                "turns": judged["turns"],
            },
        )
        assert promote_resp.status_code == 200
        saved_case = promote_resp.json()["case"]
        assert saved_case["turns"][0]["attachments"][0]["fixture_id"] == fx["fixture_id"]

        # GET /projects/{id}/eval/fixtures returns uploaded fixtures
        fx_list_resp = client.get(f"/projects/{pid}/eval/fixtures")
        assert fx_list_resp.status_code == 200
        assert any(
            item["fixture_id"] == fx["fixture_id"]
            for item in fx_list_resp.json()["fixtures"]
        )
    finally:
        server.shutdown()
        server.server_close()


def test_patch_case_tags_attachments_and_promote_sort_order(
    tmp_path: Path,
) -> None:
    client, pid, sid, _ = _seed_project_and_suite(tmp_path)

    # Seed two cases so sort_order matters
    post_resp = client.post(
        f"/projects/{pid}/eval/suites/{sid}/cases",
        json={
            "cases": [
                {
                    "id": "C-FIRST",
                    "sort_order": 0,
                    "tags": ["smoke"],
                    "turns": [
                        {
                            "question": "Check brief.png",
                            "expected": "Summarize brief.png",
                            "attachments": [{"name": "brief.png", "fixture_id": "fx_1"}],
                        },
                        {
                            "question": "Export deck",
                            "expected": "Export .pptx",
                        },
                    ],
                },
                {
                    "id": "C-SECOND",
                    "sort_order": 1,
                    "tags": ["regression"],
                    "turns": [{"question": "Second Q", "expected": "Second Exp"}],
                },
            ]
        },
    )
    assert post_resp.status_code == 200

    # 1. Tag-only PATCH leaves turns and attachments intact
    tag_patch = client.patch(
        f"/projects/{pid}/eval/suites/{sid}/cases/C-FIRST",
        json={"tags": ["smoke", "multimodal"]},
    )
    assert tag_patch.status_code == 200
    c1 = tag_patch.json()["case"]
    assert c1["tags"] == ["smoke", "multimodal"]
    assert len(c1["turns"]) == 2
    assert c1["turns"][0]["attachments"][0]["fixture_id"] == "fx_1"

    # 2. Updating expected on Turn 1 without sending attachments preserves them
    turn_patch = client.patch(
        f"/projects/{pid}/eval/suites/{sid}/cases/C-FIRST",
        json={
            "turns": [
                {"turn": 1, "question": "Check brief.png v2", "expected": "New Exp 1"},
                {
                    "turn": 2,
                    "question": "Export deck",
                    "expected": "Export .pptx",
                },
            ]
        },
    )
    assert turn_patch.status_code == 200
    c1_after = turn_patch.json()["case"]
    assert c1_after["turns"][0]["question"] == "Check brief.png v2"
    assert c1_after["turns"][0]["expected"] == "New Exp 1"
    assert c1_after["turns"][0]["attachments"][0]["fixture_id"] == "fx_1"
    assert "assertions" not in c1_after["turns"][0]

    # 3. Updating turns explicitly trims turn count while preserving case
    trim_patch = client.patch(
        f"/projects/{pid}/eval/suites/{sid}/cases/C-FIRST",
        json={
            "turns": [
                {
                    "turn": 1,
                    "question": "Check brief.png v2",
                    "expected": "New Exp 1",
                    "attachments": [{"name": "brief.png", "fixture_id": "fx_1"}],
                }
            ]
        },
    )
    assert trim_patch.status_code == 200
    c1_trimmed = trim_patch.json()["case"]
    assert len(c1_trimmed["turns"]) == 1

    # 4. Promote with overwrite=True preserves C-FIRST's original sort_order (0)
    overwrite_resp = client.post(
        f"/projects/{pid}/eval/suites/{sid}/playground/promote",
        json={
            "env": "dev",
            "case_id": "C-FIRST",
            "overwrite": True,
            "tags": ["smoke", "multimodal"],
            "turns": [
                {
                    "turn": 1,
                    "question": "Check brief.png v2",
                    "expected": "New Exp 1",
                    "attachments": [{"name": "brief.png", "fixture_id": "fx_1"}],
                },
                {
                    "turn": 2,
                    "question": "Follow up turn",
                    "expected": "Follow up exp",
                },
            ],
        },
    )
    assert overwrite_resp.status_code == 200
    promoted = overwrite_resp.json()["case"]
    assert promoted["sort_order"] == 0
    assert len(promoted["turns"]) == 2


