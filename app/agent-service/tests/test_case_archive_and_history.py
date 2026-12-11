from __future__ import annotations

import csv
import io
import sqlite3
from pathlib import Path
from fastapi.testclient import TestClient

from ask_workbench.ask_workbench_db import AskWorkbenchDB
from ask_workbench.config import Settings
from ask_workbench.main import create_app


def _seed_project_with_run(
    tmp_path: Path,
) -> tuple[TestClient, AskWorkbenchDB, str, str, str]:
    repo_dir = tmp_path / "repo-dev"
    (repo_dir / ".git").mkdir(parents=True)

    settings = Settings(data_dir=tmp_path / "data")
    app = create_app(settings)
    client = TestClient(app)
    db = AskWorkbenchDB(settings.workbench_db_file)

    proj_resp = client.post(
        "/projects",
        json={"name": "Archive Demo", "environments": {"dev": str(repo_dir)}},
    )
    assert proj_resp.status_code == 200
    pid = proj_resp.json()["project"]["id"]

    suite_resp = client.post(
        f"/projects/{pid}/eval/suites",
        json={
            "env": "dev",
            "name": "Core Eval",
            "config": {"agent_name": "DemoAgent", "endpoint": "https://example.invalid/chat"},
        },
    )
    assert suite_resp.status_code == 200
    sid = suite_resp.json()["suite"]["id"]

    cases_payload = [
        {
            "id": "Q001",
            "turns": [{"question": "First active question?", "expected_answer": "Ans 1"}],
            "tags": ["smoke"],
        },
        {
            "id": "Q002",
            "turns": [
                {"question": "Second multi turn 1?", "expected_answer": "Ans 2a"},
                {"question": "Second multi turn 2?", "expected_answer": "Ans 2b"},
            ],
            "tags": ["multi"],
        },
        {
            "id": "Q003",
            "turns": [{"question": "Third failing question?", "expected_answer": "Ans 3"}],
            "tags": ["regression"],
        },
    ]
    up = client.post(
        f"/projects/{pid}/eval/suites/{sid}/cases",
        json={"cases": cases_payload, "replace_all": True},
    )
    assert up.status_code == 200

    # Simulate a historical completed 2-run job covering all 3 cases
    job_id = "eval_hist01"
    db.create_run(
        job_id=job_id,
        project_id=pid,
        env="dev",
        suite_id=sid,
        endpoint="https://example.invalid/chat",
        command=["ask-eval-run", "--suite-id", sid],
        runs_requested=2,
        case_ids_filter="",
        git_sha="abc1234",
        triggered_by="Tester",
    )
    for run_idx in (1, 2):
        db.record_case_result(
            suite_id=sid,
            case_id="Q001",
            job_id=job_id,
            run_index=run_idx,
            record={
                "id": "Q001",
                "eval_review": {"status": "PASS", "score": 1.0, "notes": "Good Q1"},
                "turns": [
                    {
                        "turn": 1,
                        "question": "First active question?",
                        "expected_answer": "Ans 1",
                        "raw_response": {"text": "Agent answer 1"},
                        "eval_review": {"status": "PASS", "score": 1.0, "notes": "OK"},
                    }
                ],
            },
        )
        db.record_case_result(
            suite_id=sid,
            case_id="Q002",
            job_id=job_id,
            run_index=run_idx,
            record={
                "id": "Q002",
                "eval_review": {"status": "FAIL", "score": 0.0, "notes": "Missed Q2"},
                "turns": [
                    {
                        "turn": 1,
                        "question": "Second multi turn 1?",
                        "expected_answer": "Ans 2a",
                        "raw_response": {"text": "Agent reply 2a"},
                        "eval_review": {"status": "FAIL", "score": 0.0, "notes": "Bad"},
                    },
                    {
                        "turn": 2,
                        "question": "Second multi turn 2?",
                        "expected_answer": "Ans 2b",
                        "raw_response": {"text": "Agent reply 2b"},
                        "eval_review": {"status": "PASS", "score": 1.0, "notes": "OK"},
                    },
                ],
            },
        )
        db.record_case_result(
            suite_id=sid,
            case_id="Q003",
            job_id=job_id,
            run_index=run_idx,
            record={
                "id": "Q003",
                "eval_review": {"status": "PARTIAL", "score": 0.5, "notes": "Partial Q3"},
                "turns": [
                    {
                        "turn": 1,
                        "question": "Third failing question?",
                        "expected_answer": "Ans 3",
                        "raw_response": {"text": "Agent reply 3"},
                        "eval_review": {"status": "PARTIAL", "score": 0.5, "notes": "Partial"},
                    }
                ],
            },
        )
    summary = db.compute_run_summary(job_id, suite_id=sid)
    db.finish_run(job_id, status="completed", exit_code=0, summary=summary)
    return client, db, pid, sid, job_id


