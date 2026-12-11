from __future__ import annotations

import base64
import json
import sqlite3
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import pytest
from fastapi.testclient import TestClient

from ask_workbench import eval_runner
from ask_workbench.ask_workbench_db import AskWorkbenchDB
from ask_workbench.config import Settings
from ask_workbench.eval_service import EvalRunRequest
from ask_workbench.main import create_app
from test_api import _make_minimal_xlsx as _make_xlsx_from_rows


def _make_minimal_xlsx() -> bytes:
    return _make_xlsx_from_rows(
        [
            ["Case ID", "Question", "Expected Answer"],
            ["C1", "What is the policy?", "Check handbook."],
        ]
    )


def test_legacy_db_migration_backfills_env_endpoints(tmp_path: Path) -> None:
    """Opening a pre-endpoint_config_json SQLite DB backfills project_environments from eval_suites."""
    db_path = tmp_path / "legacy.db"
    now = time.time()
    conn = sqlite3.connect(str(db_path))
    conn.executescript(
        """
        CREATE TABLE projects (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            active_env TEXT NOT NULL DEFAULT 'dev',
            created_at REAL NOT NULL,
            updated_at REAL NOT NULL
        );
        CREATE TABLE project_environments (
            project_id TEXT NOT NULL,
            env TEXT NOT NULL,
            repo_path TEXT NOT NULL,
            PRIMARY KEY (project_id, env)
        );
        CREATE TABLE eval_suites (
            id TEXT PRIMARY KEY,
            project_id TEXT NOT NULL,
            env TEXT NOT NULL,
            slug TEXT NOT NULL,
            name TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            config_json TEXT NOT NULL DEFAULT '{}',
            rubric_md TEXT NOT NULL DEFAULT '',
            excel_mapping_json TEXT NOT NULL DEFAULT '{}',
            source_xlsx_name TEXT NOT NULL DEFAULT '',
            is_default INTEGER NOT NULL DEFAULT 0,
            created_at REAL NOT NULL,
            updated_at REAL NOT NULL
        );
        CREATE TABLE eval_cases (
            suite_id TEXT NOT NULL,
            case_id TEXT NOT NULL,
            sort_order INTEGER NOT NULL DEFAULT 0,
            first_question TEXT NOT NULL DEFAULT '',
            turn_count INTEGER NOT NULL DEFAULT 1,
            turns_json TEXT NOT NULL DEFAULT '[]',
            tags_json TEXT NOT NULL DEFAULT '[]',
            updated_at REAL NOT NULL,
            PRIMARY KEY (suite_id, case_id)
        );
        CREATE TABLE eval_runs (
            job_id TEXT PRIMARY KEY,
            project_id TEXT NOT NULL,
            env TEXT NOT NULL,
            suite_id TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'running',
            exit_code INTEGER,
            endpoint TEXT NOT NULL DEFAULT '',
            command_json TEXT NOT NULL DEFAULT '[]',
            summary_json TEXT NOT NULL DEFAULT '{}',
            started_at REAL NOT NULL,
            finished_at REAL
        );
        CREATE TABLE eval_run_results (
            job_id TEXT NOT NULL,
            suite_id TEXT NOT NULL,
            case_id TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'PENDING_REVIEW',
            score REAL NOT NULL DEFAULT 0.0,
            notes TEXT NOT NULL DEFAULT '',
            result_json TEXT NOT NULL DEFAULT '{}',
            updated_at REAL NOT NULL,
            PRIMARY KEY (job_id, case_id)
        );
        CREATE TABLE eval_latest_results (
            suite_id TEXT NOT NULL,
            case_id TEXT NOT NULL,
            job_id TEXT,
            status TEXT NOT NULL DEFAULT 'PENDING_REVIEW',
            score REAL NOT NULL DEFAULT 0.0,
            notes TEXT NOT NULL DEFAULT '',
            result_json TEXT NOT NULL DEFAULT '{}',
            updated_at REAL NOT NULL,
            PRIMARY KEY (suite_id, case_id)
        );
        CREATE TABLE eval_run_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            job_id TEXT NOT NULL,
            seq INTEGER NOT NULL,
            line TEXT NOT NULL
        );
        """
    )
    conn.execute(
        "INSERT INTO projects(id, name, active_env, created_at, updated_at) VALUES ('p1', 'Legacy', 'dev', ?, ?)",
        (now, now),
    )
    conn.execute(
        "INSERT INTO project_environments(project_id, env, repo_path) VALUES ('p1', 'dev', ?)",
        (str(tmp_path),),
    )
    legacy_cfg = {
        "endpoint": "https://legacy-dev.run.app/chat",
        "source_target": "https://legacy-dev.run.app/chat",
        "display_name": "Legacy Agent",
        "auth": {"mode": "none"},
        "request": {"format": "simple-chat"},
        "response": {"mode": "json"},
        "judge": {"model": "gemini-4-argon"},
    }
    conn.execute(
        """
        INSERT INTO eval_suites(id, project_id, env, slug, name, config_json, is_default, created_at, updated_at)
        VALUES ('p1__dev__default', 'p1', 'dev', 'default', 'Default', ?, 1, ?, ?)
        """,
        (json.dumps(legacy_cfg), now, now),
    )
    conn.commit()
    conn.close()

    db = AskWorkbenchDB(db_path)
    try:
        ep_cfg = db.get_env_endpoint_config("p1", "dev")
        assert ep_cfg["endpoint"] == "https://legacy-dev.run.app/chat"
        assert ep_cfg["display_name"] == "Legacy Agent"
        assert ep_cfg["auth"] == {"mode": "none"}
        assert "judge" not in ep_cfg

        proj = db.get_project("p1")
        assert proj["env_endpoints"]["dev"]["endpoint"] == "https://legacy-dev.run.app/chat"

        runner_cfg, _ = eval_runner.load_suite_eval_config(db=db, suite_id="p1__dev__default")
        assert runner_cfg["endpoint"] == "https://legacy-dev.run.app/chat"
        assert runner_cfg["judge"]["model"] == "gemini-4-argon"
    finally:
        db.close()


