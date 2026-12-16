from __future__ import annotations

import json
import sqlite3
import time
from pathlib import Path

import pytest

from ask_workbench.ask_workbench_db import AskWorkbenchDB


def test_app_settings_defaults_and_persistence(tmp_path: Path) -> None:
    db_path = tmp_path / "app.db"
    db = AskWorkbenchDB(db_path)
    try:
        assert db.get_app_settings() == {
            "eval_concurrency": 50,
            "theme": "system",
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

        with pytest.raises(ValueError):
            db.update_app_settings(theme="sepia")

        # Unchanged after rejected writes
        assert db.get_app_settings() == {
            "eval_concurrency": 50,
            "theme": "system",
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
        """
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
        assert db.get_app_settings() == {"eval_concurrency": 50, "theme": "system"}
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
