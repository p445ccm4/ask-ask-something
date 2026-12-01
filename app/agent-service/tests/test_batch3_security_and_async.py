from __future__ import annotations

import asyncio
from io import BytesIO
import json
import os
from pathlib import Path
import time
from typing import Any
import zipfile

from fastapi.testclient import TestClient
from google.antigravity import types as ag_types
from google.antigravity.hooks import hooks as ag_hooks, policy as ag_policy
import httpx
import pytest

from ag_workbench.approval_broker import ApprovalBroker
from ag_workbench.artifacts import AG_ARTIFACTS_DIR_NAME
from ag_workbench.store import ArtifactRecord
from ask_workbench.agent_runner import (
    _ASK_READ_ONLY_BLOCKED_TOOLS,
    _ASK_READ_ONLY_TOOL_NAMES,
    build_policies,
)
from ask_workbench.config import Settings
from ask_workbench.main import create_app


def _make_minimal_xlsx(rows: list[list[str]]) -> bytes:
    """Create a valid minimal inline-string .xlsx workbook in memory."""
    buf = BytesIO()
    row_xml_parts: list[str] = []
    for r_idx, row in enumerate(rows, 1):
        cells = []
        for c_idx, val in enumerate(row):
            col_letter = chr(ord("A") + c_idx)
            esc = (
                val.replace("&", "&amp;")
                .replace("<", "&lt;")
                .replace(">", "&gt;")
            )
            cells.append(
                f'<c r="{col_letter}{r_idx}" t="inlineStr"><is><t>{esc}</t></is></c>'
            )
        row_xml_parts.append(f'<row r="{r_idx}">{"".join(cells)}</row>')

    sheet_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        f'<sheetData>{"".join(row_xml_parts)}</sheetData>'
        "</worksheet>"
    )
    wb_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
        '<sheets><sheet name="EvalSheet" sheetId="1" r:id="rId1"/></sheets>'
        "</workbook>"
    )
    wb_rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" '
        'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" '
        'Target="worksheets/sheet1.xml"/>'
        "</Relationships>"
    )
    root_rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" '
        'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" '
        'Target="xl/workbook.xml"/>'
        "</Relationships>"
    )
    content_types = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>'
        '<Override PartName="/xl/workbook.xml" '
        'ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
        '<Override PartName="/xl/worksheets/sheet1.xml" '
        'ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
        "</Types>"
    )
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", content_types)
        zf.writestr("_rels/.rels", root_rels)
        zf.writestr("xl/workbook.xml", wb_xml)
        zf.writestr("xl/_rels/workbook.xml.rels", wb_rels)
        zf.writestr("xl/worksheets/sheet1.xml", sheet_xml)
    return buf.getvalue()


def test_cors_origins_converged_and_credentials_disabled(tmp_path: Path) -> None:
    default_app = create_app(Settings(data_dir=tmp_path / "data-default"))
    default_client = TestClient(default_app)

    ok_localhost = default_client.get("/health", headers={"Origin": "http://localhost:3000"})
    assert ok_localhost.status_code == 200
    assert ok_localhost.headers.get("access-control-allow-origin") == "http://localhost:3000"
    assert ok_localhost.headers.get("access-control-allow-credentials") != "true"

    ok_loopback = default_client.get("/health", headers={"Origin": "http://127.0.0.1:8080"})
    assert ok_loopback.status_code == 200
    assert ok_loopback.headers.get("access-control-allow-origin") == "http://127.0.0.1:8080"
    assert ok_loopback.headers.get("access-control-allow-credentials") != "true"

    blocked = default_client.get("/health", headers={"Origin": "https://evil.example"})
    assert blocked.status_code == 200
    assert "access-control-allow-origin" not in blocked.headers

    explicit_app = create_app(
        Settings(
            data_dir=tmp_path / "data-explicit",
            cors_origins="https://workbench.example.com",
        )
    )
    explicit_client = TestClient(explicit_app)

    allowed = explicit_client.get("/health", headers={"Origin": "https://workbench.example.com"})
    assert allowed.status_code == 200
    assert allowed.headers.get("access-control-allow-origin") == "https://workbench.example.com"
    assert allowed.headers.get("access-control-allow-credentials") != "true"

    disallowed_localhost = explicit_client.get("/health", headers={"Origin": "http://localhost:3000"})
    assert disallowed_localhost.status_code == 200
    assert "access-control-allow-origin" not in disallowed_localhost.headers


