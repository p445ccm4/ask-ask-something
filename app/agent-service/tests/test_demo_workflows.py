"""End-to-end unit & integration tests for the 4 AskAsk* demo workflows:
1. Tester flow (Playground -> Judge -> Promote -> Explain via get_eval_case_detail)
2. Import/Export Excel flow (Multi-sheet & random Excels -> AI Assistant inspect/import -> Run -> Format-preserving Export with appended LLM-as-a-Judge columns)
3. Agent behavior probability analysis (100 concurrent runs via AI Assistant -> live job registration + exact behavior distribution breakdown)
4. Compare Runs flow (Whole-suite summary + per-case regressions, improvements, PARTIAL<->FAIL rank diffs, and unchanged cases)
"""

from __future__ import annotations

import asyncio
from io import BytesIO
import json
from pathlib import Path
from typing import Any
import xml.etree.ElementTree as ET
import zipfile

from fastapi.testclient import TestClient

from ask_workbench import eval_runner, xlsx_codec
from ask_workbench.agent_runner import build_host_tools
from ask_workbench.ask_workbench_db import AskWorkbenchDB
from ask_workbench.config import Settings
from ask_workbench.eval_service import EvalRunRequest, EvalService
from ask_workbench.main import create_app
from ask_workbench.workspaces import ProjectEntry, ProjectRegistry


_MAIN_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"


def _col_letter(idx0: int) -> str:
    n = idx0 + 1
    out = ""
    while n > 0:
        n, rem = divmod(n - 1, 26)
        out = chr(ord("A") + rem) + out
    return out


def _make_multi_sheet_xlsx(
    sheets: list[tuple[str, list[tuple[int, list[str]]]]],
    *,
    header_style: str = "2",
    data_style: str = "1",
) -> bytes:
    """Build a valid multi-sheet .xlsx with explicit row numbers and cell style attributes."""
    buf = BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr(
            "[Content_Types].xml",
            '<?xml version="1.0" encoding="UTF-8"?>'
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
            '<Default Extension="xml" ContentType="application/xml"/>'
            '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
            + "".join(
                f'<Override PartName="/xl/worksheets/sheet{i}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
                for i in range(1, len(sheets) + 1)
            )
            + "</Types>",
        )
        zf.writestr(
            "_rels/.rels",
            '<?xml version="1.0" encoding="UTF-8"?>'
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
            "</Relationships>",
        )
        sheet_tags = "".join(
            f'<sheet name="{name}" sheetId="{i}" r:id="rId{i}"/>'
            for i, (name, _) in enumerate(sheets, 1)
        )
        zf.writestr(
            "xl/workbook.xml",
            '<?xml version="1.0" encoding="UTF-8"?>'
            '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
            'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
            f"<sheets>{sheet_tags}</sheets></workbook>",
        )
        rel_tags = "".join(
            f'<Relationship Id="rId{i}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet{i}.xml"/>'
            for i in range(1, len(sheets) + 1)
        )
        zf.writestr(
            "xl/_rels/workbook.xml.rels",
            '<?xml version="1.0" encoding="UTF-8"?>'
            f'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">{rel_tags}</Relationships>',
        )
        for i, (_sname, rows) in enumerate(sheets, 1):
            max_col = max((len(vals) for _, vals in rows), default=1)
            max_row = max((rnum for rnum, _ in rows), default=1)
            dim_ref = f"A1:{_col_letter(max(0, max_col - 1))}{max_row}"
            row_xmls: list[str] = []
            for r_idx, (rnum, vals) in enumerate(rows):
                style_id = header_style if r_idx == 0 else data_style
                cells_xml: list[str] = []
                for c_idx, val in enumerate(vals):
                    if not val:
                        continue
                    esc = (
                        val.replace("&", "&amp;")
                        .replace("<", "&lt;")
                        .replace(">", "&gt;")
                    )
                    ref = f"{_col_letter(c_idx)}{rnum}"
                    cells_xml.append(
                        f'<c r="{ref}" s="{style_id}" t="inlineStr"><is><t>{esc}</t></is></c>'
                    )
                row_xmls.append(f'<row r="{rnum}">{"".join(cells_xml)}</row>')
            zf.writestr(
                f"xl/worksheets/sheet{i}.xml",
                '<?xml version="1.0" encoding="UTF-8"?>'
                f'<worksheet xmlns="{_MAIN_NS}">'
                f'<dimension ref="{dim_ref}"/>'
                f'<sheetData>{"".join(row_xmls)}</sheetData>'
                "</worksheet>",
            )
    return buf.getvalue()


