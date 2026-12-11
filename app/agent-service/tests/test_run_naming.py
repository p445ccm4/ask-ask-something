from __future__ import annotations

import json
import sqlite3
import time
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient
import pytest

from ask_workbench import eval_runner
from ask_workbench.ask_workbench_db import AskWorkbenchDB
from ask_workbench.config import Settings
from ask_workbench.eval_service import PlaygroundPromoteRequest
from ask_workbench.main import create_app


def test_legacy_db_migration_backfills_human_readable_run_names_and_numbers(
    tmp_path: Path,
) -> None:
    db_path = tmp_path / "legacy_runs.db"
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
        """
    )
    now = time.time()
    repo = tmp_path / "repo"
    repo.mkdir()
    conn.execute("INSERT INTO projects VALUES ('p1', 'Legacy', 'dev', ?, ?)", (now, now))
    conn.execute("INSERT INTO project_environments VALUES ('p1', 'dev', ?)", (str(repo),))
    conn.execute(
        "INSERT INTO eval_suites VALUES ('s1', 'p1', 'dev', 'default', 'Suite A', '', '{}', '', '{}', '', 1, ?, ?)",
        (now, now),
    )
    conn.execute(
        "INSERT INTO eval_suites VALUES ('s2', 'p1', 'dev', 'other', 'Suite B', '', '{}', '', '{}', '', 0, ?, ?)",
        (now, now),
    )
    # Out-of-order started_at timestamps on s1 to confirm chronological ordering
    conn.execute(
        "INSERT INTO eval_runs VALUES ('eval_second', 'p1', 'dev', 's1', 'completed', 0, '', '[]', '{}', ?, ?)",
        (now - 10, now - 9),
    )
    conn.execute(
        "INSERT INTO eval_runs VALUES ('eval_first', 'p1', 'dev', 's1', 'completed', 0, '', '[]', '{}', ?, ?)",
        (now - 50, now - 49),
    )
    conn.execute(
        "INSERT INTO eval_runs VALUES ('eval_other_1', 'p1', 'dev', 's2', 'completed', 0, '', '[]', '{}', ?, ?)",
        (now - 5, now - 4),
    )
    conn.commit()
    conn.close()

    db = AskWorkbenchDB(db_path)
    assert db.get_run("eval_first")["name"] == "Run 1"
    assert db.get_run("eval_first")["run_number"] == 1
    assert db.get_run("eval_second")["name"] == "Run 2"
    assert db.get_run("eval_second")["run_number"] == 2
    assert db.get_run("eval_other_1")["name"] == "Run 1"
    assert db.get_run("eval_other_1")["run_number"] == 1

    assert db.get_suite("s1")["next_run_number"] == 3
    assert db.get_suite("s2")["next_run_number"] == 2

    # Idempotent when reopened
    db.close()
    db2 = AskWorkbenchDB(db_path)
    assert db2.get_run("eval_first")["name"] == "Run 1"
    assert db2.get_suite("s1")["next_run_number"] == 3
    created = db2.create_run(
        job_id="eval_third",
        project_id="p1",
        env="dev",
        suite_id="s1",
        name="  Custom Name  ",
    )
    assert created == {"name": "Custom Name", "run_number": 3}
    assert db2.get_suite("s1")["next_run_number"] == 4


def test_monotonic_run_numbering_across_deletes_and_pruning(tmp_path: Path) -> None:
    repo = tmp_path / "repo"
    repo.mkdir()
    db = AskWorkbenchDB(tmp_path / "workbench.db")
    proj = db.create_project("NamingProj", {"dev": str(repo)}, project_id="p_num")
    suite = db.upsert_suite(proj["id"], "dev", "Default", is_default=True)
    sid = suite["id"]

    assert db.get_suite(sid)["next_run_number"] == 1

    m1 = db.create_run(job_id="eval_01", project_id=proj["id"], env="dev", suite_id=sid, name="Baseline")
    assert m1 == {"name": "Baseline", "run_number": 1}

    m2 = db.create_run(job_id="eval_02", project_id=proj["id"], env="dev", suite_id=sid, name="   ")
    assert m2 == {"name": "Run 2", "run_number": 2}

    # Deleting Run 2 must not cause the next run to reuse 2
    assert db.delete_run("eval_02") is True
    m3 = db.create_run(job_id="eval_03", project_id=proj["id"], env="dev", suite_id=sid, name="")
    assert m3 == {"name": "Run 3", "run_number": 3}

    # Create 35 more runs so auto-pruning deletes oldest unpinned runs; next_run_number stays monotonic
    for idx in range(4, 39):
        jid = f"eval_{idx:02d}"
        meta = db.create_run(job_id=jid, project_id=proj["id"], env="dev", suite_id=sid)
        assert meta == {"name": f"Run {idx}", "run_number": idx}
        db.finish_run(jid, status="completed", exit_code=0)

    assert db.get_suite(sid)["next_run_number"] == 39
    m39 = db.create_run(job_id="eval_39", project_id=proj["id"], env="dev", suite_id=sid)
    assert m39 == {"name": "Run 39", "run_number": 39}


@pytest.mark.asyncio
async def test_run_naming_api_sse_cases_history_compare_playground_and_collect(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    repo = tmp_path / "repo"
    repo.mkdir()
    settings = Settings(data_dir=tmp_path / "data")
    app = create_app(settings)

    async def fake_run_eval_batch(
        *,
        db: AskWorkbenchDB | None = None,
        suite_id: str | None = None,
        job_id: str | None = None,
        on_case_complete: Any = None,
        **kwargs: Any,
    ) -> list[dict[str, Any]]:
        rec = {
            "id": "C1",
            "eval_review": {"status": "PASS", "score": 1.0, "notes": "Good"},
            "turns": [{"turn": 1, "question": "Q1", "raw_response": "A1"}],
        }
        if db and suite_id and job_id:
            db.record_case_result(
                suite_id=suite_id,
                case_id="C1",
                record=rec,
                job_id=job_id,
                run_index=1,
            )
        if on_case_complete:
            on_case_complete(1, rec)
        return [rec]

    monkeypatch.setattr(eval_runner, "run_eval_batch", fake_run_eval_batch)

    with TestClient(app) as client:
        proj = client.post(
            "/projects",
            json={"name": "NameApp", "environments": {"dev": str(repo)}},
        ).json()["project"]
        pid = proj["id"]
        suite = app.state.db.upsert_suite(
            pid,
            "dev",
            "Suite 1",
            config={"endpoint": "https://agent.invalid/chat"},
            is_default=True,
        )
        sid = suite["id"]
        app.state.db.upsert_cases(
            sid,
            [{"id": "C1", "turns": [{"question": "Q1", "expected_answer": "A1"}]}],
            replace_all=True,
        )

        # 1. Start run with custom name
        r1 = client.post(
            f"/projects/{pid}/eval/run",
            json={"suite_id": sid, "env": "dev", "name": "Alice · Prompt v2"},
        )
        assert r1.status_code == 200
        j1_data = r1.json()
        assert j1_data["name"] == "Alice · Prompt v2"
        assert j1_data["run_number"] == 1
        j1 = j1_data["job_id"]

        stream1 = client.get(f"/eval/jobs/{j1}/stream")
        assert stream1.status_code == 200
        first_data_line = next(
            ln for ln in stream1.text.splitlines() if ln.startswith("data:")
        )
        snapshot_ev = json.loads(first_data_line[len("data:") :].strip())
        assert snapshot_ev["type"] == "snapshot"
        assert snapshot_ev["name"] == "Alice · Prompt v2"
        assert snapshot_ev["run_number"] == 1

        # 2. Start run with empty name -> auto-receives Run 2
        r2 = client.post(
            f"/projects/{pid}/eval/run",
            json={"suite_id": sid, "env": "dev", "name": "   "},
        )
        assert r2.status_code == 200
        j2_data = r2.json()
        assert j2_data["name"] == "Run 2"
        assert j2_data["run_number"] == 2
        j2 = j2_data["job_id"]
        client.get(f"/eval/jobs/{j2}/stream")

        # 3. Overview, cases, case detail, case history, compare all carry run names & next_run_number
        ov = client.get(f"/projects/{pid}/eval/overview", params={"env": "dev", "suite_id": sid}).json()
        assert ov["active_suite"]["next_run_number"] == 3
        runs_by_id = {r["job_id"]: r for r in ov["runs"]}
        assert runs_by_id[j1]["name"] == "Alice · Prompt v2"
        assert runs_by_id[j2]["name"] == "Run 2"
        c1 = next(c for c in ov["cases"] if c["id"] == "C1")
        assert c1["run_name"] == "Run 2"
        assert c1["run_number"] == 2

        det1 = client.get(
            f"/projects/{pid}/eval/suites/{sid}/cases/C1",
            params={"job_id": j1},
        ).json()["case"]
        assert det1["run_name"] == "Alice · Prompt v2"
        assert det1["run_number"] == 1

        hist = client.get(
            f"/projects/{pid}/eval/suites/{sid}/cases/C1/history",
            params={"env": "dev"},
        ).json()["history"]
        assert [h["run_name"] for h in hist[:2]] == ["Run 2", "Alice · Prompt v2"]

        cmp_data = client.get(
            f"/projects/{pid}/eval/suites/{sid}/runs/compare",
            params={"base_job_id": j1, "target_job_id": j2},
        ).json()
        assert cmp_data["base_run"]["name"] == "Alice · Prompt v2"
        assert cmp_data["target_run"]["name"] == "Run 2"

        # 4. Playground promote auto-assigns Run 3
        eval_svc = app.state.eval_service
        proj_entry = app.state.registry.get_entry(pid)
        promo = eval_svc.promote_playground_case(
            proj_entry,
            sid,
            PlaygroundPromoteRequest(
                case_id="C2",
                turns=[{"turn": 1, "question": "Hi", "raw_response": "Hello"}],
                eval_review={"status": "PASS", "score": 1.0, "notes": "ok"},
                env="dev",
            ),
        )
        assert promo["run_name"] == "Run 3"
        assert promo["run_number"] == 3

        # 5. Non-interactive run_and_collect (AI Assistant) auto-assigns Run 4
        from ask_workbench.eval_service import EvalRunRequest

        collected = await eval_svc.run_and_collect(
            proj_entry,
            EvalRunRequest(suite_id=sid, env="dev", case_ids="C1"),
        )
        assert collected["name"] == "Run 4"
        assert collected["run_number"] == 4
