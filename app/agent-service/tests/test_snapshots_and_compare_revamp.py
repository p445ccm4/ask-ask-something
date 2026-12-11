"""Tests for frozen run snapshots, edited-expectation tracking, enhanced compare_runs, and suite env-default inheritance."""

from __future__ import annotations

from pathlib import Path

from ask_workbench.ask_workbench_db import AskWorkbenchDB
from ask_workbench.eval_service import EvalService
from ask_workbench.workspaces import ProjectEntry, ProjectRegistry


def _make_service(tmp_path: Path) -> tuple[AskWorkbenchDB, EvalService, ProjectEntry]:
    data_dir = tmp_path / "data"
    repo_dir = tmp_path / "repo"
    repo_dir.mkdir(parents=True, exist_ok=True)
    db = AskWorkbenchDB(data_dir / "ask_workbench.db")
    registry = ProjectRegistry(db, seed_defaults=False)
    proj = registry.add_project(
        "AskHR",
        {"dev": str(repo_dir)},
        active_env="dev",
        project_id="proj-hr",
    )
    svc = EvalService(
        db=db,
        templates_dir=data_dir / "templates",
        exports_dir=data_dir / "exports",
    )
    return db, svc, proj


def test_frozen_historical_snapshot_and_expectation_edited_detection(tmp_path: Path) -> None:
    db, svc, proj = _make_service(tmp_path)
    suite = svc.create_or_update_suite(
        proj,
        "dev",
        name="Core Suite",
        config={"endpoint": "http://localhost:8000/chat", "judge": {"model": "gemini-2.5-flash"}},
        is_default=True,
    )
    sid = suite["id"]

    db.upsert_cases(
        sid,
        [
            {
                "id": "C1",
                "tags": ["leave"],
                "turns": [
                    {"question": "Q1", "expected": "Original Turn 1"},
                    {"question": "Q2", "expected": "Original Turn 2"},
                ],
            }
        ],
    )

    job1 = "job_snap_1"
    db.create_run(job_id=job1, project_id=proj.id, env="dev", suite_id=sid, endpoint="http://localhost:8000/chat")
    db.record_case_result(
        suite_id=sid,
        case_id="C1",
        job_id=job1,
        run_index=1,
        record={
            "id": "C1",
            "eval_review": {"status": "PASS", "score": 1.0, "notes": "All good"},
            "turns": [
                {
                    "turn": 1,
                    "question": "Q1",
                    "expected": "Original Turn 1",
                    "raw_response": {"text": "Ans 1"},
                    "eval_review": {"status": "PASS", "score": 1.0, "notes": "T1 ok"},
                },
                {
                    "turn": 2,
                    "question": "Q2",
                    "expected": "Original Turn 2",
                    "raw_response": {"text": "Ans 2"},
                    "eval_review": {"status": "PASS", "score": 1.0, "notes": "T2 ok"},
                },
            ],
        },
    )
    db.finish_run(job1, status="completed", exit_code=0)

    # Editing tags alone must NOT mark expectations as edited
    svc.update_case_turns(proj, sid, "C1", tags=["leave", "policy"])
    latest_after_tags = db.get_case_detail(sid, "C1")
    assert latest_after_tags["has_edited_expectations"] is False
    assert all(t["expectation_edited"] is False for t in latest_after_tags["turns"])

    # Edit only Turn 2's expectation in the working suite
    svc.update_case_turns(
        proj,
        sid,
        "C1",
        turns=[
            {"turn": 1, "question": "Q1", "expected": "Original Turn 1"},
            {"turn": 2, "question": "Q2", "expected": "Updated Turn 2"},
        ],
    )

    # Working suite reflects edited Turn 2 + expectation_edited=True only on Turn 2
    latest_after_edit = db.get_case_detail(sid, "C1")
    assert latest_after_edit["has_edited_expectations"] is True
    assert latest_after_edit["turns"][0]["expectation_edited"] is False
    assert latest_after_edit["turns"][1]["expected"] == "Updated Turn 2"
    assert latest_after_edit["turns"][1]["expectation_edited"] is True

    cases_page = db.query_cases(sid)
    assert cases_page["cases"][0]["has_edited_expectations"] is True

    # Historical snapshot job1 MUST remain 100% frozen (still shows Original Turn 2, not edited)
    hist_detail = db.get_case_detail(sid, "C1", job_id=job1)
    assert hist_detail["has_edited_expectations"] is False
    assert hist_detail["turns"][1]["expected"] == "Original Turn 2"
    assert hist_detail["turns"][1]["expectation_edited"] is False

    # Reverting Turn 2 back to Original Turn 2 clears expectation_edited automatically
    svc.update_case_turns(
        proj,
        sid,
        "C1",
        turns=[
            {"turn": 1, "question": "Q1", "expected": "Original Turn 1"},
            {"turn": 2, "question": "Q2", "expected": "Original Turn 2"},
        ],
    )
    reverted = db.get_case_detail(sid, "C1")
    assert reverted["has_edited_expectations"] is False
    assert reverted["turns"][1]["expectation_edited"] is False


