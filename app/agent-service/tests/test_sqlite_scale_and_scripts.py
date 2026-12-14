from __future__ import annotations

import json
import os
import subprocess
import sys
import threading
import time
import zipfile
from http.server import BaseHTTPRequestHandler, HTTPServer
from io import BytesIO
from pathlib import Path

from ask_workbench.ask_workbench_db import AskWorkbenchDB
from ask_workbench.eval_service import EvalRunRequest, EvalService
from ask_workbench.workspaces import ProjectRegistry

_AGENT_SRC = Path(__file__).resolve().parents[1] / "src"
_AG_WORKBENCH_SRC = Path(__file__).resolve().parents[2] / "vendor" / "antigravity-workbench" / "backend" / "src"


def _cli_subprocess_env() -> dict[str, str]:
    env = os.environ.copy()
    py_paths = [str(_AGENT_SRC), str(_AG_WORKBENCH_SRC)]
    existing = env.get("PYTHONPATH", "")
    if existing:
        py_paths.append(existing)
    env["PYTHONPATH"] = os.pathsep.join(py_paths)
    return env


def _make_workbook(path: Path) -> None:
    buf = BytesIO()
    rows = [
        ["Case ID", "Question", "Expected Answer", "Actual Answer", "Actual Sources", "Status", "Review Comment"],
        ["E1", "What is annual leave?", "18 days", "", "", "", ""],
        ["", "Can I carry it over?", "Yes up to 5 days", "", "", "", ""],
        ["E2", "What is sick leave?", "12 days", "", "", "", ""],
    ]
    row_xml: list[str] = []
    for r_idx, row in enumerate(rows, 1):
        cells = []
        for c_idx, val in enumerate(row):
            col_l = chr(ord("A") + c_idx)
            cells.append(f'<c r="{col_l}{r_idx}" t="inlineStr"><is><t>{val}</t></is></c>')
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
            '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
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
    path.write_bytes(buf.getvalue())


def test_sqlite_pagination_for_550_eval_suites(tmp_path: Path) -> None:
    db = AskWorkbenchDB(tmp_path / "scale.db")
    repo = tmp_path / "repo"
    repo.mkdir()
    proj = db.create_project("AskHR", {"dev": str(repo)}, project_id="askhr")

    t0 = time.perf_counter()
    for idx in range(550):
        db.upsert_suite(
            proj["id"],
            "dev",
            f"Suite {idx:03d} {'Policy' if idx % 10 == 0 else 'General'}",
            slug=f"suite-{idx:03d}",
            config={"endpoint": f"https://askhr.run.app/s{idx}"},
        )
    elapsed_insert = time.perf_counter() - t0
    assert elapsed_insert < 5.0

    page1 = db.list_suites(proj["id"], "dev", limit=50, offset=0)
    assert page1["total"] == 550
    assert len(page1["suites"]) == 50
    assert page1["has_more"] is True

    filtered = db.list_suites(proj["id"], "dev", search="Policy", limit=100, offset=0)
    assert filtered["total"] == 55
    assert len(filtered["suites"]) == 55


