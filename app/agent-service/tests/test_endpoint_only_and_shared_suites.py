from __future__ import annotations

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

from ask_workbench.agent_runner import (
    build_host_tools,
    build_system_instructions,
    build_workbench_hooks,
)
from ask_workbench.ask_workbench_db import AskWorkbenchDB
from ask_workbench.config import Settings
from ask_workbench.eval_service import EvalRunRequest
from ask_workbench.main import create_app
from test_api import _make_minimal_xlsx as _make_xlsx_from_rows


def _make_mock_simple_chat_server(answer_text: str) -> tuple[ThreadingHTTPServer, int]:
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            return

        def do_POST(self) -> None:
            length = int(self.headers.get("Content-Length") or 0)
            _ = self.rfile.read(length)
            payload = json.dumps({"answer": answer_text}).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

    srv = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    port = srv.server_address[1]
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    return srv, port


def test_endpoint_only_repo_only_and_mixed_env_crud(tmp_path: Path) -> None:
    dev_repo = tmp_path / "repo-dev"
    uat_repo = tmp_path / "repo-uat"
    dev_repo.mkdir()
    uat_repo.mkdir()

    app = create_app(Settings(data_dir=tmp_path / "data"))
    client = TestClient(app)

    # 1. Pure endpoint-only project creation (no local repos anywhere)
    res_ep_only = client.post(
        "/projects",
        json={
            "name": "Pure Endpoint Bot",
            "environments": {},
            "env_endpoints": {
                "sbx": {
                    "endpoint": "https://sbx-bot.example.com/chat",
                    "request": {"format": "simple-chat"},
                    "response": {"mode": "json"},
                }
            },
        },
    )
    assert res_ep_only.status_code == 200, res_ep_only.text
    ep_proj = res_ep_only.json()["project"]
    assert ep_proj["active_env"] == "sbx"
    assert ep_proj["path"] == ""
    assert ep_proj["environments"] == {}
    assert ep_proj["configured_envs"] == ["sbx"]
    assert ep_proj["env_endpoints"]["sbx"]["endpoint"] == "https://sbx-bot.example.com/chat"
    assert ep_proj["env_eval"]["sbx"]["endpoint"] == "https://sbx-bot.example.com/chat"

    # 2. Mixed project: sbx=endpoint-only, dev=repo-only, uat=repo+endpoint
    res_mixed = client.post(
        "/projects",
        json={
            "name": "Mixed Bot",
            "active_env": "dev",
            "environments": {
                "dev": str(dev_repo),
                "uat": str(uat_repo),
            },
            "env_endpoints": {
                "sbx": {"endpoint": "https://sbx.example.com/chat"},
                "uat": {"endpoint": "https://uat.example.com/chat"},
            },
        },
    )
    assert res_mixed.status_code == 200, res_mixed.text
    mixed = res_mixed.json()["project"]
    pid = mixed["id"]
    assert set(mixed["configured_envs"]) == {"sbx", "dev", "uat"}
    assert set(mixed["environments"].keys()) == {"dev", "uat"}
    assert mixed["env_endpoints"]["sbx"]["endpoint"] == "https://sbx.example.com/chat"
    assert mixed["env_endpoints"]["uat"]["endpoint"] == "https://uat.example.com/chat"
    assert not mixed["env_endpoints"].get("dev")

    # 3. Updating unrelated field preserves endpoints & repos
    res_rename = client.patch(f"/projects/{pid}", json={"name": "Mixed Bot Renamed"})
    assert res_rename.status_code == 200
    renamed = res_rename.json()["project"]
    assert renamed["env_endpoints"]["sbx"]["endpoint"] == "https://sbx.example.com/chat"
    assert renamed["env_endpoints"]["uat"]["endpoint"] == "https://uat.example.com/chat"

    # 4. Clearing repo path on uat turns uat into endpoint-only (stays configured!)
    res_clear_uat_repo = client.patch(
        f"/projects/{pid}",
        json={"environments": {"dev": str(dev_repo), "uat": ""}},
    )
    assert res_clear_uat_repo.status_code == 200, res_clear_uat_repo.text
    after_clear_repo = res_clear_uat_repo.json()["project"]
    assert "uat" not in after_clear_repo["environments"]
    assert "uat" in after_clear_repo["configured_envs"]
    assert after_clear_repo["env_endpoints"]["uat"]["endpoint"] == "https://uat.example.com/chat"

    # 5. Clearing endpoint on sbx (which has no repo) removes sbx from configured_envs
    res_clear_sbx_ep = client.patch(
        f"/projects/{pid}",
        json={"env_endpoints": {"sbx": {"endpoint": ""}}},
    )
    assert res_clear_sbx_ep.status_code == 200
    after_clear_sbx = res_clear_sbx_ep.json()["project"]
    assert "sbx" not in after_clear_sbx["configured_envs"]
    assert set(after_clear_sbx["configured_envs"]) == {"dev", "uat"}

    # 6. Cannot leave project with zero configured environments
    res_empty = client.patch(
        f"/projects/{pid}",
        json={
            "environments": {"dev": "", "uat": ""},
            "env_endpoints": {"uat": {"endpoint": ""}},
        },
    )
    assert res_empty.status_code == 400