def test_archive_restore_preserves_expectations_timestamp_and_excludes_from_active(
    tmp_path: Path,
) -> None:
    client, db, pid, sid, _ = _seed_project_with_run(tmp_path)

    before_detail = db.get_case_detail(sid, "Q002")
    orig_case_updated_at = before_detail["case_updated_at"]
    assert before_detail["archived"] is False
    assert before_detail["has_edited_expectations"] is False

    # Archive Q002 via API (case-insensitive check on Q003 too? Test canonical batch Q002)
    arch_resp = client.post(
        f"/projects/{pid}/eval/suites/{sid}/cases/archive",
        json={"case_ids": ["q002"]},
    )
    assert arch_resp.status_code == 200
    arch_data = arch_resp.json()
    assert arch_data["ok"] is True
    assert arch_data["updated_count"] == 1
    assert arch_data["case_ids"] == ["Q002"]
    assert arch_data["archived"] is True

    # Summary reflects only active cases (Q001 PASS, Q003 PARTIAL)
    summ = arch_data["summary"]
    assert summ["total_cases"] == 2
    assert summ["archived_cases"] == 1
    assert summ["evaluated_cases"] == 2
    assert summ["pass_count"] == 1
    assert summ["partial_count"] == 1
    assert summ["fail_count"] == 0
    assert summ["failing_ids"] == ["Q003"]

    # list_suites reflects active totals + archived count
    suites_page = db.list_suites(pid, "dev")
    suite_item = next(s for s in suites_page["suites"] if s["id"] == sid)
    assert suite_item["total_cases"] == 2
    assert suite_item["archived_cases"] == 1
    assert suite_item["fail_count"] == 0

    # Working view excludes Q002; Archived view shows only Q002
    ov_active = client.get(
        f"/projects/{pid}/eval/overview",
        params={"env": "dev", "suite_id": sid, "archived": "active"},
    )
    assert ov_active.status_code == 200
    assert [c["id"] for c in ov_active.json()["cases"]] == ["Q001", "Q003"]

    ov_arch = client.get(
        f"/projects/{pid}/eval/overview",
        params={"env": "dev", "suite_id": sid, "archived": "archived"},
    )
    assert ov_arch.status_code == 200
    arch_cases = ov_arch.json()["cases"]
    assert [c["id"] for c in arch_cases] == ["Q002"]
    assert arch_cases[0]["archived"] is True
    assert arch_cases[0]["status"] == "FAIL"

    # load_runner_inputs (Run All) excludes archived Q002
    _, _, _, runner_questions, _ = db.load_runner_inputs(sid)
    assert [q["id"] for q in runner_questions] == ["Q001", "Q003"]

    # Default export (active working set) excludes archived Q002
    active_export = db.list_full_results_for_export(sid)
    assert [r["id"] for r in active_export] == ["Q001", "Q003"]

    # Running ONLY archived case fails cleanly with 400 and does NOT create a ghost run
    runs_before = len(db.list_runs(sid))
    run_resp = client.post(
        f"/projects/{pid}/eval/run",
        json={"env": "dev", "suite_id": sid, "case_ids": "Q002"},
    )
    assert run_resp.status_code == 400
    assert "archived" in run_resp.json()["detail"].lower()
    assert len(db.list_runs(sid)) == runs_before

    # Restore Q002 via API and verify latest result + updated_at preserved cleanly
    rest_resp = client.post(
        f"/projects/{pid}/eval/suites/{sid}/cases/restore",
        json={"case_ids": ["Q002"]},
    )
    assert rest_resp.status_code == 200
    rest_data = rest_resp.json()
    assert rest_data["updated_count"] == 1
    assert rest_data["summary"]["total_cases"] == 3
    assert rest_data["summary"]["archived_cases"] == 0
    assert rest_data["summary"]["fail_count"] == 1

    after_detail = db.get_case_detail(sid, "Q002")
    assert after_detail["archived"] is False
    assert after_detail["case_updated_at"] == orig_case_updated_at
    assert after_detail["has_edited_expectations"] is False
    assert after_detail["eval_review"]["status"] == "FAIL"