def test_compare_runs_subset_classification_and_run_statuses(tmp_path: Path) -> None:
    db, svc, proj = _make_service(tmp_path)
    suite = svc.create_or_update_suite(
        proj,
        "dev",
        name="Compare Suite",
        config={"endpoint": "http://localhost:8000/chat"},
    )
    sid = suite["id"]
    db.upsert_cases(
        sid,
        [
            {"id": "C_REG", "turns": [{"question": "Regression Q", "expected": "E1"}]},
            {"id": "C_IMP", "turns": [{"question": "Improvement Q", "expected": "E2"}]},
            {"id": "C_SAME", "turns": [{"question": "Same Q", "expected": "E3"}]},
            {"id": "C_ONLY_BASE", "turns": [{"question": "Base only Q", "expected": "E4"}]},
            {"id": "C_ONLY_TARGET", "turns": [{"question": "Target only Q", "expected": "E5"}]},
        ],
    )

    # Base run (2x): C_REG PASS/PASS, C_IMP FAIL/PASS, C_SAME PASS/PASS, C_ONLY_BASE PASS/PASS
    base_id = "job_base"
    db.create_run(job_id=base_id, project_id=proj.id, env="dev", suite_id=sid, endpoint="http://a", runs_requested=2)
    for r_idx, st_map in enumerate(
        [
            {"C_REG": ("PASS", 1.0, "Ok"), "C_IMP": ("FAIL", 0.0, "Bad r1"), "C_SAME": ("PASS", 1.0, "Ok"), "C_ONLY_BASE": ("PASS", 1.0, "Ok")},
            {"C_REG": ("PASS", 1.0, "Ok"), "C_IMP": ("PASS", 1.0, "Ok r2"), "C_SAME": ("PASS", 1.0, "Ok"), "C_ONLY_BASE": ("PASS", 1.0, "Ok")},
        ],
        1,
    ):
        for cid, (st, sc, notes) in st_map.items():
            db.record_case_result(
                suite_id=sid,
                case_id=cid,
                job_id=base_id,
                run_index=r_idx,
                record={"id": cid, "eval_review": {"status": st, "score": sc, "notes": notes}, "turns": []},
            )
    db.finish_run(base_id, status="completed", exit_code=0)

    # Target run (1x, targeted subset): C_REG FAIL, C_IMP PASS, C_SAME PASS, C_ONLY_TARGET PASS
    target_id = "job_target"
    db.create_run(
        job_id=target_id,
        project_id=proj.id,
        env="dev",
        suite_id=sid,
        endpoint="http://b",
        runs_requested=1,
        case_ids_filter="C_REG,C_IMP,C_SAME,C_ONLY_TARGET",
    )
    for cid, (st, sc, notes) in {
        "C_REG": ("FAIL", 0.0, "Broke now"),
        "C_IMP": ("PASS", 1.0, "Fixed now"),
        "C_SAME": ("PASS", 1.0, "Still ok"),
        "C_ONLY_TARGET": ("PASS", 1.0, "New"),
    }.items():
        db.record_case_result(
            suite_id=sid,
            case_id=cid,
            job_id=target_id,
            run_index=1,
            record={"id": cid, "eval_review": {"status": st, "score": sc, "notes": notes}, "turns": []},
        )
    db.finish_run(target_id, status="completed", exit_code=0)

    cmp_res = db.compare_runs(sid, base_id, target_id)
    assert cmp_res["scope_mismatch"] is True
    assert cmp_res["common_cases_count"] == 3
    assert cmp_res["unchanged_count"] == 1  # only C_SAME, NOT MISSING cases!

    assert [r["case_id"] for r in cmp_res["regressions"]] == ["C_REG"]
    reg = cmp_res["regressions"][0]
    assert reg["first_question"] == "Regression Q"
    assert reg["base_run_statuses"] == ["PASS", "PASS"]
    assert reg["target_run_statuses"] == ["FAIL"]
    assert reg["target_notes"] == "Broke now"

    assert [i["case_id"] for i in cmp_res["improvements"]] == ["C_IMP"]
    imp = cmp_res["improvements"][0]
    assert imp["base_run_statuses"] == ["FAIL", "PASS"]

    assert [x["case_id"] for x in cmp_res["only_in_base"]] == ["C_ONLY_BASE"]
    assert [x["case_id"] for x in cmp_res["only_in_target"]] == ["C_ONLY_TARGET"]