def test_per_env_endpoints_no_inheritance_and_clear(tmp_path: Path) -> None:
    dev_repo = tmp_path / "repo-dev"
    uat_repo = tmp_path / "repo-uat"
    dev_repo.mkdir()
    uat_repo.mkdir()

    data_dir = tmp_path / "data"
    app = create_app(Settings(data_dir=data_dir))
    client = TestClient(app)

    create_res = client.post(
        "/projects",
        json={
            "name": "Clean Project",
            "environments": {"dev": str(dev_repo), "uat": str(uat_repo)},
            "env_endpoints": {
                "dev": {
                    "endpoint": "https://dev-agent.example.com/chat",
                    "display_name": "Dev Agent",
                    "auth": {"mode": "none"},
                }
            },
        },
    )
    assert create_res.status_code == 200
    proj = create_res.json()["project"]
    pid = proj["id"]
    assert proj["env_endpoints"]["dev"]["endpoint"] == "https://dev-agent.example.com/chat"
    assert proj["env_eval"]["dev"]["endpoint"] == "https://dev-agent.example.com/chat"
    assert proj["env_eval"]["uat"]["endpoint"] is None

    # Create Suite A with its own Judge & Rubric
    s1_res = client.post(
        f"/projects/{pid}/eval/suites",
        json={
            "env": "dev",
            "name": "Suite A",
            "config": {"judge": {"model": "gemini-4-argon", "location": "global"}},
            "rubric_md": "Custom rubric for Suite A",
        },
    )
    assert s1_res.status_code == 200

    # Create Suite B without judge/rubric -> MUST NOT inherit from Suite A
    s2_res = client.post(
        f"/projects/{pid}/eval/suites",
        json={"env": "dev", "name": "Suite B"},
    )
    assert s2_res.status_code == 200
    s2 = s2_res.json()["suite"]
    assert s2["config"] == {}
    assert s2["rubric_md"] == ""

    # Import XLSX -> MUST NOT inherit judge/rubric either
    imp_res = client.post(
        f"/projects/{pid}/eval/import-xlsx",
        data={"env": "dev", "suite_name": "Suite XLSX"},
        files={
            "file": (
                "cases.xlsx",
                _make_minimal_xlsx(),
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            )
        },
    )
    assert imp_res.status_code == 200
    s3 = imp_res.json()["suite"]
    assert s3["config"] == {}
    assert s3["rubric_md"] == ""

    # Overview & runner config still receive project's dev endpoint
    ov_res = client.get(
        f"/projects/{pid}/eval/overview",
        params={"env": "dev", "suite_id": s3["id"]},
    )
    assert ov_res.status_code == 200
    ov_data = ov_res.json()
    assert ov_data["has_config"] is True
    assert ov_data["config"]["endpoint"] == "https://dev-agent.example.com/chat"

    runner_cfg, _ = eval_runner.load_suite_eval_config(db=app.state.db, suite_id=s3["id"])
    assert runner_cfg["endpoint"] == "https://dev-agent.example.com/chat"

    # Updating project environments without env_endpoints preserves existing dev endpoint
    patch_env_res = client.patch(
        f"/projects/{pid}",
        json={"environments": {"dev": str(dev_repo)}},
    )
    assert patch_env_res.status_code == 200
    assert (
        patch_env_res.json()["project"]["env_endpoints"]["dev"]["endpoint"]
        == "https://dev-agent.example.com/chat"
    )

    # Clearing dev endpoint explicitly disables has_config and raises clear Project Settings error
    clear_res = client.patch(
        f"/projects/{pid}",
        json={"env_endpoints": {"dev": {"endpoint": ""}}},
    )
    assert clear_res.status_code == 200
    assert clear_res.json()["project"]["env_eval"]["dev"]["endpoint"] is None

    ov_cleared = client.get(
        f"/projects/{pid}/eval/overview",
        params={"env": "dev", "suite_id": s3["id"]},
    )
    assert ov_cleared.status_code == 200
    assert ov_cleared.json()["has_config"] is False
    assert ov_cleared.json()["config"]["endpoint"] == ""

    entry = app.state.registry.get_entry(pid)
    with pytest.raises(ValueError, match="Project Settings -> Environments"):
        app.state.eval_service.build_run_command(
            entry,
            EvalRunRequest(env="dev", suite_id=s3["id"]),
        )