def test_multi_sheet_auto_detect_mapping_askhr_and_asklegal_layouts() -> None:
    """Workflow 2: auto_detect_mapping selects the real eval sheet and columns on multi-sheet workbooks."""
    # 1. AskHR-like workbook: sheet 1 is template, sheet 2 is Test Cases with row 2 headers and long prose in row 5
    askhr_bytes = _make_multi_sheet_xlsx(
        [
            (
                "Test Case_template",
                [
                    (1, ["Number", "Department", "Summary", "Description", "Expected Result"]),
                    (2, ["1", "BDD", "Batch search", "Check template", "Aligns"]),
                ],
            ),
            (
                "Test Cases",
                [
                    (1, ["Test Case Information", "", "", "", "", "", "", "", "", "", "", "Testing Result"]),
                    (
                        2,
                        [
                            "No.",
                            "No.\n(Document No. + Case No.)",
                            "Section",
                            "Case Reference No.",
                            "Tester Name",
                            "Functional / Non Functional Requirement",
                            "Requirement Number (If any)",
                            "Document/Category",
                            "Testing Objective (Optional)",
                            "Test Question (if any)",
                            "Expected Result\n- Content Accuracy\n- Citation Verification",
                            "Actual AI output",
                            "Testing result \n(Pass/Fail)",
                            "Testing Log Date",
                            "Issue Category",
                            "Remarks",
                        ],
                    ),
                    (
                        5,
                        [
                            "3",
                            "",
                            "HRPO",
                            "A003",
                            "Jessie",
                            "Functional",
                            "",
                            "Login Journey",
                            "Login complete",
                            "",
                            "Correct disclaimer displayed. Suggested Questions displayed.",
                            "",
                            "Pass",
                            "",
                            "",
                            "cancelled as no suggested questions to be displayed.",
                        ],
                    ),
                    (
                        10,
                        [
                            "8",
                            "",
                            "HRBP",
                            "3.01-HRBP",
                            "Jessie",
                            "Functional",
                            "",
                            "HR Approval Channel",
                            "Check grade approval",
                            "Who approves Manager upgrade?",
                            "Head of HRD and Division Head.",
                            "",
                            "",
                            "",
                            "",
                            "Important edge case",
                        ],
                    ),
                ],
            ),
            (
                "UAT progress",
                [
                    (1, ["All Test Cases", "Initial"]),
                    (2, ["Total UAT Test Cases", "192"]),
                ],
            ),
        ]
    )
    hr_map = xlsx_codec.auto_detect_mapping(askhr_bytes)
    assert hr_map["sheet"] == "Test Cases"
    assert hr_map["header_row"] == 2
    assert hr_map["columns"]["id"] == "Case Reference No."
    assert hr_map["columns"]["question"] == "Test Question (if any)"
    assert "Expected Result" in (hr_map["columns"]["expected_answer"] or "")
    assert hr_map["output_columns"]["actual_answer"] == "Actual AI output"
    assert "Testing result" in (hr_map["output_columns"]["status"] or "")
    # Input Remarks must NOT be clobbered as review_comment output column
    assert hr_map["output_columns"]["review_comment"] is None

    sheet, _, cases, _ = xlsx_codec.parse_xlsx_cases(askhr_bytes)
    assert sheet == "Test Cases"
    assert len(cases) == 1
    assert cases[0]["id"] == "3.01-HRBP"
    assert cases[0]["turns"][0]["expected_answer"] == "Head of HRD and Division Head."

    # 2. AskLegal-like workbook: sheet 1 is Document Samples, sheet 2 is UI UAT, sheet 3 is Testing Queries
    asklegal_bytes = _make_multi_sheet_xlsx(
        [
            (
                "Document Samples",
                [
                    (1, ["No.", "Document Category", "File Name", "Format"]),
                    (2, ["1", "Legal Watch", "Legal Watch.pdf", "PDF"]),
                ],
            ),
            (
                "UAT Test Cases",
                [
                    (1, ["Test Case ID", "Function / Module Name", "Test Case Description", "Expected Results"]),
                    (2, ["1", "Document Management", "Verify RBAC", "Staff can access"]),
                ],
            ),
            (
                "Testing Queries",
                [
                    (
                        1,
                        [
                            "ID",
                            "Category",
                            "Queries",
                            "Expected Source",
                            "Actual Source Retrieved",
                            "Expected Answers",
                            "Actual Answers",
                            "Remarks",
                        ],
                    ),
                    (
                        2,
                        [
                            "Q1",
                            "Legal Watch",
                            "What did the court decide?",
                            "Legal Watch.pdf",
                            "",
                            "Novation was valid.",
                            "",
                            "Keep this input remark intact",
                        ],
                    ),
                ],
            ),
        ]
    )
    legal_map = xlsx_codec.auto_detect_mapping(asklegal_bytes)
    assert legal_map["sheet"] == "Testing Queries"
    assert legal_map["header_row"] == 1
    assert legal_map["columns"]["id"] == "ID"
    assert legal_map["columns"]["question"] == "Queries"
    assert legal_map["columns"]["expected_source"] == "Expected Source"
    assert legal_map["columns"]["expected_answer"] == "Expected Answers"
    assert legal_map["output_columns"]["actual_sources"] == "Actual Source Retrieved"
    assert legal_map["output_columns"]["actual_answer"] == "Actual Answers"
    assert legal_map["output_columns"]["review_comment"] is None


