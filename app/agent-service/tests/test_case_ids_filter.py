from __future__ import annotations

import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import subprocess
import sys
import threading
import time

from fastapi.testclient import TestClient

from ask_workbench.ask_workbench_db import (
    AskWorkbenchDB,
    parse_case_ids_filter,
    parse_case_ids_list,
    resolve_case_ids_filter,
    serialize_case_ids_filter,
)
from ask_workbench.config import Settings
from ask_workbench.main import create_app
from ask_workbench.workspaces import ProjectRegistry


def test_case_ids_filter_helpers_preserve_commas_spaces_and_csv_compat() -> None:
    comma_id = "Show storyline, when prompting with document."
    bracket_id = "[Draft] Case, 2"

    # Explicit list preserves commas and spaces verbatim
    assert parse_case_ids_list([f" {comma_id} ", comma_id, "", "PG-001"]) == [
        comma_id,
        "PG-001",
    ]
    assert parse_case_ids_filter([comma_id, "PG-001"]) == {comma_id, "PG-001"}

    # Serialization uses JSON only when commas or leading '[' are present
    assert serialize_case_ids_filter(["PG-001"]) == "PG-001"
    assert serialize_case_ids_filter(["PG-001", "PG-002"]) == "PG-001,PG-002"
    encoded_single = serialize_case_ids_filter([comma_id])
    assert encoded_single == json.dumps([comma_id])
    assert parse_case_ids_list(encoded_single) == [comma_id]

    encoded_multi = serialize_case_ids_filter([comma_id, bracket_id])
    assert parse_case_ids_list(encoded_multi) == [comma_id, bracket_id]

    # Exact-match resolution handles legacy plain-string callers for single comma-containing IDs
    known = [comma_id, bracket_id, "PG-001", "PG-002"]
    assert resolve_case_ids_filter(comma_id, known_case_ids=known) == [comma_id]
    assert resolve_case_ids_filter(bracket_id, known_case_ids=known) == [bracket_id]
    # Still falls back to CSV when string does not match an exact known ID
    assert resolve_case_ids_filter("PG-001, PG-002", known_case_ids=known) == [
        "PG-001",
        "PG-002",
    ]


def test_db_run_summary_results_and_compare_handle_comma_case_ids(tmp_path: Path) -> None:
    db = AskWorkbenchDB(tmp_path / "wb.sqlite")
    registry = ProjectRegistry(db, seed_defaults=False)
    proj = registry.add_project(
        "Proj 1",
        {"dev": str(tmp_path)},
        active_env="dev",
        project_id="proj-1",
    )
    suite = db.upsert_suite(
        project_id=proj.id,
        env="dev",
        name="Suite",
        config={"endpoint": "https://example.invalid/chat"},
    )
    comma_id = "Show storyline, when prompting with document."
    db.upsert_cases(
        suite["id"],
        [
            {"id": comma_id, "turns": [{"question": "Q1", "expected": "A1"}]},
            {"id": "PG-001", "turns": [{"question": "Q2", "expected": "A2"}]},
        ],
    )

    db.create_run(
        job_id="job_1",
        project_id=proj.id,
        env="dev",
        suite_id=suite["id"],
        case_ids_filter=[comma_id],
    )
    run_meta = db.get_run("job_1")
    assert run_meta["case_ids_filter"] == json.dumps([comma_id])

    db.record_case_result(
        suite_id=suite["id"],
        case_id=comma_id,
        job_id="job_1",
        run_index=1,
        record={
            "id": comma_id,
            "eval_review": {"status": "PASS", "score": 1.0, "notes": ""},
            "turns": [],
        },
    )
    summary = db.compute_run_summary("job_1", suite["id"])
    assert summary["total_cases"] == 1
    assert summary["evaluated_cases"] == 1
    assert summary["pass_count"] == 1

    rows = db.query_cases(suite["id"], job_id="job_1")
    assert [c["id"] for c in rows["cases"]] == [comma_id]

    db.create_run(
        job_id="job_2",
        project_id=proj.id,
        env="dev",
        suite_id=suite["id"],
        case_ids_filter=json.dumps([comma_id]),
    )
    db.record_case_result(
        suite_id=suite["id"],
        case_id=comma_id,
        job_id="job_2",
        run_index=1,
        record={
            "id": comma_id,
            "eval_review": {"status": "PASS", "score": 1.0, "notes": ""},
            "turns": [],
        },
    )
    cmp_res = db.compare_runs(suite["id"], "job_1", "job_2")
    assert cmp_res["scope_mismatch"] is False