def test_endpoint_only_workspace_hooks_tools_git_diff_and_deploy_preview(tmp_path: Path) -> None:
    dev_repo = tmp_path / "repo-dev"
    uat_repo = tmp_path / "repo-uat"
    dev_repo.mkdir()
    uat_repo.mkdir()

    data_dir = tmp_path / "data"
    app = create_app(Settings(data_dir=data_dir))
    client = TestClient(app)

    # Pure endpoint-only project
    res_ep = client.post(
        "/projects",
        json={
            "name": "EndpointOnly",
            "environments": {},
            "env_endpoints": {"uat": {"endpoint": "https://uat-only.example.com/chat"}},
        },
    )
    assert res_ep.status_code == 200
    ep_pid = res_ep.json()["project"]["id"]
    ep_entry = app.state.registry.get_entry(ep_pid)

    # _resolve_ws creates and returns an isolated sandbox dir (never "")
    hooks = build_workbench_hooks(app.state.registry, app.state.eval_service, Settings(data_dir=data_dir))
    ws_ctx = hooks.resolve_workspace(ep_pid)
    assert ws_ctx.path != ""
    assert Path(ws_ctx.path).is_dir()
    assert "endpoint_workspaces" in ws_ctx.path

    # System instructions do not tell agent to inspect/edit local repo when none exists
    sys_inst = build_system_instructions(ep_entry, "unsandboxed_auto")
    assert "no local repository" in sys_inst.lower() or "endpoint-only" in sys_inst.lower()

    # Host tools omit get_git_diff and compare_envs when 0 repos exist
    tools_ep = {fn.__name__ for fn in build_host_tools(ep_entry, app.state.eval_service, "unsandboxed_auto", registry=app.state.registry)}
    assert "get_git_diff" not in tools_ep
    assert "compare_envs" not in tools_ep
    assert "upsert_eval_cases" in tools_ep

    # API git-diff and deploy/preview gracefully report unavailability on endpoint-only env
    diff_res = client.get(f"/projects/{ep_pid}/git-diff", params={"env": "uat"})
    assert diff_res.status_code == 400
    prev_res = client.get(f"/projects/{ep_pid}/deploy/preview", params={"target_env": "uat"})
    assert prev_res.status_code == 200
    assert prev_res.json()["can_deploy"] is False
    assert "repository path is configured" in prev_res.json()["blocking_reason"].lower()

    # 1 repo + 1 endpoint-only -> get_git_diff present, compare_envs absent
    res_one_repo = client.post(
        "/projects",
        json={
            "name": "OneRepoOneEndpoint",
            "environments": {"dev": str(dev_repo)},
            "env_endpoints": {"uat": {"endpoint": "https://uat-ep.example.com/chat"}},
        },
    )
    one_entry = app.state.registry.get_entry(res_one_repo.json()["project"]["id"])
    tools_one = {fn.__name__ for fn in build_host_tools(one_entry, app.state.eval_service, "unsandboxed_auto", registry=app.state.registry)}
    assert "get_git_diff" in tools_one
    assert "compare_envs" not in tools_one

    # 2 repos -> both get_git_diff and compare_envs present
    res_two_repo = client.post(
        "/projects",
        json={
            "name": "TwoRepos",
            "environments": {"dev": str(dev_repo), "uat": str(uat_repo)},
        },
    )
    two_entry = app.state.registry.get_entry(res_two_repo.json()["project"]["id"])
    tools_two = {fn.__name__ for fn in build_host_tools(two_entry, app.state.eval_service, "unsandboxed_auto", registry=app.state.registry)}
    assert "get_git_diff" in tools_two
    assert "compare_envs" in tools_two


