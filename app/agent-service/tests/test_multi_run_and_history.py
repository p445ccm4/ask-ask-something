from __future__ import annotations

import json
import sqlite3
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from io import BytesIO
from pathlib import Path
from typing import Any
import zipfile

from fastapi.testclient import TestClient
import pytest

from ask_workbench import eval_runner
from ask_workbench.ask_workbench_db import AskWorkbenchDB
from ask_workbench.config import Settings
from ask_workbench.eval_service import EvalRunRequest, EvalService
from ask_workbench.main import create_app
from ask_workbench.workspaces import ProjectRegistry


def _make_xlsx_bytes(rows: list[list[str]]) -> bytes:
    buf = BytesIO()
    row_xml: list[str] = []
    for r_idx, row in enumerate(rows, 1):
        cells = []
        for c_idx, val in enumerate(row):
            col_l = chr(ord("A") + c_idx)
            esc = val.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
            cells.append(f'<c r="{col_l}{r_idx}" t="inlineStr"><is><t>{esc}</t></is></c>')
        row_xml.append(f'<row r="{r_idx}">{"".join(cells)}</row>')
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr(
            "[Content_Types].xml",
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
            '<Default Extension="xml" ContentType="application/xml"/>'
            '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
            '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
            "</Types>",
        )
        zf.writestr(
            "_rels/.rels",
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
            "</Relationships>",
        )
        zf.writestr(
            "xl/workbook.xml",
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
            'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
            '<sheets><sheet name="QA" sheetId="1" r:id="rId1"/></sheets></workbook>',
        )
        zf.writestr(
            "xl/_rels/workbook.xml.rels",
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>'
            "</Relationships>",
        )
        zf.writestr(
            "xl/worksheets/sheet1.xml",
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
            f'<sheetData>{"".join(row_xml)}</sheetData></worksheet>',
        )
    return buf.getvalue()