def test_eval_cli_modules_db_mode_import_multi_run_replay_and_export(tmp_path: Path) -> None:
    repo = tmp_path / "target-svc"
    repo.mkdir()
    (repo / "marker.txt").write_text("service", encoding="utf-8")

    db_path = tmp_path / "workbench.db"
    db = AskWorkbenchDB(db_path)
    reg = ProjectRegistry(db, seed_defaults=False)
    proj = reg.add_project("MockBot", environments={"dev": str(repo)})

    xlsx_in = tmp_path / "cases.xlsx"
    _make_workbook(xlsx_in)

    cli_env = _cli_subprocess_env()

    # 1. Import .xlsx directly into SQLite DB via migrated ask_workbench.xlsx_codec
    subprocess.run(
        [
            sys.executable,
            "-m",
            "ask_workbench.xlsx_codec",
            "import",
            str(xlsx_in),
            "--db",
            str(db_path),
            "--project",
            proj.id,
            "--env",
            "dev",
            "--suite-name",
            "CLI Imported Suite",
            "--group-blank-id",
        ],
        env=cli_env,
        check=True,
    )

    suites = db.list_suites(proj.id, "dev")
    assert suites["total"] == 1
    suite_id = suites["suites"][0]["id"]
    cases_page = db.query_cases(suite_id)
    assert cases_page["total"] == 2
    assert next(c for c in cases_page["cases"] if c["id"] == "E1")["turn_count"] == 2

    # 2. Start a tiny local HTTP mock agent server and configure endpoint in SQLite
    seen_questions: list[str] = []

    class _MockHandler(BaseHTTPRequestHandler):
        def do_POST(self) -> None:
            length = int(self.headers.get("Content-Length", "0"))
            body = json.loads(self.rfile.read(length).decode("utf-8"))
            msgs = body.get("contents") or body.get("messages") or []
            last_q = str(msgs[-1]) if msgs else ""
            seen_questions.append(last_q)
            resp = json.dumps({"answer": f"Mock reply ({len(msgs)} msgs)", "sources": ["doc.pdf"]}).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(resp)))
            self.end_headers()
            self.wfile.write(resp)

        def log_message(self, format: str, *args: object) -> None:
            return None

    server = HTTPServer(("127.0.0.1", 0), _MockHandler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()

    try:
        db.upsert_suite(
            proj.id,
            "dev",
            "CLI Imported Suite",
            suite_id=suite_id,
            config={
                "agent_name": "MockBot",
                "endpoint": f"http://127.0.0.1:{port}/chat",
                "auth": {"mode": "none"},
                "request": {"format": "simple-chat"},
                "response": {"mode": "json", "text_field": "answer", "sources_field": "sources"},
                "concurrency": 2,
            },
        )

        # 3. Run batch via CLI in --db --no-eval mode with arbitrary --runs 3
        db.create_run(
            job_id="job_full",
            project_id=proj.id,
            env="dev",
            suite_id=suite_id,
            endpoint=f"http://127.0.0.1:{port}/chat",
            runs_requested=3,
        )
        subprocess.run(
            [
                sys.executable,
                "-m",
                "ask_workbench.eval_runner",
                "--db",
                str(db_path),
                "--suite-id",
                suite_id,
                "--job-id",
                "job_full",
                "--runs",
                "3",
                "--no-eval",
            ],
            cwd=str(repo),
            env=cli_env,
            check=True,
        )

        detail_e1 = db.get_case_detail(suite_id, "E1", job_id="job_full")
        assert len(detail_e1["turns"]) == 2
        assert "Mock reply" in detail_e1["turns"][0]["raw_response"]["text"]
        assert detail_e1["turns"][1]["raw_response"]["sources"] == ["doc.pdf"]
        assert detail_e1["runs_count"] == 3
        assert len(detail_e1["iterations"]) == 3
        assert [it["run_index"] for it in detail_e1["iterations"]] == [1, 2, 3]

        # 4. Turn 2 replay for --id E1 --turn 2 should replay turn 1 from DB without hitting server for Turn 1!
        seen_questions.clear()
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
                "E1",
                "--turn",
                "2",
                "--no-eval",
            ],
            cwd=str(repo),
            env=cli_env,
            check=True,
        )
        assert len(seen_questions) == 1  # Only Turn 2 hit the HTTP server; Turn 1 replayed from DB

        # 5. Export back to .xlsx and .csv from DB (including multi-iteration CSV with Run column)
        out_xlsx = tmp_path / "updated.xlsx"
        out_csv = tmp_path / "exported.csv"
        subprocess.run(
            [
                sys.executable,
                "-m",
                "ask_workbench.xlsx_codec",
                "update-xlsx",
                str(xlsx_in),
                "--db",
                str(db_path),
                "--suite-id",
                suite_id,
                "--job-id",
                "job_full",
                "--run-index",
                "2",
                "--group-blank-id",
                "-o",
                str(out_xlsx),
            ],
            env=cli_env,
            check=True,
        )
        subprocess.run(
            [
                sys.executable,
                "-m",
                "ask_workbench.xlsx_codec",
                "export",
                "--db",
                str(db_path),
                "--suite-id",
                suite_id,
                "--job-id",
                "job_full",
                "-o",
                str(out_csv),
            ],
            env=cli_env,
            check=True,
        )
        assert out_xlsx.is_file()
        csv_text = out_csv.read_text(encoding="utf-8")
        assert "Mock reply" in csv_text
        assert "Run" in csv_text.splitlines()[0]

        # Verify EvalService.build_run_command encodes N runs & DB flags cleanly
        svc = EvalService(db, templates_dir=tmp_path / "tmpl", exports_dir=tmp_path / "exp")
        cmd, resolved_env, _ = svc.build_run_command(
            proj, EvalRunRequest(suite_id=suite_id, case_ids="E1", runs=5, no_eval=True), job_id="job_svc"
        )
        assert "--db" in cmd and "--suite-id" in cmd and "--runs" in cmd and "5" in cmd and resolved_env == "dev"

        # Zero files written inside target repo!
        repo_files = sorted(p.relative_to(repo).as_posix() for p in repo.rglob("*") if p.is_file())
        assert repo_files == ["marker.txt"]
    finally:
        server.shutdown()
        server.server_close()