def test_eval_run_api_and_cli_execute_cases_with_commas_and_spaces(tmp_path: Path) -> None:
    seen_questions: list[str] = []

    class _MockAgentHandler(BaseHTTPRequestHandler):
        def do_POST(self) -> None:
            length = int(self.headers.get("Content-Length") or "0")
            body = json.loads(self.rfile.read(length).decode("utf-8"))
            seen_questions.append(str(body.get("question") or ""))
            payload = json.dumps({"answer": "ok"}).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def log_message(self, format: str, *args: object) -> None:
            return

    server = ThreadingHTTPServer(("127.0.0.1", 0), _MockAgentHandler)
    port = server.server_address[1]
    t = threading.Thread(target=server.serve_forever, daemon=True)
    t.start()

    try:
        dev_repo = tmp_path / "dev-repo"
        dev_repo.mkdir()
        (dev_repo / ".git").mkdir()

        data_dir = tmp_path / "data"
        settings = Settings(data_dir=data_dir)
        app = create_app(settings)
        with TestClient(app) as client:
            add_resp = client.post(
                "/projects",
                json={
                    "name": "PPT PoC",
                    "environments": {"dev": str(dev_repo)},
                    "env_endpoints": {
                        "dev": {
                            "endpoint": f"http://127.0.0.1:{port}/chat",
                            "request": {"format": "simple-chat"},
                            "response": {"mode": "json", "text_field": "answer"},
                            "auth": {"mode": "none"},
                        }
                    },
                },
            )
            assert add_resp.status_code == 200, add_resp.text
            project_id = add_resp.json()["project"]["id"]

            suite_resp = client.post(
                f"/projects/{project_id}/eval/suites",
                json={"env": "dev", "name": "Andrew test", "is_default": True},
            )
            assert suite_resp.status_code == 200, suite_resp.text
            suite_id = suite_resp.json()["suite"]["id"]

            comma_id = "Show storyline, when prompting with document."
            other_comma_id = "Second case, with comma and spaces."
            upsert_resp = client.post(
                f"/projects/{project_id}/eval/suites/{suite_id}/cases",
                json={
                    "cases": [
                        {
                            "id": comma_id,
                            "turns": [{"question": "Prompt one", "expected": "Expected one"}],
                        },
                        {
                            "id": other_comma_id,
                            "turns": [{"question": "Prompt two", "expected": "Expected two"}],
                        },
                        {
                            "id": "PG-001",
                            "turns": [{"question": "Prompt three", "expected": "Expected three"}],
                        },
                    ]
                },
            )
            assert upsert_resp.status_code == 200, upsert_resp.text

            def _wait_job(job_id: str) -> dict:
                for _ in range(80):
                    st = client.get(f"/eval/jobs/{job_id}")
                    assert st.status_code == 200
                    data = st.json()
                    if data["status"] in ("completed", "failed", "cancelled"):
                        return data
                    time.sleep(0.05)
                raise AssertionError(f"Job {job_id} did not finish in time")

            # 1. Single-case rerun via list[str] (UI Rerun button path)
            seen_questions.clear()
            run1 = client.post(
                f"/projects/{project_id}/eval/run",
                json={
                    "env": "dev",
                    "suite_id": suite_id,
                    "case_ids": [comma_id],
                    "no_eval": True,
                },
            )
            assert run1.status_code == 200, run1.text
            job1_id = run1.json()["job_id"]
            job1 = _wait_job(job1_id)
            assert job1["status"] == "completed", job1
            ov1 = client.get(
                f"/projects/{project_id}/eval/overview",
                params={"env": "dev", "suite_id": suite_id, "job_id": job1_id},
            ).json()
            assert ov1["summary"]["total_cases"] == 1
            assert seen_questions == ["Prompt one"]

            # 2. Multi-case run via list[str] where multiple IDs contain commas
            seen_questions.clear()
            run2 = client.post(
                f"/projects/{project_id}/eval/run",
                json={
                    "env": "dev",
                    "suite_id": suite_id,
                    "case_ids": [comma_id, other_comma_id],
                    "no_eval": True,
                },
            )
            assert run2.status_code == 200, run2.text
            job2_id = run2.json()["job_id"]
            job2 = _wait_job(job2_id)
            assert job2["status"] == "completed", job2
            ov2 = client.get(
                f"/projects/{project_id}/eval/overview",
                params={"env": "dev", "suite_id": suite_id, "job_id": job2_id},
            ).json()
            assert ov2["summary"]["total_cases"] == 2
            assert sorted(seen_questions) == ["Prompt one", "Prompt two"]

            # 3. Legacy single string with comma matching exact case ID
            seen_questions.clear()
            run3 = client.post(
                f"/projects/{project_id}/eval/run",
                json={
                    "env": "dev",
                    "suite_id": suite_id,
                    "case_ids": comma_id,
                    "no_eval": True,
                },
            )
            assert run3.status_code == 200, run3.text
            job3_id = run3.json()["job_id"]
            job3 = _wait_job(job3_id)
            assert job3["status"] == "completed", job3
            ov3 = client.get(
                f"/projects/{project_id}/eval/overview",
                params={"env": "dev", "suite_id": suite_id, "job_id": job3_id},
            ).json()
            assert ov3["summary"]["total_cases"] == 1
            assert seen_questions == ["Prompt one"]

            # 4. Repeatable --id CLI flags with comma-containing IDs
            seen_questions.clear()
            db_path = settings.workbench_db_file
            subprocess.run(
                [
                    sys.executable,
                    "-m",
                    "ask_workbench.eval_runner",
                    "--db",
                    str(db_path),
                    "--suite-id",
                    suite_id,
                    "--id",
                    comma_id,
                    "--id",
                    other_comma_id,
                    "--no-eval",
                ],
                cwd=str(dev_repo),
                check=True,
            )
            assert sorted(seen_questions) == ["Prompt one", "Prompt two"]
    finally:
        server.shutdown()
        server.server_close()