def test_update_xlsx_appends_judge_columns_and_preserves_formatting(tmp_path: Path) -> None:
    """Workflow 2: Exporting a random Excel with NO output columns (or partial output columns)
    preserves original formatting/remarks AND appends LLM-as-a-Judge columns with copied styles.
    """
    # Random minimal Excel with ONLY Question & Expected Answer (zero output columns!)
    random_xlsx = tmp_path / "random_input.xlsx"
    random_xlsx.write_bytes(
        _make_multi_sheet_xlsx(
            [
                (
                    "Sheet1",
                    [
                        (1, ["Question", "Expected Answer", "Remarks"]),
                        (2, ["What is annual leave?", "14 days per year.", "HR policy note"]),
                    ],
                )
            ],
            header_style="7",
            data_style="3",
        )
    )
    mapping = xlsx_codec.auto_detect_mapping(random_xlsx)
    assert mapping["columns"]["question"] == "Question"
    assert mapping["columns"]["expected_answer"] == "Expected Answer"
    assert all(v is None for v in mapping["output_columns"].values())

    results_data = [
        {
            "id": "EVAL-001",
            "turns": [
                {
                    "turn": 1,
                    "question": "What is annual leave?",
                    "raw_response": {
                        "text": "Employees receive 14 days of annual leave.",
                        "sources": ["Staff_Handbook.pdf"],
                    },
                    "eval_review": {
                        "status": "PASS",
                        "score": 1.0,
                        "notes": "Exact match on 14 days and cited handbook.",
                    },
                }
            ],
        }
    ]
    exported_xlsx = tmp_path / "random_exported.xlsx"
    sheet_name, updated = xlsx_codec.update_xlsx_from_records(
        random_xlsx, results_data, exported_xlsx, mapping
    )
    assert sheet_name == "Sheet1"
    assert updated == 1

    _, rows = xlsx_codec.read_sheet_rows(exported_xlsx, "Sheet1")
    rows_dict = dict(rows)
    # Original columns A, B, C untouched!
    assert rows_dict[1]["A"] == "Question"
    assert rows_dict[1]["B"] == "Expected Answer"
    assert rows_dict[1]["C"] == "Remarks"
    assert rows_dict[2]["C"] == "HR policy note"

    # Appended LLM-as-a-Judge & Actual output columns in D..H!
    header_vals = list(rows_dict[1].values())
    assert "Actual Answer" in header_vals
    assert "Actual Sources" in header_vals
    assert "LLM Judge Status" in header_vals
    assert "LLM Judge Score" in header_vals
    assert "LLM Judge Notes" in header_vals

    row2_by_header = {rows_dict[1][col]: rows_dict[2].get(col, "") for col in rows_dict[1]}
    assert row2_by_header["Actual Answer"] == "Employees receive 14 days of annual leave."
    assert row2_by_header["Actual Sources"] == "Staff_Handbook.pdf"
    assert row2_by_header["LLM Judge Status"] == "PASS"
    assert row2_by_header["LLM Judge Score"] in ("1.0", "1", "100%")
    assert "Exact match on 14 days" in row2_by_header["LLM Judge Notes"]

    # Verify XML cell styles (`s` attribute) and `<dimension>` were preserved/updated cleanly
    with zipfile.ZipFile(exported_xlsx, "r") as zf:
        xml_root = ET.fromstring(zf.read("xl/worksheets/sheet1.xml"))
    ns = {"m": _MAIN_NS}
    dim_el = xml_root.find("m:dimension", ns)
    assert dim_el is not None and dim_el.attrib.get("ref") == "A1:H2"
    header_cells = {
        c.attrib["r"]: c.attrib.get("s")
        for c in xml_root.findall(".//m:sheetData/m:row[@r='1']/m:c", ns)
    }
    data_cells = {
        c.attrib["r"]: c.attrib.get("s")
        for c in xml_root.findall(".//m:sheetData/m:row[@r='2']/m:c", ns)
    }
    assert header_cells["D1"] == "7"
    assert header_cells["H1"] == "7"
    assert data_cells["D2"] == "3"
    assert data_cells["H2"] == "3"