def test_query_cases_multi_status_filter(tmp_path: Path) -> None:
    db = AskWorkbenchDB(tmp_path / "filter.db")
    repo = tmp_path / "repo"
    repo.mkdir()
    proj = db.create_project("AskFilter", {"dev": str(repo)}, project_id="askfilter")
    suite = db.upsert_suite(proj["id"], "dev", "Filter Suite")
    suite_id = suite["id"]

    db.upsert_cases(
        suite_id,
        [
            {"id": "C_PASS", "turns": [{"turn": 1, "question": "Q pass"}]},
            {"id": "C_FAIL", "turns": [{"turn": 1, "question": "Q fail"}]},
            {"id": "C_PARTIAL", "turns": [{"turn": 1, "question": "Q partial"}]},
            {"id": "C_PENDING", "turns": [{"turn": 1, "question": "Q pending"}]},
            {"id": "C_PENDING_REV", "turns": [{"turn": 1, "question": "Q pending review"}]},
        ],
    )
    db.record_case_result(
        suite_id=suite_id,
        case_id="C_PASS",
        record={"eval_review": {"status": "PASS", "score": 1.0, "notes": "ok"}},
    )
    db.record_case_result(
        suite_id=suite_id,
        case_id="C_FAIL",
        record={"eval_review": {"status": "FAIL", "score": 0.0, "notes": "bad"}},
    )
    db.record_case_result(
        suite_id=suite_id,
        case_id="C_PARTIAL",
        record={"eval_review": {"status": "PARTIAL", "score": 0.5, "notes": "meh"}},
    )
    db.record_case_result(
        suite_id=suite_id,
        case_id="C_PENDING_REV",
        record={"eval_review": {"status": "PENDING_REVIEW", "score": 0.0, "notes": ""}},
    )

    assert [c["id"] for c in db.query_cases(suite_id, status="ALL")["cases"]] == [
        "C_PASS",
        "C_FAIL",
        "C_PARTIAL",
        "C_PENDING",
        "C_PENDING_REV",
    ]
    assert [c["id"] for c in db.query_cases(suite_id, status="FAIL")["cases"]] == ["C_FAIL"]
    assert [c["id"] for c in db.query_cases(suite_id, status="PENDING")["cases"]] == [
        "C_PENDING",
        "C_PENDING_REV",
    ]
    assert [c["id"] for c in db.query_cases(suite_id, status="FAIL,PARTIAL")["cases"]] == [
        "C_FAIL",
        "C_PARTIAL",
    ]
    assert [c["id"] for c in db.query_cases(suite_id, status="PASS, PENDING")["cases"]] == [
        "C_PASS",
        "C_PENDING",
        "C_PENDING_REV",
    ]
    assert [c["id"] for c in db.query_cases(suite_id, status="PASS,PARTIAL,FAIL,PENDING")["cases"]] == [
        "C_PASS",
        "C_FAIL",
        "C_PARTIAL",
        "C_PENDING",
        "C_PENDING_REV",
    ]