def test_xlsx_upload_size_limit_rejects_oversized_files(tmp_path: Path) -> None:
    repo = tmp_path / "repo"
    repo.mkdir()
    (repo / ".git").mkdir()

    small_xlsx = _make_minimal_xlsx([["Case ID", "Question", "Expected Answer"], ["Q1", "Hi", "Hello"]])
    assert 100 < len(small_xlsx) < 4096

    cfg = Settings(data_dir=tmp_path / "data", max_xlsx_bytes=len(small_xlsx) + 64)
    assert cfg.resolved_max_xlsx_bytes == len(small_xlsx) + 64

    fallback_cfg = Settings(data_dir=tmp_path / "data-fallback", max_attachment_bytes=2048)
    assert fallback_cfg.resolved_max_xlsx_bytes == 2048

    client = TestClient(create_app(cfg))
    proj_resp = client.post("/projects", json={"name": "XlsxLimit", "environments": {"dev": str(repo)}})
    assert proj_resp.status_code == 200
    pid = proj_resp.json()["project"]["id"]

    # Valid small workbook succeeds
    ok_inspect = client.post(
        f"/projects/{pid}/eval/inspect-xlsx",
        files={
            "file": (
                "ok.xlsx",
                small_xlsx,
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            )
        },
    )
    assert ok_inspect.status_code == 200
    assert ok_inspect.json()["sheets"] == ["EvalSheet"]

    # Empty upload returns 400
    empty_resp = client.post(
        f"/projects/{pid}/eval/inspect-xlsx",
        files={"file": ("empty.xlsx", b"", "application/octet-stream")},
    )
    assert empty_resp.status_code == 400

    # Oversized upload fails with 413 on both inspect-xlsx and import-xlsx
    oversized = b"X" * (cfg.resolved_max_xlsx_bytes + 512)
    too_big_inspect = client.post(
        f"/projects/{pid}/eval/inspect-xlsx",
        files={
            "file": (
                "huge.xlsx",
                oversized,
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            )
        },
    )
    assert too_big_inspect.status_code == 413
    assert "size limit" in too_big_inspect.json()["detail"]

    too_big_import = client.post(
        f"/projects/{pid}/eval/import-xlsx",
        data={"env": "dev", "suite_name": "TooBig"},
        files={
            "file": (
                "huge.xlsx",
                oversized,
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            )
        },
    )
    assert too_big_import.status_code == 413
    assert "size limit" in too_big_import.json()["detail"]


async def test_sync_routes_offload_to_thread_without_blocking_event_loop(
    tmp_path: Path, monkeypatch: Any
) -> None:
    import threading
    import ask_workbench.main as main_mod

    repo = tmp_path / "repo"
    repo.mkdir()
    (repo / ".git").mkdir()

    app = create_app(Settings(data_dir=tmp_path / "data"))
    entry = app.state.registry.add_project(name="AsyncCheck", environments={"dev": str(repo)})

    main_thread = threading.current_thread()
    worker_threads: list[threading.Thread] = []
    started = asyncio.Event()
    loop = asyncio.get_running_loop()

    original_inspect = main_mod.inspect_workspace_git

    def _slow_inspect(path: Path) -> Any:
        worker_threads.append(threading.current_thread())
        loop.call_soon_threadsafe(started.set)
        time.sleep(0.25)
        return original_inspect(path)

    monkeypatch.setattr(main_mod, "inspect_workspace_git", _slow_inspect)

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        slow_task = asyncio.create_task(client.get(f"/projects/{entry.id}/git-diff"))
        await asyncio.wait_for(started.wait(), timeout=2.0)

        t0 = time.monotonic()
        fast_resp = await client.get("/health")
        elapsed_fast = time.monotonic() - t0

        slow_resp = await slow_task

    assert fast_resp.status_code == 200
    assert slow_resp.status_code == 200
    assert elapsed_fast < 0.15
    assert worker_threads and worker_threads[0] is not main_thread