@pytest.mark.asyncio
async def test_endpoint_only_playground_chat_promote_and_batch_eval_without_repo(tmp_path: Path) -> None:
    srv, port = _make_mock_simple_chat_server("Endpoint-only answer OK")
    try:
        app = create_app(Settings(data_dir=tmp_path / "data"))
        client = TestClient(app)

        create_res = client.post(
            "/projects",
            json={
                "name": "EndpointRunner",
                "environments": {},
                "env_endpoints": {
                    "dev": {
                        "endpoint": f"http://127.0.0.1:{port}/chat",
                        "auth": {"mode": "none"},
                        "request": {"format": "simple-chat"},
                        "response": {"mode": "json", "text_field": "answer"},
                    }
                },
            },
        )
        assert create_res.status_code == 200
        pid = create_res.json()["project"]["id"]

        suite_res = client.post(
            f"/projects/{pid}/eval/suites",
            json={"env": "dev", "name": "Smoke Suite"},
        )
        assert suite_res.status_code == 200
        sid = suite_res.json()["suite"]["id"]

        # 1. Playground chat stream works on endpoint-only env
        streamed_text = ""
        with client.stream(
            "POST",
            f"/projects/{pid}/eval/suites/{sid}/playground/chat",
            json={"env": "dev", "question": "Ping?", "history": []},
        ) as resp:
            assert resp.status_code == 200
            for raw_line in resp.iter_lines():
                line = raw_line.strip()
                if not line.startswith("data:"):
                    continue
                ev = json.loads(line[5:].strip())
                if ev.get("type") == "done":
                    streamed_text = (ev.get("raw_response") or {}).get("text") or ""
        assert "Endpoint-only answer OK" in streamed_text

        # 2. Playground promote saves case and latest result under env='dev'
        promo_res = client.post(
            f"/projects/{pid}/eval/suites/{sid}/playground/promote",
            json={
                "env": "dev",
                "case_id": "PG1",
                "turns": [
                    {
                        "turn": 1,
                        "question": "Ping?",
                        "expected": "Pong",
                        "raw_response": {"text": "Endpoint-only answer OK"},
                    }
                ],
            },
        )
        assert promo_res.status_code == 200, promo_res.text

        # 3. Batch eval run completes with git_sha == "" (no repo required)
        entry = app.state.registry.get_entry(pid)
        run_res = await app.state.eval_service.run_and_collect(
            entry,
            EvalRunRequest(env="dev", suite_id=sid, evaluate=False),
        )
        assert run_res["exit_code"] == 0
        runs_list = client.get(f"/projects/{pid}/eval/suites/{sid}/runs", params={"env": "dev"}).json()["runs"]
        assert runs_list[0]["git_sha"] == ""
        detail = client.get(f"/projects/{pid}/eval/suites/{sid}/cases/PG1", params={"env": "dev"}).json()["case"]
        assert detail["turns"][0]["raw_response"]["text"] == "Endpoint-only answer OK"
    finally:
        srv.shutdown()
        srv.server_close()