def test_upsert_suite_rejects_cross_project_allows_cross_env(tmp_path: Path) -> None:
    import pytest

    db = AskWorkbenchDB(tmp_path / "isolation.db")
    repo_a_dev = tmp_path / "a-dev"
    repo_a_uat = tmp_path / "a-uat"
    repo_b_dev = tmp_path / "b-dev"
    for d in (repo_a_dev, repo_a_uat, repo_b_dev):
        d.mkdir()

    proj_a = db.create_project("ProjectA", {"dev": str(repo_a_dev), "uat": str(repo_a_uat)}, project_id="proj-a")
    proj_b = db.create_project("ProjectB", {"dev": str(repo_b_dev)}, project_id="proj-b")

    suite_a = db.upsert_suite(proj_a["id"], "dev", "Alpha Suite", description="orig")

    with pytest.raises(ValueError, match="belongs to project"):
        db.upsert_suite(proj_b["id"], "dev", "Hijacked", suite_id=suite_a["id"], description="pwned")

    # Shared test sets can be updated seamlessly from another env in the same project
    updated_from_uat = db.upsert_suite(proj_a["id"], "uat", "Alpha Shared", suite_id=suite_a["id"], description="shared")
    assert updated_from_uat["id"] == suite_a["id"]
    assert updated_from_uat["project_id"] == proj_a["id"]
    assert updated_from_uat["name"] == "Alpha Shared"
    assert updated_from_uat["description"] == "shared"

    preserved = db.get_suite(suite_a["id"])
    assert preserved["project_id"] == proj_a["id"]
    assert preserved["name"] == "Alpha Shared"
    assert preserved["description"] == "shared"

    updated = db.upsert_suite(proj_a["id"], "dev", "Alpha Updated", suite_id=suite_a["id"])
    assert updated["name"] == "Alpha Updated"


def test_export_records_to_csv_neutralizes_formula_injection(tmp_path: Path) -> None:
    import csv
    from ask_workbench.xlsx_codec import export_records_to_csv

    out_csv = tmp_path / "safe.csv"
    records = [
        {
            "id": "=ID_INJECT",
            "run_index": 2,
            "turns": [
                {
                    "turn": 1,
                    "question": "+1+1",
                    "raw_response": {
                        "text": "-2+3",
                        "sources": ["@SUM(A1:A2)"],
                    },
                    "eval_review": {
                        "status": "PASS",
                        "score": 0.75,
                        "notes": '  =HYPERLINK("http://evil.example","click")',
                    },
                },
                {
                    "turn": 2,
                    "question": "Normal question?",
                    "raw_response": {"text": "Normal answer", "sources": ["doc.pdf"]},
                    "eval_review": {
                        "status": "PASS",
                        "score": 1.0,
                        "notes": "Looks good",
                    },
                },
            ],
        }
    ]

    count = export_records_to_csv(records, out_csv)
    assert count == 2

    with open(out_csv, "r", encoding="utf-8-sig", newline="") as f:
        rows = list(csv.reader(f))

    assert len(rows) == 3
    assert rows[0] == [
        "ID",
        "Run",
        "Turn",
        "Question",
        "Actual Answer",
        "Retrieved Sources",
        "Status",
        "Score",
        "Notes",
    ]
    r1 = rows[1]
    assert r1[0] == "'=ID_INJECT"
    assert r1[1] == "2"
    assert r1[2] == "1"
    assert r1[3] == "'+1+1"
    assert r1[4] == "'-2+3"
    assert r1[5] == "'@SUM(A1:A2)"
    assert r1[6] == "PASS"
    assert r1[7] == "0.75"
    assert r1[8] == '\'  =HYPERLINK("http://evil.example","click")'

    r2 = rows[2]
    assert r2[3] == "Normal question?"
    assert r2[4] == "Normal answer"
    assert r2[5] == "doc.pdf"
    assert r2[7] == "1.0"
    assert r2[8] == "Looks good"