async def test_lifespan_runs_unified_workbench_housekeeping(tmp_path: Path) -> None:
    repo = tmp_path / "repo"
    repo.mkdir()
    (repo / ".git").mkdir()

    gemini_dir = tmp_path / ".gemini"
    settings = Settings(
        data_dir=tmp_path / "data",
        gemini_dir=gemini_dir,
        retention_days=7,
        max_retained_sessions=200,
    )
    app = create_app(settings)
    app.state.registry.add_project(name="HousekeepingProj", environments={"dev": str(repo)})

    conv_store = app.state.conv_store
    att_store = app.state.attachment_store

    old_ts = time.time() - (20 * 86400.0)
    with conv_store._lock:
        conn = conv_store._get_conn_locked()
        conn.execute("BEGIN IMMEDIATE")
        try:
            conn.execute(
                """
                INSERT INTO conversations (
                    conversation_id, workspace_id, title, created_at, updated_at, message_count
                ) VALUES (?, ?, ?, ?, ?, ?)
                """,
                ("conv-expired", "ws-hk", "Expired", old_ts, old_ts, 1),
            )
            conn.execute("COMMIT")
        except Exception:
            conn.execute("ROLLBACK")
            raise

    conv_store.save_artifact(
        ArtifactRecord(
            artifact_id="b" * 32,
            conversation_id="conv-expired",
            filename="old.html",
            source_path="",
            content="<b>old</b>",
            size_bytes=10,
            created_at=old_ts,
        )
    )
    old_att = att_store.save_bytes(
        conversation_id="conv-expired",
        filename="old.txt",
        mime_type="text/plain",
        data=b"stale-data",
    )
    old_meta = att_store._meta_path(old_att.id)
    meta_obj = json.loads(old_meta.read_text(encoding="utf-8"))
    meta_obj["created_at"] = old_ts
    old_meta.write_text(json.dumps(meta_obj), encoding="utf-8")

    old_session = settings.sessions_dir / "conv-expired.db"
    old_session.write_text("stale", encoding="utf-8")
    os.utime(old_session, (old_ts, old_ts))

    stale_artifact = repo / AG_ARTIFACTS_DIR_NAME / "stale.html"
    stale_artifact.parent.mkdir(parents=True, exist_ok=True)
    stale_artifact.write_text("<p>stale</p>", encoding="utf-8")
    os.utime(stale_artifact, (old_ts, old_ts))

    old_brain = gemini_dir / "antigravity" / "brain" / "conv-expired"
    old_brain.mkdir(parents=True)
    (old_brain / "note.md").write_text("old", encoding="utf-8")
    os.utime(old_brain / "note.md", (old_ts, old_ts))
    os.utime(old_brain, (old_ts, old_ts))

    recent_session = settings.sessions_dir / "conv-fresh.db"
    recent_session.write_text("fresh", encoding="utf-8")

    async with app.router.lifespan_context(app):
        assert app.state.housekeeping_startup_task is not None
        await asyncio.wait_for(app.state.housekeeping_startup_task, timeout=5.0)
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://test",
        ) as client:
            assert (await client.get("/health")).status_code == 200
            assert (await client.get("/conversations/conv-expired")).status_code == 404

    with pytest.raises(KeyError):
        await conv_store.get("conv-expired")
    assert not old_session.exists()
    assert not stale_artifact.exists()
    assert not old_brain.exists()
    assert not old_meta.exists()
    assert not att_store._blob_path(old_att.id).exists()
    assert recent_session.exists()

    # Retention=0 disables housekeeping task scheduling
    disabled_app = create_app(
        Settings(
            data_dir=tmp_path / "data-disabled",
            gemini_dir=gemini_dir,
            retention_days=0,
        )
    )
    async with disabled_app.router.lifespan_context(disabled_app):
        assert disabled_app.state.housekeeping_startup_task is None


