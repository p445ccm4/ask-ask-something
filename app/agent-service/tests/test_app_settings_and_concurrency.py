from __future__ import annotations

import json
import sqlite3
import time
from pathlib import Path
from typing import Any

import pytest

from ask_workbench.ask_workbench_db import AskWorkbenchDB


def test_app_settings_defaults_and_persistence(tmp_path: Path) -> None:
    db_path = tmp_path / "app.db"
    db = AskWorkbenchDB(db_path)
    try:
        assert db.get_app_settings() == {
            "eval_concurrency": 50,
            "theme": "light",
        }
        assert db.get_eval_concurrency() == 50

        updated = db.update_app_settings(eval_concurrency=75, theme="dark")
        assert updated == {
            "eval_concurrency": 75,
            "theme": "dark",
        }
    finally:
        db.close()

    # Re-open from disk and confirm persistence
    db2 = AskWorkbenchDB(db_path)
    try:
        assert db2.get_app_settings() == {
            "eval_concurrency": 75,
            "theme": "dark",
        }
        assert db2.get_eval_concurrency() == 75
    finally:
        db2.close()


def test_app_settings_validation_rejects_invalid_values(tmp_path: Path) -> None:
    db = AskWorkbenchDB(tmp_path / "app.db")
    try:
        for bad_conc in (0, -5, 201, True):
            with pytest.raises(ValueError):
                db.update_app_settings(eval_concurrency=bad_conc)  # type: ignore[arg-type]

        for bad_theme in ("sepia", "system"):
            with pytest.raises(ValueError):
                db.update_app_settings(theme=bad_theme)

        # Unchanged after rejected writes
        assert db.get_app_settings() == {
            "eval_concurrency": 50,
            "theme": "light",
        }
    finally:
        db.close()


def test_legacy_migration_strips_suite_concurrency_and_seeds_app_settings(tmp_path: Path) -> None:
    db_path = tmp_path / "legacy_conc.db"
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
            next_run_number INTEGER NOT NULL DEFAULT 1,
            created_at REAL NOT NULL,
            updated_at REAL NOT NULL
        );
        CREATE TABLE app_settings (
            key TEXT PRIMARY KEY,
            value_json TEXT NOT NULL,
            updated_at REAL NOT NULL
        );
        """
    )
    conn.execute(
        "INSERT INTO app_settings(key, value_json, updated_at) VALUES (?, ?, ?)",
        ("theme", json.dumps("system"), now),
    )
    conn.execute(
        "INSERT INTO projects(id, name, active_env, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
        ("ask-hr-dev", "AskHR", "dev", now, now),
    )
    conn.execute(
        "INSERT INTO project_environments(project_id, env, repo_path, endpoint_config_json) VALUES (?, ?, ?, ?)",
        ("ask-hr-dev", "dev", "", json.dumps({"endpoint": "https://example.invalid/chat"})),
    )
    conn.execute(
        """
        INSERT INTO eval_suites(
            id, project_id, env, slug, name, description,
            config_json, rubric_md, excel_mapping_json, source_xlsx_name,
            is_default, next_run_number, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            "ask-hr-dev__dev__default",
            "ask-hr-dev",
            "dev",
            "default",
            "AskHR Suite",
            "",
            json.dumps(
                {
                    "agent_name": "AskHR",
                    "concurrency": 10.0,
                    "judge": {"model": "gemini-4-carbon", "location": "global"},
                    "timeout_seconds": 180.0,
                }
            ),
            "",
            "{}",
            "",
            1,
            1,
            now,
            now,
        ),
    )
    conn.commit()
    conn.close()

    db = AskWorkbenchDB(db_path)
    try:
        suite = db.get_suite("ask-hr-dev__dev__default")
        assert "concurrency" not in suite["config"]
        assert suite["config"]["agent_name"] == "AskHR"
        assert suite["config"]["judge"]["model"] == "gemini-4-carbon"
        assert db.get_app_settings() == {"eval_concurrency": 50, "theme": "light"}
    finally:
        db.close()


def test_upsert_suite_strips_per_suite_concurrency(tmp_path: Path) -> None:
    db = AskWorkbenchDB(tmp_path / "app.db")
    try:
        db.create_project(
            "Project 1",
            {},
            project_id="p1",
            env_endpoints={"dev": {"endpoint": "https://example.invalid/chat"}},
        )
        created = db.upsert_suite(
            "p1",
            "dev",
            "Suite 1",
            config={"concurrency": 10, "judge": {"model": "gemini-4-argon"}},
        )
        assert "concurrency" not in created["config"]
        assert created["config"]["judge"] == {"model": "gemini-4-argon"}

        updated = db.upsert_suite(
            "p1",
            "dev",
            "Suite 1",
            suite_id=created["id"],
            config={"concurrency": 25, "timeout_seconds": 120},
        )
        assert "concurrency" not in updated["config"]
        assert updated["config"]["timeout_seconds"] == 120
    finally:
        db.close()