def test_historical_run_snapshots_survive_archive_and_hard_delete(tmp_path: Path) -> None:
    client, db, pid, sid, job_id = _seed_project_with_run(tmp_path)

    # Archive Q002 and hard-delete Q003
    assert client.post(
        f"/projects/{pid}/eval/suites/{sid}/cases/archive",
        json={"case_ids": ["Q002"]},
    ).status_code == 200
    del_resp = client.delete(f"/projects/{pid}/eval/suites/{sid}/cases/Q003")
    assert del_resp.status_code == 200
    assert del_resp.json()["deleted"] is True

    # Delete non-existent case returns 404 (not 200)
    assert (
        client.delete(f"/projects/{pid}/eval/suites/{sid}/cases/NON_EXISTENT").status_code
        == 404
    )

    # Create a newer run on only Q001 (active) so Q002 stays excluded from newer runs
    job2 = "eval_curr02"
    db.create_run(
        job_id=job2,
        project_id=pid,
        env="dev",
        suite_id=sid,
        endpoint="https://example.invalid/chat",
        command=["ask-eval-run", "--suite-id", sid],
        runs_requested=1,
        case_ids_filter="",
        git_sha="def5678",
        triggered_by="Tester",
    )
    db.record_case_result(
        suite_id=sid,
        case_id="Q001",
        job_id=job2,
        run_index=1,
        record={
            "id": "Q001",
            "eval_review": {"status": "PASS", "score": 1.0, "notes": "Now passing too"},
            "turns": [
                {
                    "turn": 1,
                    "question": "First active question?",
                    "expected_answer": "Ans 1",
                    "raw_response": {"text": "Agent answer 1 v2"},
                    "eval_review": {"status": "PASS", "score": 1.0, "notes": "OK"},
                }
            ],
        },
    )
    db.finish_run(
        job2,
        status="completed",
        exit_code=0,
        summary=db.compute_run_summary(job2, suite_id=sid),
    )

    # New run summary only reflects Q001 (1 total case, not polluted by archived Q002)
    sum2 = db.get_suite_summary(sid, job_id=job2)
    assert sum2["total_cases"] == 1
    assert sum2["pass_count"] == 1
    assert sum2["archived_cases"] == 1

    # Old historical run STILL contains Q001, Q002 (archived), and Q003 (deleted)!
    hist_cases = client.get(
        f"/projects/{pid}/eval/suites/{sid}/cases",
        params={"env": "dev", "job_id": job_id, "archived": "active"},
    )
    assert hist_cases.status_code == 200
    items = {c["id"]: c for c in hist_cases.json()["cases"]}
    assert set(items.keys()) == {"Q001", "Q002", "Q003"}
    assert items["Q001"]["archived"] is False
    assert items["Q002"]["archived"] is True
    assert items["Q003"]["archived"] is True
    assert items["Q003"]["first_question"] == "Third failing question?"
    assert items["Q003"]["status"] == "PARTIAL"

    # Case detail in historical job works for BOTH archived Q002 and hard-deleted Q003
    d2 = client.get(
        f"/projects/{pid}/eval/suites/{sid}/cases/Q002",
        params={"env": "dev", "job_id": job_id},
    )
    assert d2.status_code == 200
    assert d2.json()["case"]["archived"] is True
    assert len(d2.json()["case"]["iterations"]) == 2

    d3 = client.get(
        f"/projects/{pid}/eval/suites/{sid}/cases/Q003",
        params={"env": "dev", "job_id": job_id},
    )
    assert d3.status_code == 200
    c3 = d3.json()["case"]
    assert c3["archived"] is True
    assert c3["eval_review"]["status"] == "PARTIAL"
    assert c3["turns"][0]["question"] == "Third failing question?"
    assert c3["turns"][0]["raw_response"]["text"] == "Agent reply 3"

    # Case history endpoint works for archived Q002 AND hard-deleted Q003
    h2 = client.get(
        f"/projects/{pid}/eval/suites/{sid}/cases/Q002/history",
        params={"env": "dev"},
    )
    assert h2.status_code == 200
    assert [x["job_id"] for x in h2.json()["history"]] == [job_id]

    h3 = client.get(
        f"/projects/{pid}/eval/suites/{sid}/cases/Q003/history",
        params={"env": "dev"},
    )
    assert h3.status_code == 200
    assert [x["job_id"] for x in h3.json()["history"]] == [job_id]

    # CSV export of historical job preserves all 3 cases (all iterations + single run)
    csv_all = client.get(
        f"/projects/{pid}/eval/suites/{sid}/export-csv",
        params={"env": "dev", "job_id": job_id},
    )
    assert csv_all.status_code == 200
    parsed_rows = list(csv.DictReader(io.StringIO(csv_all.text)))
    exported_ids = {r.get("Case ID") or r.get("case_id") or r.get("id") for r in parsed_rows}
    # Check using DB list_full_results_for_export directly as well
    all_iter_records = db.list_full_results_for_export(
        sid, job_id=job_id, all_iterations=True
    )
    assert len(all_iter_records) == 6
    assert {r["id"] for r in all_iter_records} == {"Q001", "Q002", "Q003"}

    single_run_records = db.list_full_results_for_export(
        sid, job_id=job_id, run_index=1
    )
    assert [r["id"] for r in single_run_records] == ["Q001", "Q002", "Q003"]

    # Run comparison preserves deleted & archived cases with fallback question
    cmp_resp = client.get(
        f"/projects/{pid}/eval/suites/{sid}/runs/compare",
        params={"base_job_id": job_id, "target_job_id": job2},
    )
    assert cmp_resp.status_code == 200
    cmp_data = cmp_resp.json()
    only_base_by_id = {x["case_id"]: x for x in cmp_data["only_in_base"]}
    assert set(only_base_by_id.keys()) == {"Q002", "Q003"}
    assert only_base_by_id["Q002"]["archived"] is True
    assert only_base_by_id["Q003"]["archived"] is True
    assert only_base_by_id["Q003"]["first_question"] == "Third failing question?"