async def test_ask_before_fix_policy_and_host_tools_e2e(
    tmp_path: Path, monkeypatch: Any
) -> None:
    broker = ApprovalBroker()
    emitted: list[dict[str, Any]] = []
    hook_calls: list[str] = []

    async def emit(ev: dict[str, Any]) -> None:
        emitted.append(ev)

    async def before_ask(tc: ag_types.ToolCall) -> str:
        hook_calls.append(f"before:{tc.name}")
        return f"token-{tc.name}"

    async def after_ask(approved: bool, token: Any, tc: ag_types.ToolCall) -> None:
        hook_calls.append(f"after:{tc.name}:{approved}:{token}")

    policies = build_policies(
        "ask_before_fix",
        "conv-policy",
        broker,
        emit,
    )
    from ag_workbench.runner import build_policies as base_build_policies

    policies_with_hooks = base_build_policies(
        "ask_before_fix",
        "conv-policy",
        broker,
        emit,
        extra_read_only_tools=_ASK_READ_ONLY_TOOL_NAMES,
        read_only_blocked_tools=_ASK_READ_ONLY_BLOCKED_TOOLS,
        on_before_ask=before_ask,
        on_after_ask=after_ask,
    )
    for pol in (policies, policies_with_hooks):
        enforce_hook = ag_policy.enforce(pol)
        for ro_tool in sorted(_ASK_READ_ONLY_TOOL_NAMES):
            res = await enforce_hook.run(ag_hooks.HookContext(), ag_types.ToolCall(name=ro_tool, args={}))
            assert res.allow is True, f"{ro_tool} should be allowed without prompt"

    enforce_hook = ag_policy.enforce(policies_with_hooks)
    assert emitted == []

    for mut_tool, expected in (("upsert_eval_cases", True), ("run_eval_check", False)):
        ask_task = asyncio.create_task(
            enforce_hook.run(
                ag_hooks.HookContext(),
                ag_types.ToolCall(name=mut_tool, args={"suite_id": "suite-1"}),
            )
        )
        for _ in range(50):
            pending = broker.list_pending("conv-policy")
            if pending:
                broker.resolve(pending[0].approval_id, expected)
                break
            await asyncio.sleep(0.01)
        decision = await ask_task
        assert decision.allow is expected
        assert f"before:{mut_tool}" in hook_calls
        assert f"after:{mut_tool}:{expected}:token-{mut_tool}" in hook_calls

    # Full HTTP /conversations/{id}/chat + /approvals/{id} flow with host tools in ask_before_fix mode
    repo = tmp_path / "agent-dev"
    repo.mkdir()
    (repo / ".git").mkdir()
    (repo / "app.py").write_text("VERSION = 1\n", encoding="utf-8")

    app = create_app(Settings(data_dir=tmp_path / "data-e2e"))
    entry = app.state.registry.add_project(name="HITL Agent", environments={"dev": str(repo)})
    suite = app.state.eval_service.create_or_update_suite(entry, env="dev", name="Default")
    conv = await app.state.conv_store.create(workspace_id=entry.id, title="HITL Host Tool Test")
    cid = conv.conversation_id

    observed_tool_results: dict[str, Any] = {}

    class _FakeResponse:
        def __init__(self, tools_list: list[Any], policies_list: list[Any]) -> None:
            self._tools = {fn.__name__: fn for fn in tools_list}
            self._policies = policies_list

        @property
        async def chunks(self):
            enforce = ag_policy.enforce(self._policies)

            # 1. Read-only host tool executes directly without HITL pause
            ro_dec = await enforce.run(
                ag_hooks.HookContext(),
                ag_types.ToolCall(name="get_git_diff", args={"env": "dev"}),
            )
            assert ro_dec.allow is True
            observed_tool_results["git_diff"] = await self._tools["get_git_diff"](env="dev")

            # 2. Mutating host tool triggers HITL approval and proceeds once approved via HTTP
            upsert_args = {
                "suite_id": suite["id"],
                "cases": [{"id": "HITL-1", "question": "Ping?", "expected_answer": "Pong"}],
            }
            ask_dec = await enforce.run(
                ag_hooks.HookContext(),
                ag_types.ToolCall(name="upsert_eval_cases", args=upsert_args),
            )
            assert ask_dec.allow is True
            observed_tool_results["upsert"] = await self._tools["upsert_eval_cases"](**upsert_args)

            # 3. Read-only query after mutation runs without HITL prompt
            detail_dec = await enforce.run(
                ag_hooks.HookContext(),
                ag_types.ToolCall(name="get_eval_case_detail", args={"case_id": "HITL-1", "suite_id": suite["id"]}),
            )
            assert detail_dec.allow is True
            observed_tool_results["detail"] = await self._tools["get_eval_case_detail"](
                case_id="HITL-1", suite_id=suite["id"]
            )

            yield ag_types.Text(step_index=1, text="Updated case HITL-1 after approval.")

        async def cancel(self) -> None:
            return None

    class _FakeAgent:
        def __init__(self, config: Any) -> None:
            self._config = config

        async def __aenter__(self) -> _FakeAgent:
            return self

        async def __aexit__(self, *args: Any) -> None:
            return None

        async def chat(self, prompt: str) -> _FakeResponse:
            return _FakeResponse(
                list(self._config.tools or []),
                list(self._config.policies or []),
            )

    monkeypatch.setattr("ag_workbench.runner.Agent", _FakeAgent)

    seen_events: list[dict[str, Any]] = []
    approved_ids: list[str] = []
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        async def _approve_pending() -> None:
            for _ in range(200):
                pending = app.state.approval_broker.list_pending(cid)
                if pending:
                    appr_id = pending[0].approval_id
                    resp = await client.post(f"/approvals/{appr_id}", json={"approved": True})
                    assert resp.status_code == 200
                    approved_ids.append(appr_id)
                    return
                await asyncio.sleep(0.01)
            raise AssertionError("Timed out waiting for pending approval_required")

        approver_task = asyncio.create_task(_approve_pending())
        chat_resp = await client.post(
            f"/conversations/{cid}/chat",
            json={
                "workspace_id": entry.id,
                "message": "Check git diff and add HITL-1 case",
                "mode": "ask_before_fix",
            },
            timeout=10.0,
        )
        await asyncio.wait_for(approver_task, timeout=5.0)
        assert chat_resp.status_code == 200
        for line in chat_resp.text.splitlines():
            if line.startswith("data:"):
                seen_events.append(json.loads(line.split(":", 1)[1].strip()))

    approval_events = [e for e in seen_events if e.get("type") == "approval_required"]
    assert len(approval_events) == 1
    assert approval_events[0]["tool_name"] == "upsert_eval_cases"
    assert approval_events[0]["approval_id"] == approved_ids[0]
    assert any(e.get("type") == "done" for e in seen_events)
    assert observed_tool_results["git_diff"]["env"] == "dev"
    assert observed_tool_results["upsert"]["ok"] is True
    assert observed_tool_results["upsert"]["upserted_count"] == 1
    assert observed_tool_results["detail"]["case"]["id"] == "HITL-1"
    cases = app.state.db.query_cases(suite["id"], limit=50)["cases"]
    assert any(c["id"] == "HITL-1" for c in cases)