@pytest.mark.asyncio
async def test_shared_suites_across_envs_with_per_env_isolated_results_and_runs(tmp_path: Path) -> None:
    dev_srv, dev_port = _make_mock_simple_chat_server("DEV response text")
    uat_srv, uat_port = _make_mock_simple_chat_server("UAT response text")
    dev_repo = tmp_path / "repo-dev"
    dev_repo.mkdir()

    try:
        app = create_app(Settings(data_dir=tmp_path / "data"))
        client = TestClient(app)

        create_res = client.post(
            "/projects",
            json={
                "name": "SharedSuitesProj",
                "active_env": "dev",
                "environments": {"dev": str(dev_repo)},  # uat is endpoint-only
                "env_endpoints": {
                    "dev": {
                        "endpoint": f"http://127.0.0.1:{dev_port}/chat",
                        "auth": {"mode": "none"},
                        "request": {"format": "simple-chat"},
                        "response": {"mode": "json", "text_field": "answer"},
                    },
                    "uat": {
                        "endpoint": f"http://127.0.0.1:{uat_port}/chat",
                        "auth": {"mode": "none"},
                        "request": {"format": "simple-chat"},
                        "response": {"mode": "json", "text_field": "answer"},
                    },
                },
            },
        )
        assert create_res.status_code == 200
        pid = create_res.json()["project"]["id"]

        # Import suite while viewing dev
        xlsx_bytes = _make_xlsx_from_rows(
            [
                ["Case ID", "Question", "Expected Answer"],
                ["C1", "What environment am I in?", "Accurate response"],
            ]
        )
        imp_res = client.post(
            f"/projects/{pid}/eval/import-xlsx",
            data={"env": "dev", "suite_name": "Core Regression"},
            files={"file": ("core.xlsx", xlsx_bytes, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")},
        )
        assert imp_res.status_code == 200, imp_res.text
        sid = imp_res.json()["suite"]["id"]

        # Suite & case are immediately visible in uat and prod without duplicating rows
        uat_suites = client.get(f"/projects/{pid}/eval/suites", params={"env": "uat"}).json()["suites"]
        assert any(s["id"] == sid and s["name"] == "Core Regression" for s in uat_suites)
        uat_cases = client.get(f"/projects/{pid}/eval/suites/{sid}/cases", params={"env": "uat"}).json()["cases"]
        assert len(uat_cases) == 1 and uat_cases[0]["id"] == "C1"

        # Editing case turns in dev reflects in uat
        upd_turns = client.patch(
            f"/projects/{pid}/eval/suites/{sid}/cases/C1",
            json={
                "env": "dev",
                "turns": [{"question": "Updated Q?", "expected": "Updated Exp"}],
            },
        )
        assert upd_turns.status_code == 200, upd_turns.text
        uat_case_detail = client.get(f"/projects/{pid}/eval/suites/{sid}/cases/C1", params={"env": "uat"}).json()["case"]
        assert uat_case_detail["turns"][0]["question"] == "Updated Q?"

        # Archiving in dev hides from uat, restoring in uat restores for dev
        arch_res = client.post(
            f"/projects/{pid}/eval/suites/{sid}/cases/archive",
            json={"env": "dev", "case_ids": ["C1"]},
        )
        assert arch_res.status_code == 200
        assert client.get(f"/projects/{pid}/eval/suites/{sid}/cases", params={"env": "uat"}).json()["cases"] == []
        rest_res = client.post(
            f"/projects/{pid}/eval/suites/{sid}/cases/restore",
            json={"env": "uat", "case_ids": ["C1"]},
        )
        assert rest_res.status_code == 200
        assert len(client.get(f"/projects/{pid}/eval/suites/{sid}/cases", params={"env": "dev"}).json()["cases"]) == 1

        # Host tool upsert_eval_cases works from uat even though suite originated in dev
        entry = app.state.registry.get_entry(pid)
        tools_by_name = {
            fn.__name__: fn
            for fn in build_host_tools(entry, app.state.eval_service, "unsandboxed_auto", registry=app.state.registry)
        }
        upsert_tool_res = await tools_by_name["upsert_eval_cases"](
            cases=[{"id": "C2", "turns": [{"question": "Cross-env Q", "expected": "Cross-env Exp"}]}],
            suite_id=sid,
            env="uat",
        )
        assert upsert_tool_res["upserted_count"] == 1
        assert len(client.get(f"/projects/{pid}/eval/suites/{sid}/cases", params={"env": "dev"}).json()["cases"]) == 2

        # Run eval separately in dev and uat and verify strict result/history/export isolation
        await app.state.eval_service.run_and_collect(
            entry,
            EvalRunRequest(env="dev", suite_id=sid, evaluate=False, case_ids="C1"),
        )
        await app.state.eval_service.run_and_collect(
            entry,
            EvalRunRequest(env="uat", suite_id=sid, evaluate=False, case_ids="C1"),
        )

        dev_ov = client.get(f"/projects/{pid}/eval/overview", params={"env": "dev", "suite_id": sid}).json()
        uat_ov = client.get(f"/projects/{pid}/eval/overview", params={"env": "uat", "suite_id": sid}).json()
        assert dev_ov["config"]["endpoint"] == f"http://127.0.0.1:{dev_port}/chat"
        assert uat_ov["config"]["endpoint"] == f"http://127.0.0.1:{uat_port}/chat"

        dev_detail = client.get(f"/projects/{pid}/eval/suites/{sid}/cases/C1", params={"env": "dev"}).json()["case"]
        uat_detail = client.get(f"/projects/{pid}/eval/suites/{sid}/cases/C1", params={"env": "uat"}).json()["case"]
        assert dev_detail["turns"][0]["raw_response"]["text"] == "DEV response text"
        assert uat_detail["turns"][0]["raw_response"]["text"] == "UAT response text"

        dev_hist = client.get(f"/projects/{pid}/eval/suites/{sid}/cases/C1/history", params={"env": "dev"}).json()
        uat_hist = client.get(f"/projects/{pid}/eval/suites/{sid}/cases/C1/history", params={"env": "uat"}).json()
        assert len(dev_hist["history"]) == 1 and dev_hist["history"][0]["env"] == "dev"
        assert len(uat_hist["history"]) == 1 and uat_hist["history"][0]["env"] == "uat"

        dev_runs = client.get(f"/projects/{pid}/eval/suites/{sid}/runs", params={"env": "dev"}).json()["runs"]
        uat_runs = client.get(f"/projects/{pid}/eval/suites/{sid}/runs", params={"env": "uat"}).json()["runs"]
        assert len(dev_runs) == 1 and dev_runs[0]["env"] == "dev"
        assert len(uat_runs) == 1 and uat_runs[0]["env"] == "uat"

        dev_csv = client.get(f"/projects/{pid}/eval/suites/{sid}/export-csv", params={"env": "dev"})
        uat_csv = client.get(f"/projects/{pid}/eval/suites/{sid}/export-csv", params={"env": "uat"})
        assert "DEV response text" in dev_csv.text and "UAT response text" not in dev_csv.text
        assert "UAT response text" in uat_csv.text and "DEV response text" not in uat_csv.text
    finally:
        dev_srv.shutdown()
        dev_srv.server_close()
        uat_srv.shutdown()
        uat_srv.server_close()


def test_sqlite_v3_migration_dedups_slugs_and_partitions_latest_results_by_env(tmp_path: Path) -> None:
    db_path = tmp_path / "v2_to_v3.db"
    now = time.time()
    conn = sqlite3.connect(str(db_path))
    conn.executescript(
        """
        PRAGMA user_version = 2;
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
            repo_path TEXT NOT NULL DEFAULT '',
            endpoint_config_json TEXT NOT NULL DEFAULT '{}',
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
            updated_at REAL NOT NULL,
            UNIQUE (project_id, env, slug)
        );
        CREATE TABLE eval_cases (
            suite_id TEXT NOT NULL,
            case_id TEXT NOT NULL,
            sort_order INTEGER NOT NULL DEFAULT 0,
            first_question TEXT NOT NULL DEFAULT '',
            turn_count INTEGER NOT NULL DEFAULT 0,
            turns_json TEXT NOT NULL DEFAULT '[]',
            tags_json TEXT NOT NULL DEFAULT '[]',
            updated_at REAL NOT NULL,
            archived_at REAL,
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
            finished_at REAL,
            runs_requested INTEGER NOT NULL DEFAULT 1,
            git_sha TEXT NOT NULL DEFAULT '',
            pinned INTEGER NOT NULL DEFAULT 0,
            run_name TEXT NOT NULL DEFAULT ''
        );
        CREATE TABLE eval_run_results (
            job_id TEXT NOT NULL,
            suite_id TEXT NOT NULL,
            case_id TEXT NOT NULL,
            run_index INTEGER NOT NULL DEFAULT 1,
            status TEXT NOT NULL DEFAULT 'PENDING_REVIEW',
            score REAL NOT NULL DEFAULT 0.0,
            notes TEXT NOT NULL DEFAULT '',
            result_json TEXT NOT NULL DEFAULT '{}',
            updated_at REAL NOT NULL,
            PRIMARY KEY (job_id, case_id, run_index)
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
    conn.execute("INSERT INTO projects VALUES ('p1', 'Proj', 'dev', ?, ?)", (now, now))
    # Endpoint-only uat row (empty repo_path) and repo-only dev row
    conn.execute("INSERT INTO project_environments VALUES ('p1', 'dev', '/tmp/dev', '{}')")
    conn.execute(
        "INSERT INTO project_environments VALUES ('p1', 'uat', '', ?)",
        (json.dumps({"endpoint": "https://uat.example.com/chat"}),),
    )
    # Two suites with colliding slug='default' across dev and uat
    conn.execute(
        "INSERT INTO eval_suites(id, project_id, env, slug, name, is_default, created_at, updated_at) VALUES ('p1__dev__default', 'p1', 'dev', 'default', 'Default Dev', 1, ?, ?)",
        (now, now),
    )
    conn.execute(
        "INSERT INTO eval_suites(id, project_id, env, slug, name, is_default, created_at, updated_at) VALUES ('p1__uat__default', 'p1', 'uat', 'default', 'Default UAT', 0, ?, ?)",
        (now, now + 1),
    )
    conn.execute(
        "INSERT INTO eval_cases VALUES ('p1__dev__default', 'C1', 0, 'Q', 1, '[]', '[]', ?, NULL)",
        (now,),
    )
    conn.execute(
        "INSERT INTO eval_runs(job_id, project_id, env, suite_id, status, started_at, finished_at) VALUES ('j_uat', 'p1', 'uat', 'p1__dev__default', 'completed', ?, ?)",
        (now, now),
    )
    conn.execute(
        "INSERT INTO eval_latest_results VALUES ('p1__dev__default', 'C1', 'j_uat', 'PASS', 1.0, 'ok', ?, ?)",
        (json.dumps({"id": "C1", "turns": []}), now),
    )
    conn.commit()
    conn.close()

    db = AskWorkbenchDB(db_path)
    try:
        suites = db.list_suites("p1")["suites"]
        slugs = [s["slug"] for s in suites]
        assert len(slugs) == 2
        assert len(set(slugs)) == 2  # Deduplicated cleanly during v3 migration

        # Latest result was backfilled with env='uat' from eval_runs.env
        uat_summary = db.get_suite_summary("p1__dev__default", env="uat")
        dev_summary = db.get_suite_summary("p1__dev__default", env="dev")
        assert uat_summary["pass_count"] == 1
        assert uat_summary["evaluated_cases"] == 1
        assert dev_summary["pass_count"] == 0
        assert dev_summary["evaluated_cases"] == 0
        assert dev_summary["total_cases"] == 1
    finally:
        db.close()