def test_legacy_sqlite_schema_migration_preserves_data_and_upgrades_composite_pk(
    tmp_path: Path,
) -> None:
    db_path = tmp_path / "legacy.db"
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
            comment TEXT NOT NULL DEFAULT '',
            result_json TEXT NOT NULL DEFAULT '{}',
            updated_at REAL NOT NULL,
            PRIMARY KEY (job_id, case_id)
        );
        """
    )
    now = time.time()
    repo = tmp_path / "repo"
    repo.mkdir()
    conn.execute("INSERT INTO projects VALUES ('p1', 'Legacy', 'dev', ?, ?)", (now, now))
    conn.execute("INSERT INTO project_environments VALUES ('p1', 'dev', ?)", (str(repo),))
    conn.execute(
        "INSERT INTO eval_suites(id, project_id, env, slug, name, is_default, created_at, updated_at) VALUES ('s1', 'p1', 'dev', 'default', 'Default', 1, ?, ?)",
        (now, now),
    )
    conn.execute(
        "INSERT INTO eval_cases(suite_id, case_id, sort_order, first_question, turn_count, turns_json, tags_json, updated_at) VALUES ('s1', 'C1', 0, 'Hi', 1, ?, '[]', ?)",
        (json.dumps([{"turn": 1, "question": "Hi", "expected_answer": "Hello"}]), now),
    )
    conn.execute(
        "INSERT INTO eval_runs VALUES ('job_old', 'p1', 'dev', 's1', 'completed', 0, 'https://a.invalid', '[]', '{}', ?, ?)",
        (now - 5, now),
    )
    conn.execute(
        "INSERT INTO eval_run_results VALUES ('job_old', 's1', 'C1', 'PASS', 1.0, 'All good', ?, ?)",
        (
            json.dumps(
                {
                    "id": "C1",
                    "eval_review": {"status": "PASS", "score": 1.0, "comment": "All good"},
                    "turns": [{"turn": 1, "question": "Hi", "eval_review": {"status": "PASS", "score": 1.0}}],
                }
            ),
            now,
        ),
    )
    conn.commit()
    conn.close()

    # Initializing AskWorkbenchDB must migrate cleanly without errors or data loss
    db = AskWorkbenchDB(db_path)
    run_rec = db.get_run("job_old")
    assert run_rec["runs_requested"] == 1
    assert run_rec["pinned"] is False

    # Legacy row must have run_index = 1 and still accept additional iterations for the same job_id
    detail = db.get_case_detail("s1", "C1", job_id="job_old")
    assert detail["runs_count"] == 1
    assert detail["eval_review"]["comment"] == "All good"

    db.record_case_result(
        suite_id="s1",
        case_id="C1",
        record={"id": "C1", "eval_review": {"status": "FAIL", "score": 0.0, "comment": "Flaked"}, "turns": []},
        job_id="job_old",
        run_index=2,
    )
    detail_after = db.get_case_detail("s1", "C1", job_id="job_old")
    assert detail_after["runs_count"] == 2
    assert [it["run_index"] for it in detail_after["iterations"]] == [1, 2]


def test_arbitrary_n_runs_statistics_pinning_pruning_compare_and_history_api(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    repo = tmp_path / "agent-dev"
    repo.mkdir()
    settings = Settings(data_dir=tmp_path / "data")
    app = create_app(settings)

    # Local mock HTTP agent returning incrementing counter replies
    req_counter = 0
    counter_lock = threading.Lock()

    class _Handler(BaseHTTPRequestHandler):
        def do_POST(self) -> None:
            length = int(self.headers.get("Content-Length", "0"))
            body = json.loads(self.rfile.read(length).decode("utf-8"))
            msgs = body.get("contents") or body.get("messages") or []
            q_text = str(msgs[-1]) if msgs else ""
            with counter_lock:
                nonlocal req_counter
                req_counter += 1
                num = req_counter
            payload = json.dumps({"answer": f"Reply #{num} for {q_text}", "sources": ["policy.pdf"]}).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def log_message(self, format: str, *args: object) -> None:
            return None

    server = HTTPServer(("127.0.0.1", 0), _Handler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()

    try:
        with TestClient(app) as client:
            proj = client.post("/projects", json={"name": "ScaleBot", "environments": {"dev": str(repo)}}).json()["project"]
            pid = proj["id"]

            # Import minimal 3-case workbook so we have template.xlsx too
            xlsx_bytes = _make_xlsx_bytes(
                [
                    ["Case ID", "Question", "Expected Answer", "Actual Answer", "Status", "Review Comment"],
                    ["C_STABLE_PASS", "Leave policy?", "18 days", "", "", ""],
                    ["C_FLAKY", "Probation?", "3 months", "", "", ""],
                    ["C_ALWAYS_FAIL", "Bonus?", "Yes", "", "", ""],
                ]
            )
            imp = client.post(
                f"/projects/{pid}/eval/import-xlsx",
                data={
                    "env": "dev",
                    "suite_name": "N-Run Suite",
                    "config_json": json.dumps(
                        {
                            "agent_name": "ScaleBot",
                            "endpoint": f"http://127.0.0.1:{port}/chat",
                            "auth": {"mode": "none"},
                            "request": {"format": "simple-chat"},
                            "response": {"mode": "json", "text_field": "answer", "sources_field": "sources"},
                            "concurrency": 4,
                        }
                    ),
                },
                files={"file": ("n_run.xlsx", xlsx_bytes, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")},
            )
            assert imp.status_code == 200
            sid = imp.json()["suite"]["id"]

            # Deterministic flaky judge pattern per case across calls
            eval_calls: dict[str, int] = {}
            eval_lock = threading.Lock()

            async def _fake_judge(**kwargs: Any) -> dict[str, Any]:
                rec = kwargs["record"]
                cid_label = str(rec.get("id", ""))
                with eval_lock:
                    n = eval_calls.get(cid_label, 0) + 1
                    eval_calls[cid_label] = n
                if cid_label.startswith("C_STABLE_PASS"):
                    return {"status": "PASS", "score": 1.0, "behavior_check": "PASS", "answer_check": "PASS", "comment": "Exact"}
                if cid_label.startswith("C_FLAKY"):
                    # Alternates PASS on odd calls, FAIL on even calls
                    if n % 2 == 1:
                        return {"status": "PASS", "score": 1.0, "behavior_check": "PASS", "answer_check": "PASS", "comment": f"Attempt {n} ok"}
                    return {"status": "FAIL", "score": 0.0, "behavior_check": "PASS", "answer_check": "FAIL - Missed", "comment": f"Attempt {n} failed"}
                return {"status": "FAIL", "score": 0.0, "behavior_check": "PASS", "answer_check": "FAIL", "comment": "Always wrong"}

            monkeypatch.setattr(eval_runner, "_get_judge_client_async", lambda cfg: __import__("asyncio").sleep(0, result=object()))
            monkeypatch.setattr(eval_runner, "evaluate_turn_result", _fake_judge)

            # Run arbitrary 7x suite (explicitly != 5 to confirm no hardcoded 5x!)
            run1 = client.post(
                f"/projects/{pid}/eval/run",
                json={"suite_id": sid, "env": "dev", "runs": 7},
            )
            assert run1.status_code == 200
            job_7x = run1.json()["job_id"]
            assert run1.json()["runs_requested"] == 7

            # Wait for stream completion via SSE endpoint
            stream1 = client.get(f"/eval/jobs/{job_7x}/stream")
            assert stream1.status_code == 200
            assert '"status": "completed"' in stream1.text

            # Overview for job_7x must reflect 7x statistics
            ov_7x = client.get(f"/projects/{pid}/eval/overview", params={"env": "dev", "suite_id": sid, "job_id": job_7x})
            assert ov_7x.status_code == 200
            ov_data = ov_7x.json()
            assert ov_data["selected_job_id"] == job_7x
            s7 = ov_data["summary"]
            assert s7["runs_requested"] == 7
            assert s7["total_cases"] == 3
            assert s7["flaky_count"] == 1
            assert s7["pass_at_k_count"] == 2  # C_STABLE_PASS + C_FLAKY passed at least once
            assert s7["pass_all_k_count"] == 1  # only C_STABLE_PASS passed all 7 runs
            assert len(s7["per_run"]) == 7
            assert s7["stddev_score_pct"] > 0.0

            # Query cases & case detail scoped to job_7x
            cases_7x = client.get(f"/projects/{pid}/eval/suites/{sid}/cases", params={"job_id": job_7x}).json()["cases"]
            flaky_summary = next(c for c in cases_7x if c["id"] == "C_FLAKY")
            assert flaky_summary["runs_count"] == 7
            assert flaky_summary["is_flaky"] is True
            assert flaky_summary["run_pass_count"] + flaky_summary["run_fail_count"] == 7

            det_flaky = client.get(f"/projects/{pid}/eval/suites/{sid}/cases/C_FLAKY", params={"job_id": job_7x}).json()["case"]
            assert len(det_flaky["iterations"]) == 7
            assert [it["run_index"] for it in det_flaky["iterations"]] == list(range(1, 8))

            # Multi-run CSV export includes Run column and 3*7=21 data rows
            csv_all = client.get(f"/projects/{pid}/eval/suites/{sid}/export-csv", params={"job_id": job_7x})
            assert csv_all.status_code == 200
            csv_lines = [ln for ln in csv_all.text.strip().splitlines() if ln]
            assert len(csv_lines) == 1 + 21
            assert ",Run," in csv_lines[0]

            # Single iteration XLSX export works for any run_index
            xlsx_r3 = client.get(
                f"/projects/{pid}/eval/suites/{sid}/export-xlsx",
                params={"job_id": job_7x, "run_index": 3},
            )
            assert xlsx_r3.status_code == 200 and len(xlsx_r3.content) > 100

            # Run a second job (2x, fixed PASS judge) without overwriting job_7x!
            async def _all_pass_judge(**kwargs: Any) -> dict[str, Any]:
                return {"status": "PASS", "score": 1.0, "behavior_check": "PASS", "answer_check": "PASS", "comment": "Fixed!"}

            monkeypatch.setattr(eval_runner, "evaluate_turn_result", _all_pass_judge)
            run2 = client.post(
                f"/projects/{pid}/eval/run",
                json={"suite_id": sid, "env": "dev", "runs": 2},
            )
            assert run2.status_code == 200
            job_2x = run2.json()["job_id"]
            assert '"status": "completed"' in client.get(f"/eval/jobs/{job_2x}/stream").text

            # Historical job_7x overview must STILL be intact & unchanged!
            ov_7x_after = client.get(f"/projects/{pid}/eval/overview", params={"env": "dev", "suite_id": sid, "job_id": job_7x}).json()
            assert ov_7x_after["summary"]["pass_all_k_count"] == 1
            assert ov_7x_after["summary"]["flaky_count"] == 1

            # Latest overview reflects job_2x (100% PASS)
            ov_latest = client.get(f"/projects/{pid}/eval/overview", params={"env": "dev", "suite_id": sid}).json()
            assert ov_latest["summary"]["score_pct"] == 100.0

            # Compare job_7x (base) vs job_2x (target)
            cmp_res = client.get(
                f"/projects/{pid}/eval/suites/{sid}/runs/compare",
                params={"base_job_id": job_7x, "target_job_id": job_2x},
            )
            assert cmp_res.status_code == 200
            cmp_data = cmp_res.json()
            assert cmp_data["score_delta_pct"] > 0
            improved_ids = {item["case_id"] for item in cmp_data["improvements"]}
            assert {"C_FLAKY", "C_ALWAYS_FAIL"}.issubset(improved_ids)
            assert cmp_data["regressions"] == []

            # Case-scoped CSV export (job_7x + C_FLAKY -> 1 header + 7 iterations)
            csv_case = client.get(
                f"/projects/{pid}/eval/suites/{sid}/export-csv",
                params={"job_id": job_7x, "case_id": "C_FLAKY"},
            )
            assert csv_case.status_code == 200
            csv_case_lines = [ln for ln in csv_case.text.strip().splitlines() if ln]
            assert len(csv_case_lines) == 1 + 7
            assert all("C_FLAKY" in ln for ln in csv_case_lines[1:])

            # Per-case history endpoint lists both job_2x and job_7x chronologically
            hist_res = client.get(
                f"/projects/{pid}/eval/suites/{sid}/cases/C_FLAKY/history",
                params={"env": "dev"},
            )
            assert hist_res.status_code == 200
            hist_data = hist_res.json()
            assert hist_data["case_id"] == "C_FLAKY"
            hist_items = hist_data["history"]
            assert [h["job_id"] for h in hist_items[:2]] == [job_2x, job_7x]
            assert hist_items[0]["status"] == "PASS"
            assert hist_items[0]["runs_count"] == 2
            assert hist_items[1]["runs_count"] == 7

            # Unknown case history returns 404
            hist_404 = client.get(
                f"/projects/{pid}/eval/suites/{sid}/cases/UNKNOWN_CASE/history",
                params={"env": "dev"},
            )
            assert hist_404.status_code == 404

            # Pin job_7x, create 35 more runs, verify job_7x survives pruning (keep=30)
            pin_res = client.patch(
                f"/projects/{pid}/eval/suites/{sid}/runs/{job_7x}",
                json={"pinned": True},
            )
            assert pin_res.status_code == 200 and pin_res.json()["run"]["pinned"] is True

            db = app.state.db
            for idx in range(35):
                extra_id = f"job_extra_{idx:02d}"
                db.create_run(
                    job_id=extra_id,
                    project_id=pid,
                    env="dev",
                    suite_id=sid,
                    endpoint="https://example.invalid",
                )
                db.finish_run(extra_id, status="completed", exit_code=0)

            # Pinned job_7x must still exist while oldest unpinned runs were pruned
            assert db.get_run(job_7x)["pinned"] is True
            runs_list = client.get(f"/projects/{pid}/eval/suites/{sid}/runs", params={"limit": 50}).json()["runs"]
            assert any(r["job_id"] == job_7x for r in runs_list)

            hist_after_prune = client.get(
                f"/projects/{pid}/eval/suites/{sid}/cases/C_FLAKY/history",
                params={"env": "dev"},
            ).json()["history"]
            assert any(h["job_id"] == job_7x and h["pinned"] is True for h in hist_after_prune)

            # Unpin & delete an extra run
            del_res = client.delete(f"/projects/{pid}/eval/suites/{sid}/runs/job_extra_34")
            assert del_res.status_code == 200 and del_res.json()["deleted"] is True

            # Stale running job gets marked interrupted on startup recovery
            db.create_run(
                job_id="job_crashed",
                project_id=pid,
                env="dev",
                suite_id=sid,
                endpoint="https://example.invalid",
            )
            assert db.mark_interrupted_runs() >= 1
            assert db.get_run("job_crashed")["status"] == "interrupted"
    finally:
        server.shutdown()
        server.server_close()