def test_settings_api_get_and_patch(tmp_path: Path) -> None:
    from fastapi.testclient import TestClient

    from ask_workbench.config import Settings
    from ask_workbench.main import create_app

    app = create_app(Settings(data_dir=tmp_path / "data"))
    client = TestClient(app)

    res = client.get("/settings")
    assert res.status_code == 200
    assert res.json() == {"eval_concurrency": 50, "theme": "light"}

    res = client.patch("/settings", json={"eval_concurrency": 90, "theme": "dark"})
    assert res.status_code == 200
    assert res.json() == {"eval_concurrency": 90, "theme": "dark"}

    # Invalid inputs rejected with 422
    for bad_payload in (
        {"eval_concurrency": 0},
        {"eval_concurrency": 201},
        {"eval_concurrency": True},
        {"theme": "sepia"},
        {"theme": "system"},
    ):
        bad_res = client.patch("/settings", json=bad_payload)
        assert bad_res.status_code == 422

    # Unchanged after rejected writes
    res2 = client.get("/settings")
    assert res2.status_code == 200
    assert res2.json() == {"eval_concurrency": 90, "theme": "dark"}


def test_load_suite_eval_config_uses_app_settings_concurrency(tmp_path: Path) -> None:
    from ask_workbench import eval_runner

    assert eval_runner.DEFAULT_CONCURRENCY == 50

    db = AskWorkbenchDB(tmp_path / "app.db")
    try:
        db.create_project(
            "Project 1",
            {},
            project_id="p1",
            env_endpoints={"dev": {"endpoint": "https://example.invalid/chat", "auth": {"mode": "none"}}},
        )
        suite = db.upsert_suite("p1", "dev", "Suite 1", config={"judge": {"model": "gemini-4-argon"}})

        # Even if raw DB somehow had a legacy concurrency key, loader ignores it and uses app_settings
        with db._connect() as conn:  # noqa: SLF001
            conn.execute(
                "UPDATE eval_suites SET config_json = ? WHERE id = ?",
                (json.dumps({"concurrency": 10, "judge": {"model": "gemini-4-argon"}}), suite["id"]),
            )
            conn.commit()

        cfg, _ = eval_runner.load_suite_eval_config(db=db, suite_id=suite["id"])
        assert cfg["concurrency"] == 50

        db.update_app_settings(eval_concurrency=80)
        cfg2, _ = eval_runner.load_suite_eval_config(db=db, suite_id=suite["id"])
        assert cfg2["concurrency"] == 80

        # Explicit one-off override (e.g. CLI --concurrency or run req) still honored
        cfg3, _ = eval_runner.load_suite_eval_config(
            db=db,
            suite_id=suite["id"],
            overrides={"concurrency": 25},
        )
        assert cfg3["concurrency"] == 25
    finally:
        db.close()


@pytest.mark.asyncio
async def test_agent_runner_run_eval_check_uses_app_settings_concurrency(tmp_path: Path) -> None:
    from ask_workbench.agent_runner import build_host_tools
    from ask_workbench.workspaces import ProjectEntry

    db = AskWorkbenchDB(tmp_path / "app.db")
    try:
        db.create_project(
            "Project 1",
            {},
            project_id="p1",
            env_endpoints={"dev": {"endpoint": "https://example.invalid/chat", "auth": {"mode": "none"}}},
        )
        suite = db.upsert_suite("p1", "dev", "Suite 1", config={"judge": {"model": "gemini-4-argon"}})
        proj = ProjectEntry(
            id="p1",
            name="Project 1",
            active_env="dev",
            environments={},
            env_endpoints={"dev": {"endpoint": "https://example.invalid/chat"}},
        )

        captured_reqs: list[Any] = []

        class _FakeEvalService:
            def __init__(self, target_db: AskWorkbenchDB) -> None:
                self.db = target_db

            async def run_and_collect(self, _proj: Any, req: Any) -> dict[str, Any]:
                captured_reqs.append(req)
                return {"job_id": "job_fake", "runs_requested": req.runs, "summary": {}, "cases": []}

        fake_svc = _FakeEvalService(db)
        tools = {fn.__name__: fn for fn in build_host_tools(proj, fake_svc, "unsandboxed_auto")}  # type: ignore[arg-type]

        # Even with runs >= 25, concurrency=None must NOT be overwritten to 25 (or 10)
        await tools["run_eval_check"](case_ids="C-01", runs=30, suite_id=suite["id"])
        assert len(captured_reqs) == 1
        assert captured_reqs[0].concurrency is None

        # Explicit per-call concurrency still passes through
        await tools["run_eval_check"](case_ids="C-01", runs=30, concurrency=25, suite_id=suite["id"])
        assert len(captured_reqs) == 2
        assert captured_reqs[1].concurrency == 25
    finally:
        db.close()