def test_reupsert_and_playground_promote_handling_for_archived_cases(tmp_path: Path) -> None:
    client, _, pid, sid, _ = _seed_project_with_run(tmp_path)

    client.post(
        f"/projects/{pid}/eval/suites/{sid}/cases/archive",
        json={"case_ids": ["Q001"]},
    )

    # Promoting with same ID without overwrite warns about Archived Cases
    conflict = client.post(
        f"/projects/{pid}/eval/suites/{sid}/playground/promote",
        json={
            "case_id": "Q001",
            "turns": [{"question": "New q?"}],
            "overwrite": False,
        },
    )
    assert conflict.status_code == 409
    assert "Archived Cases" in conflict.json()["detail"]

    # Promoting with overwrite=True clears archived_at
    promoted = client.post(
        f"/projects/{pid}/eval/suites/{sid}/playground/promote",
        json={
            "case_id": "Q001",
            "turns": [{"question": "Restored q?"}],
            "overwrite": True,
        },
    )
    assert promoted.status_code == 200
    assert promoted.json()["case"]["archived"] is False
    assert promoted.json()["summary"]["total_cases"] == 3


def test_migrates_legacy_eval_cases_table_without_archived_at(tmp_path: Path) -> None:
    db_file = tmp_path / "legacy.db"
    conn = sqlite3.connect(db_file)
    conn.executescript(
        """
        CREATE TABLE projects (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            active_env TEXT NOT NULL DEFAULT 'dev',
            created_at REAL NOT NULL,
            updated_at REAL NOT NULL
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
        """
    )
    conn.close()

    # Initializing AskWorkbenchDB migrates the column + index cleanly
    db = AskWorkbenchDB(db_file)
    with sqlite3.connect(db_file) as verify_conn:
        cols = {
            r[1] for r in verify_conn.execute("PRAGMA table_info(eval_cases)").fetchall()
        }
        assert "archived_at" in cols
        indexes = {
            r[1] for r in verify_conn.execute("PRAGMA index_list(eval_cases)").fetchall()
        }
        assert "idx_eval_cases_archived" in indexes
    assert db.list_projects() == []