def test_deterministic_judge_score_inference(monkeypatch: Any) -> None:
    import asyncio
    from ask_workbench import eval_runner
    from ask_workbench.ask_workbench_db import score_from_status

    assert score_from_status("PASS") == 1.0
    assert score_from_status("partial") == 0.5
    assert score_from_status("FAIL") == 0.0
    assert score_from_status("PENDING_REVIEW") == 0.0

    responses = iter(
        [
            '{"status": "PASS", "notes": "Complete and compliant."}',
            '{"status": "PARTIAL", "notes": "Missing secondary detail."}',
            '{"status": "FAIL", "notes": "Factually incorrect."}',
            '{"status": "UNKNOWN_BAD", "notes": "Invalid enum fallback."}',
        ]
    )

    class FakeModels:
        async def generate_content(self, *, model: str, contents: Any, config: Any) -> Any:
            payload = next(responses)

            class Resp:
                text = payload

            return Resp()

    class FakeClient:
        class aio:
            models = FakeModels()

    async def fake_client(_cfg: Any) -> Any:
        return FakeClient()

    monkeypatch.setattr(eval_runner, "_get_judge_client_async", fake_client)

    async def _run() -> list[dict[str, Any]]:
        out = []
        for _ in range(4):
            out.append(
                await eval_runner.evaluate_turn_result(
                    record={
                        "id": "T1",
                        "turn": 1,
                        "question": "Q?",
                        "expected": "Expected",
                        "raw_response": {"text": "Answer"},
                    },
                    history=None,
                    agent_name="Bot",
                    judge_cfg={"backend": "api-key", "model": "gemini-2.5-flash"},
                )
            )
        return out

    results = asyncio.run(_run())
    assert results[0] == {"status": "PASS", "score": 1.0, "notes": ""}
    assert results[1] == {"status": "PARTIAL", "score": 0.5, "notes": "Missing secondary detail."}
    assert results[2] == {"status": "FAIL", "score": 0.0, "notes": "Factually incorrect."}
    assert results[3] == {"status": "FAIL", "score": 0.0, "notes": "Invalid enum fallback."}