async def test_ai_assistant_xlsx_tools_bin_resolution_and_100_run_behavior_analysis(
    tmp_path: Path, monkeypatch: Any
) -> None:
    """Workflows 2 & 3:
    - inspect_xlsx_file works in read_only AND mutating modes and resolves .bin attachment metadata
    - import_xlsx_suite resolves original filename from <uuid>.meta.json instead of hex .bin name
    - run_eval_check registers live EvalJob via start_run_job, supports concurrency, and runs=100 concurrently
    - get_eval_case_detail computes deterministic 100-iteration behavior_analysis without 1MB context bloat
    """
    dev_repo = tmp_path / "repo_dev"
    dev_repo.mkdir()
    db = AskWorkbenchDB(tmp_path / "wb.db")
    registry = ProjectRegistry(db, seed_defaults=False)
    proj = registry.add_project(
        "Demo Agent",
        {"dev": str(dev_repo)},
        active_env="dev",
        project_id="demo-proj",
    )
    eval_svc = EvalService(
        db,
        templates_dir=tmp_path / "templates",
        exports_dir=tmp_path / "exports",
        fixtures_dir=tmp_path / "fixtures",
        artifacts_dir=tmp_path / "artifacts",
    )
    # Configure endpoint on the dev environment (shared across suites in dev)
    db.set_env_endpoint_config(
        proj.id,
        "dev",
        {"endpoint": "http://127.0.0.1:9999/mock"},
    )
    eval_svc.create_or_update_suite(
        proj,
        env="dev",
        name="Default Suite",
        config={"concurrency": 10},
        rubric_md="Check accuracy and citations.",
    )

    # Simulate an uploaded chat attachment stored as <uuid>.bin + <uuid>.meta.json
    att_dir = tmp_path / "attachments"
    att_dir.mkdir()
    bin_path = att_dir / "deadbeef12345678.bin"
    meta_path = att_dir / "deadbeef12345678.meta.json"
    bin_path.write_bytes(
        _make_multi_sheet_xlsx(
            [
                ("Cover", [(1, ["Title", "Owner"]), (2, ["UAT", "QA"])]),
                (
                    "Eval Sheet",
                    [
                        (1, ["Case ID", "Question", "Expected Answer"]),
                        (2, ["C-01", "Who approves Manager promotion?", "Head of HRD and Division Head."]),
                    ],
                ),
            ]
        )
    )
    meta_path.write_text(
        json.dumps(
            {
                "id": "deadbeef12345678",
                "filename": "Team_Random_Test_Set.xlsx",
                "mime_type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                "size_bytes": bin_path.stat().st_size,
            }
        ),
        encoding="utf-8",
    )

    ro_tools = {fn.__name__: fn for fn in build_host_tools(proj, eval_svc, "read_only")}
    assert "inspect_xlsx_file" in ro_tools
    assert "export_xlsx_suite" in ro_tools
    assert "import_xlsx_suite" not in ro_tools  # read_only policy preserved!

    inspected = await ro_tools["inspect_xlsx_file"](xlsx_path=str(bin_path))
    assert inspected["file"] == "Team_Random_Test_Set.xlsx"
    assert inspected["sheets"] == ["Cover", "Eval Sheet"]
    assert inspected["suggested_mapping"]["sheet"] == "Eval Sheet"

    mut_tools = {fn.__name__: fn for fn in build_host_tools(proj, eval_svc, "ask_before_fix")}
    imported = await mut_tools["import_xlsx_suite"](xlsx_path=str(bin_path))
    assert imported["ok"] is True
    assert imported["suite_name"] == "Team_Random_Test_Set"
    new_suite_id = imported["suite_id"]
    suite_rec = db.get_suite(new_suite_id)
    assert suite_rec["source_xlsx_name"] == "Team_Random_Test_Set.xlsx"
    overview = eval_svc.get_overview(proj, env="dev", suite_id=new_suite_id)
    assert overview["config"]["endpoint"] == "http://127.0.0.1:9999/mock"

    # Mock eval_runner.run_eval_batch to simulate 100 concurrent iterations with 3 distinct agent behaviors
    observed_concurrency: list[int] = []
    saw_running_job_in_registry = False

    async def _fake_run_eval_batch(**kwargs: Any) -> list[dict[str, Any]]:
        nonlocal saw_running_job_in_registry
        cfg = kwargs["config"]
        observed_concurrency.append(int(cfg.get("concurrency") or 0))
        job_id = kwargs["job_id"]
        if job_id in eval_svc._jobs and eval_svc._jobs[job_id].status == "running":
            saw_running_job_in_registry = True
        runs = int(kwargs.get("runs") or 1)
        on_complete = kwargs.get("case_complete_callback")
        out: list[dict[str, Any]] = []
        for r_idx in range(1, runs + 1):
            if r_idx <= 65:
                status, score = "PASS", 1.0
                ans = "Head of HRD and Division Head approve Manager promotion."
                srcs = ["HR_Approval_Channel.docx"]
                tools_used = [{"name": "search_kb"}, {"name": "read_doc"}]
                notes = "Cited exact DOCX table cell with both co-approvers."
            elif r_idx <= 90:
                status, score = "PARTIAL", 0.5
                ans = "Division Head approves Manager promotion."
                srcs = ["HR_Approval_Channel.pdf"]
                tools_used = [{"name": "search_kb"}]
                notes = "Retrieved PDF merged table and omitted Head of HRD co-approver."
            else:
                status, score = "FAIL", 0.0
                ans = "I could not find a policy on Manager promotion."
                srcs = []
                tools_used = []
                notes = "Policy absence refusal without searching KB."
            rec = {
                "id": "C-01",
                "run_index": r_idx,
                "turns": [
                    {
                        "turn": 1,
                        "question": "Who approves Manager promotion?",
                        "expected": "Head of HRD and Division Head.",
                        "expected_answer": "Head of HRD and Division Head.",
                        "expected_behavior": "",
                        "raw_response": {
                            "text": ans,
                            "sources": srcs,
                            "tool_events": tools_used,
                        },
                        "eval_review": {"status": status, "score": score, "notes": notes},
                    }
                ],
                "eval_review": {"status": status, "score": score, "notes": notes},
            }
            db.record_case_result(
                suite_id=new_suite_id,
                case_id="C-01",
                record=rec,
                job_id=job_id,
                run_index=r_idx,
            )
            if on_complete:
                on_complete(r_idx, rec)
            out.append(rec)
        return out

    monkeypatch.setattr(eval_runner, "run_eval_batch", _fake_run_eval_batch)

    run_res = await mut_tools["run_eval_check"](
        case_ids="C-01",
        runs=100,
        concurrency=25,
        suite_id=new_suite_id,
    )
    assert saw_running_job_in_registry is True
    assert observed_concurrency == [25]
    assert run_res["runs_requested"] == 100
    assert run_res["summary"]["per_run_total_count"] == 100
    assert len(run_res["summary"]["per_run"]) == 10
    assert "C-01" in run_res["behavior_analysis_by_case"]
    job_rec = db.get_run(run_res["job_id"])
    assert job_rec["triggered_by"] == "AI Assistant"

    # Verify get_eval_case_detail returns exact 100-iteration behavior_analysis & bounded payload size
    detail = await ro_tools["get_eval_case_detail"](
        case_id="C-01",
        suite_id=new_suite_id,
        job_id=run_res["job_id"],
    )
    payload_json = json.dumps(detail)
    assert len(payload_json) < 80_000  # Compact enough for fast, zero-truncation LLM reasoning!

    # Verify run_indices filter returns full turn transcripts for specific sample runs
    sampled = await ro_tools["get_eval_case_detail"](
        case_id="C-01",
        suite_id=new_suite_id,
        job_id=run_res["job_id"],
        run_indices="1, 66, R95",
    )
    assert sampled["case"]["filtered_run_indices"] == [1, 66, 95]
    assert [it["run_index"] for it in sampled["case"]["iterations"]] == [1, 66, 95]
    assert "turns" in sampled["case"]["iterations"][0]

    ba = detail["behavior_analysis"]
    assert ba["total_runs"] == 100
    assert ba["status_breakdown"]["PASS"] == {"count": 65, "pct": 65.0}
    assert ba["status_breakdown"]["PARTIAL"] == {"count": 25, "pct": 25.0}
    assert ba["status_breakdown"]["FAIL"] == {"count": 10, "pct": 10.0}
    # Check source & tool-sequence distributions
    src_counts = {tuple(item["sources"]): (item["count"], item["pct"]) for item in ba["source_combinations"]}
    assert src_counts[("HR_Approval_Channel.docx",)] == (65, 65.0)
    assert src_counts[("HR_Approval_Channel.pdf",)] == (25, 25.0)
    assert src_counts[()] == (10, 10.0)

    tool_counts = {tuple(item["tools"]): (item["count"], item["pct"]) for item in ba["tool_sequences"]}
    assert tool_counts[("search_kb", "read_doc")] == (65, 65.0)
    assert tool_counts[("search_kb",)] == (25, 25.0)
    assert tool_counts[()] == (10, 10.0)

    # Export Excel via host tool & verify download_url + appended Judge columns
    exp_res = await ro_tools["export_xlsx_suite"](suite_id=new_suite_id, job_id=run_res["job_id"])
    assert exp_res["ok"] is True
    assert f"/api/projects/demo-proj/eval/suites/{new_suite_id}/export-xlsx" in exp_res["download_url"]