@pytest.mark.asyncio
async def test_session_capture_and_artifact_download_always_on(tmp_path: Path) -> None:
    """Even when capture_session_state/download_artifacts are omitted, ADK session state and artifacts are captured."""
    png_bytes = base64.b64decode(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+X8sAAAAASUVORK5CYII="
    )
    calls: list[str] = []

    class Handler(BaseHTTPRequestHandler):
        server_port: int = 0

        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            return

        def do_GET(self) -> None:
            if self.path == "/artifacts/slide.png":
                calls.append("download_artifact")
                self.send_response(200)
                self.send_header("Content-Type", "image/png")
                self.send_header("Content-Length", str(len(png_bytes)))
                self.end_headers()
                self.wfile.write(png_bytes)
                return
            self.send_response(404)
            self.end_headers()

        def do_POST(self) -> None:
            length = int(self.headers.get("Content-Length") or 0)
            body = json.loads(self.rfile.read(length).decode("utf-8"))
            parsed = urlparse(self.path)
            if parsed.path.endswith(":query"):
                method = body.get("class_method")
                calls.append(str(method))
                if method == "create_session":
                    data = json.dumps({"output": {"id": "sess-1"}}).encode("utf-8")
                elif method == "get_session":
                    data = json.dumps(
                        {
                            "output": {
                                "id": "sess-1",
                                "state": {
                                    "exported_presentations": [
                                        {
                                            "filename": "deck.pptx",
                                            "verification_receipt": {"passed": True},
                                        }
                                    ]
                                },
                            }
                        }
                    ).encode("utf-8")
                else:
                    data = json.dumps({"output": {}}).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
                return

            if parsed.path.endswith(":streamQuery"):
                calls.append("streamQuery")
                ev = {
                    "author": "agent",
                    "partial": False,
                    "content": {
                        "role": "model",
                        "parts": [
                            {"text": f"Here is the artifact: http://127.0.0.1:{self.server.server_address[1]}/artifacts/slide.png"}
                        ],
                    },
                }
                payload = f"data: {json.dumps(ev)}\n\n".encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)
                return

            self.send_response(404)
            self.end_headers()

    srv = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    port = srv.server_address[1]
    thread = threading.Thread(target=srv.serve_forever, daemon=True)
    thread.start()

    try:
        q_file = tmp_path / "q.json"
        q_file.write_text(
            json.dumps([{"id": "A1", "turns": [{"question": "Render slide", "expected": "png"}]}]),
            encoding="utf-8",
        )
        cfg = {
            "agent_name": "ArtAgent",
            "endpoint": f"http://127.0.0.1:{port}/v1/projects/p/locations/us/reasoningEngines/1:streamQuery?alt=sse",
            "auth": {"mode": "none"},
            "request": {"format": "adk-reasoning-engine"},
            "response": {"mode": "adk-stream"},
            "concurrency": 1,
            "timeout_seconds": 10,
        }
        results = await eval_runner.run_eval_batch(
            config=cfg,
            input_path=q_file,
            output_path=tmp_path / "out.json",
            evaluate=False,
            artifacts_dir=tmp_path / "arts",
        )
    finally:
        srv.shutdown()
        srv.server_close()

    assert "get_session" in calls
    assert "download_artifact" in calls
    raw_resp = results[0]["turns"][0]["raw_response"]
    assert raw_resp["verification_receipt"] == {"passed": True}
    assert any(a["kind"] == "image" for a in raw_resp["artifacts"])