def test_sqlite_v2_migration_strips_assertions_and_normalizes_reviews(tmp_path: Path) -> None:
    import sqlite3

    db_path = tmp_path / "legacy_v1.db"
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
            endpoint TEXT NOT NULL DEFAULT '',
            config_json TEXT NOT NULL DEFAULT '{}',
            rubric_md TEXT NOT NULL DEFAULT '',
            source_xlsx_path TEXT NOT NULL DEFAULT '',
            is_default INTEGER NOT NULL DEFAULT 0,
            created_at REAL NOT NULL,
            updated_at REAL NOT NULL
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
            pinned INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE eval_run_results (
            job_id TEXT NOT NULL,
            suite_id TEXT NOT NULL,
            case_id TEXT NOT NULL,
            run_index INTEGER NOT NULL DEFAULT 1,
            status TEXT NOT NULL DEFAULT 'PENDING_REVIEW',
            score REAL NOT NULL DEFAULT 0.0,
            comment TEXT NOT NULL DEFAULT '',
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
            comment TEXT NOT NULL DEFAULT '',
            result_json TEXT NOT NULL DEFAULT '{}',
            updated_at REAL NOT NULL,
            PRIMARY KEY (suite_id, case_id)
        );
        """
    )
    now = time.time()
    repo = tmp_path / "repo"
    repo.mkdir()
    conn.execute("INSERT INTO projects VALUES ('p1', 'Proj', 'dev', ?, ?)", (now, now))
    conn.execute("INSERT INTO project_environments VALUES ('p1', 'dev', ?)", (str(repo),))
    conn.execute(
        "INSERT INTO eval_suites(id, project_id, env, slug, name, is_default, created_at, updated_at) VALUES ('s1', 'p1', 'dev', 'default', 'Default', 1, ?, ?)",
        (now, now),
    )
    conn.execute(
        "INSERT INTO eval_cases VALUES ('s1', 'C1', 0, 'Q1', 1, ?, '[]', ?)",
        (
            json.dumps(
                [
                    {
                        "turn": 1,
                        "question": "Q1",
                        "expected": "Exp1",
                        "assertions": {"require_pptx": True, "min_slides": 3},
                    }
                ]
            ),
            now,
        ),
    )
    conn.execute(
        "INSERT INTO eval_runs(job_id, project_id, env, suite_id, status, exit_code, endpoint, command_json, summary_json, started_at, finished_at) VALUES ('j1', 'p1', 'dev', 's1', 'completed', 0, '', '[]', '{}', ?, ?)",
        (now - 2, now),
    )
    legacy_result = {
        "id": "C1",
        "uat_review": {
            "status": "PARTIAL",
            "score": 0.5,
            "behavior_check": "PASS - Called tool.",
            "answer_check": "PARTIAL - Missing caveat.",
            "comment": "Legacy comment",
        },
        "turns": [
            {
                "turn": 1,
                "question": "Q1",
                "expected": "Exp1",
                "assertions": {"require_pptx": True},
                "raw_response": {
                    "text": "Ans",
                    "assertion_results": {"passed": True, "checks": [{"name": "require_pptx", "passed": True}]},
                },
                "eval_review": {
                    "status": "PARTIAL",
                    "score": 0.5,
                    "behavior_check": "PASS",
                    "answer_check": "Missing detail",
                    "comment": "",
                },
            }
        ],
    }
    conn.execute(
        "INSERT INTO eval_run_results VALUES ('j1', 's1', 'C1', 1, 'PARTIAL', 0.5, 'Legacy comment', ?, ?)",
        (json.dumps(legacy_result), now),
    )
    conn.execute(
        "INSERT INTO eval_latest_results VALUES ('s1', 'C1', 'j1', 'PARTIAL', 0.5, 'Legacy comment', ?, ?)",
        (json.dumps(legacy_result), now),
    )
    conn.commit()
    conn.close()

    # Open DB -> runs automatic schema & v2 data migration
    db = AskWorkbenchDB(db_path)

    with sqlite3.connect(str(db_path)) as check_conn:
        version = check_conn.execute("PRAGMA user_version").fetchone()[0]
        assert version == 3
        run_cols = {r[1] for r in check_conn.execute("PRAGMA table_info(eval_run_results)").fetchall()}
        latest_cols = {r[1] for r in check_conn.execute("PRAGMA table_info(eval_latest_results)").fetchall()}
        assert "notes" in run_cols and "comment" not in run_cols
        assert "notes" in latest_cols and "comment" not in latest_cols
        assert "env" in latest_cols

        raw_case = json.loads(
            check_conn.execute("SELECT turns_json FROM eval_cases WHERE case_id='C1'").fetchone()[0]
        )
        assert "assertions" not in raw_case[0]

        raw_res = json.loads(
            check_conn.execute("SELECT result_json FROM eval_run_results WHERE case_id='C1'").fetchone()[0]
        )
        assert "uat_review" not in raw_res
        assert set(raw_res["eval_review"].keys()) == {"status", "score", "notes"}
        assert "Legacy comment" in raw_res["eval_review"]["notes"]
        assert "assertions" not in raw_res["turns"][0]
        assert "assertion_results" not in raw_res["turns"][0]["raw_response"]
        assert set(raw_res["turns"][0]["eval_review"].keys()) == {"status", "score", "notes"}
        assert "Missing detail" in raw_res["turns"][0]["eval_review"]["notes"]

    detail = db.get_case_detail("s1", "C1")
    assert detail["eval_review"]["status"] == "PARTIAL"
    assert detail["eval_review"]["score"] == 0.5
    assert "Legacy comment" in detail["eval_review"]["notes"]