def test_compare_runs_includes_unchanged_list_and_partial_fail_status_transitions(
    tmp_path: Path,
) -> None:
    """Workflow 4: compare_runs returns unchanged items for per-case inspection AND classifies FAIL<->PARTIAL."""
    dev_repo = tmp_path / "repo"
    dev_repo.mkdir()
    settings = Settings(data_dir=tmp_path / "data")
    app = create_app(settings)
    with TestClient(app) as client:
        r = client.post(
            "/projects",
            json={"name": "CompareProj", "environments": {"dev": str(dev_repo)}},
        )
        assert r.status_code == 200
        pid = r.json()["project"]["id"]

        db: AskWorkbenchDB = app.state.db
        suite = db.upsert_suite(pid, "dev", "Compare Suite", config={"endpoint": "http://localhost:9/chat"})
        sid = suite["id"]
        db.upsert_cases(
            sid,
            [
                {"id": "Q1", "turns": [{"question": "Q1?", "expected": "A1"}]},
                {"id": "Q2", "turns": [{"question": "Q2?", "expected": "A2"}]},
                {"id": "Q3", "turns": [{"question": "Q3?", "expected": "A3"}]},
            ],
            replace_all=True,
        )

        db.create_run(job_id="job_base", project_id=pid, env="dev", suite_id=sid, endpoint="http://x", command=["run"])
        db.create_run(job_id="job_targ", project_id=pid, env="dev", suite_id=sid, endpoint="http://x", command=["run"])

        # Q1: PASS -> PASS (unchanged, score 1.0 -> 1.0)
        # Q2: FAIL (score None/0.0) -> PARTIAL (score 0.0) status-tier improvement!
        # Q3: PARTIAL (score 0.5) -> PASS (score 1.0) score + status improvement!
        for jid, q1, q2, q3 in [
            ("job_base", ("PASS", 1.0, "ok1"), ("FAIL", 0.0, "bad"), ("PARTIAL", 0.5, "half")),
            ("job_targ", ("PASS", 1.0, "ok2"), ("PARTIAL", 0.0, "closer"), ("PASS", 1.0, "fixed")),
        ]:
            for cid, (st, sc, note) in [("Q1", q1), ("Q2", q2), ("Q3", q3)]:
                db.record_case_result(
                    suite_id=sid,
                    case_id=cid,
                    record={
                        "id": cid,
                        "turns": [{"turn": 1, "question": f"{cid}?", "raw_response": {"text": note}, "eval_review": {"status": st, "score": sc, "notes": note}}],
                        "eval_review": {"status": st, "score": sc, "notes": note},
                    },
                    job_id=jid,
                    run_index=1,
                )
            summ = db.compute_run_summary(jid, suite_id=sid)
            db.finish_run(jid, status="completed", exit_code=0, summary=summ)

        cmp_resp = client.get(
            f"/projects/{pid}/eval/suites/{sid}/runs/compare",
            params={"base_job_id": "job_base", "target_job_id": "job_targ"},
        )
        assert cmp_resp.status_code == 200
        cmp_data = cmp_resp.json()
        imp_ids = [c["case_id"] for c in cmp_data["improvements"]]
        assert "Q2" in imp_ids
        assert "Q3" in imp_ids
        assert cmp_data["unchanged_count"] == 1
        assert [c["case_id"] for c in cmp_data["unchanged"]] == ["Q1"]