def test_create_suite_does_not_inherit_other_suite_config(tmp_path: Path) -> None:
    db, svc, proj = _make_service(tmp_path)
    db.set_env_endpoint_config(proj.id, "dev", {"endpoint": "http://localhost:8000/chat"})
    first = svc.create_or_update_suite(
        proj,
        "dev",
        name="Primary Suite",
        config={"judge": {"model": "gemini-2.5-pro"}},
        rubric_md="Always cite policy.",
    )
    second = svc.create_or_update_suite(
        proj,
        "dev",
        name="Secondary Smoke Suite",
        config={},
    )
    assert second["id"] != first["id"]
    assert second["config"].get("judge") is None
    assert second["rubric_md"] == ""
    overview = svc.get_overview(proj, "dev", suite_id=second["id"])
    assert overview["config"]["endpoint"] == "http://localhost:8000/chat"


def test_editing_turn_prompt_invalidates_latest_results_and_preserves_snapshots(
    tmp_path: Path,
) -> None:
    db, svc, proj = _make_service(tmp_path)
    suite = svc.create_or_update_suite(
        proj,
        "dev",
        name="Prompt Invalidation Suite",
        config={"endpoint": "http://localhost:8000/chat"},
        is_default=True,
    )
    sid = suite["id"]

    db.upsert_cases(
        sid,
        [
            {
                "id": "C_MULTI",
                "tags": ["smoke"],
                "turns": [
                    {"question": "Turn 1 Q", "expected": "Exp 1"},
                    {"question": "Turn 2 Q", "expected": "Exp 2"},
                ],
            }
        ],
    )

    job1 = "job_multi_1"
    db.create_run(
        job_id=job1,
        project_id=proj.id,
        env="dev",
        suite_id=sid,
        endpoint="http://localhost:8000/chat",
    )
    db.record_case_result(
        suite_id=sid,
        case_id="C_MULTI",
        job_id=job1,
        run_index=1,
        record={
            "id": "C_MULTI",
            "eval_review": {"status": "PASS", "score": 1.0, "notes": "Great"},
            "turns": [
                {
                    "turn": 1,
                    "question": "Turn 1 Q",
                    "expected": "Exp 1",
                    "raw_response": {"text": "Agent Answer 1"},
                    "eval_review": {"status": "PASS", "score": 1.0, "notes": "T1 ok"},
                },
                {
                    "turn": 2,
                    "question": "Turn 2 Q",
                    "expected": "Exp 2",
                    "raw_response": {"text": "Agent Answer 2"},
                    "eval_review": {"status": "PASS", "score": 1.0, "notes": "T2 ok"},
                },
            ],
        },
    )
    db.finish_run(job1, status="completed", exit_code=0)

    # 1) Editing only expectations/tags must keep latest agent responses and judge scores intact
    svc.update_case_turns(
        proj,
        sid,
        "C_MULTI",
        turns=[
            {"turn": 1, "question": "Turn 1 Q", "expected": "Exp 1"},
            {"turn": 2, "question": "Turn 2 Q", "expected": "Exp 2 tweaked"},
        ],
    )
    after_exp_only = db.get_case_detail(sid, "C_MULTI")
    assert after_exp_only["eval_review"]["status"] == "PASS"
    assert after_exp_only["turns"][1]["raw_response"]["text"] == "Agent Answer 2"

    # 2) Editing Turn 2's prompt keeps Turn 1 (for Replay from Turn 2) and clears Turn 2+ + case score
    svc.update_case_turns(
        proj,
        sid,
        "C_MULTI",
        turns=[
            {"turn": 1, "question": "Turn 1 Q", "expected": "Exp 1"},
            {"turn": 2, "question": "Turn 2 Q edited", "expected": "Exp 2 tweaked"},
        ],
    )
    after_t2_edit = db.get_case_detail(sid, "C_MULTI")
    assert after_t2_edit["eval_review"]["status"] == "PENDING"
    assert after_t2_edit["job_id"] is None
    assert after_t2_edit["iterations"] == []
    assert after_t2_edit["turns"][0]["raw_response"]["text"] == "Agent Answer 1"
    assert after_t2_edit["turns"][0]["eval_review"]["status"] == "PASS"
    assert after_t2_edit["turns"][1]["question"] == "Turn 2 Q edited"
    assert after_t2_edit["turns"][1]["raw_response"] is None
    assert after_t2_edit["turns"][1]["eval_review"]["status"] == "PENDING"

    cases_page = db.query_cases(sid)
    assert cases_page["cases"][0]["status"] == "PENDING"
    assert cases_page["cases"][0]["score"] is None

    # Historical snapshot job1 stays 100% frozen
    hist = db.get_case_detail(sid, "C_MULTI", job_id=job1)
    assert hist["eval_review"]["status"] == "PASS"
    assert hist["turns"][1]["question"] == "Turn 2 Q"
    assert hist["turns"][1]["raw_response"]["text"] == "Agent Answer 2"

    # 3) Editing Turn 1's prompt clears all latest responses for the case
    svc.update_case_turns(
        proj,
        sid,
        "C_MULTI",
        turns=[
            {"turn": 1, "question": "Turn 1 Q edited", "expected": "Exp 1"},
            {"turn": 2, "question": "Turn 2 Q edited", "expected": "Exp 2 tweaked"},
        ],
    )
    after_t1_edit = db.get_case_detail(sid, "C_MULTI")
    assert after_t1_edit["eval_review"]["status"] == "PENDING"
    assert after_t1_edit["turns"][0]["raw_response"] is None
    assert after_t1_edit["turns"][0]["eval_review"]["status"] == "PENDING"
    assert after_t1_edit["turns"][1]["raw_response"] is None

    # Historical snapshot job1 is STILL frozen
    hist_after = db.get_case_detail(sid, "C_MULTI", job_id=job1)
    assert hist_after["eval_review"]["status"] == "PASS"
    assert hist_after["turns"][0]["question"] == "Turn 1 Q"
    assert hist_after["turns"][0]["raw_response"]["text"] == "Agent Answer 1"

