from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any

import pytest

from ask_workbench import eval_runner
from ask_workbench.ask_workbench_db import AskWorkbenchDB
from ask_workbench.eval_service import EvalRunRequest, EvalService
from ask_workbench.workspaces import ProjectEntry


def _setup_env(tmp_path: Path, project_id: str = "proj-live") -> tuple[ProjectEntry, EvalService]:
    repo = tmp_path / "repo"
    repo.mkdir(parents=True, exist_ok=True)
    db = AskWorkbenchDB(tmp_path / "workbench.db")
    created = db.create_project("LiveEvalProject", {"dev": str(repo)}, project_id=project_id)
    proj = ProjectEntry(
        id=created["id"],
        name=created["name"],
        active_env="dev",
        environments={"dev": str(repo)},
    )
    service = EvalService(
        db=db,
        templates_dir=tmp_path / "templates",
        exports_dir=tmp_path / "exports",
        fixtures_dir=tmp_path / "fixtures",
        artifacts_dir=tmp_path / "artifacts",
    )
    return proj, service


def test_query_cases_for_job_keeps_targeted_pending_cases(tmp_path: Path) -> None:
    proj, service = _setup_env(tmp_path)
    db = service.db

    suite = db.upsert_suite(
        proj.id,
        "dev",
        "Targeted Suite",
        config={"endpoint": "https://agent.invalid/chat"},
        is_default=True,
    )
    db.upsert_cases(
        suite["id"],
        [
            {"id": "C1", "turns": [{"question": "Q1", "expected_answer": "A1"}]},
            {"id": "C2", "turns": [{"question": "Q2", "expected_answer": "A2"}]},
            {"id": "C3", "turns": [{"question": "Q3", "expected_answer": "A3"}]},
        ],
        replace_all=True,
    )

    # Prior completed run evaluated all 3 cases
    db.create_run(
        job_id="job_old",
        project_id=proj.id,
        env="dev",
        suite_id=suite["id"],
        endpoint="https://agent.invalid/chat",
        runs_requested=1,
    )
    for cid, status, score in [("C1", "PASS", 1.0), ("C2", "FAIL", 0.0), ("C3", "FAIL", 0.0)]:
        db.record_case_result(
            suite_id=suite["id"],
            case_id=cid,
            record={"id": cid, "eval_review": {"status": status, "score": score}, "turns": []},
            job_id="job_old",
            run_index=1,
        )
    db.finish_run("job_old", status="completed", exit_code=0)

    # New targeted run only targets C2 and C3; C2 has finished, C3 is still pending
    db.create_run(
        job_id="job_new",
        project_id=proj.id,
        env="dev",
        suite_id=suite["id"],
        endpoint="https://agent.invalid/chat",
        runs_requested=1,
        case_ids_filter="C2,C3",
    )
    db.record_case_result(
        suite_id=suite["id"],
        case_id="C2",
        record={"id": "C2", "eval_review": {"status": "PASS", "score": 1.0}, "turns": []},
        job_id="job_new",
        run_index=1,
    )

    page = db.query_cases(suite["id"], job_id="job_new")
    ids = [c["id"] for c in page["cases"]]
    assert ids == ["C2", "C3"]
    by_id = {c["id"]: c for c in page["cases"]}
    assert by_id["C2"]["status"] == "PASS"
    assert by_id["C3"]["status"] == "PENDING"

    summary = db.get_suite_summary(suite["id"], job_id="job_new")
    assert summary["total_cases"] == 2
    assert summary["evaluated_cases"] == 1
    assert summary["pass_count"] == 1


@pytest.mark.asyncio
async def test_live_eval_service_streams_events_and_coalesced_deltas(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    proj, service = _setup_env(tmp_path)
    db = service.db

    suite = db.upsert_suite(
        proj.id,
        "dev",
        "Streaming Suite",
        config={"endpoint": "https://agent.invalid/chat"},
        is_default=True,
    )
    db.upsert_cases(
        suite["id"],
        [{"id": "C1", "turns": [{"question": "Hi?", "expected_answer": "Hello"}]}],
        replace_all=True,
    )

    runner_started = asyncio.Event()

    async def fake_run_eval_batch(
        *,
        db: AskWorkbenchDB | None = None,
        suite_id: str | None = None,
        job_id: str | None = None,
        log_callback: Any = None,
        on_case_complete: Any = None,
        on_progress: Any = None,
        on_turn_event: Any = None,
        **kwargs: Any,
    ) -> list[dict[str, Any]]:
        await runner_started.wait()
        if log_callback:
            log_callback("Starting live batch")

        on_progress(
            {
                "case_id": "C1",
                "run_index": 1,
                "total_runs": 1,
                "case_index": 0,
                "total_cases": 1,
                "stage": "running_turn",
                "current_turn": 1,
                "total_turns": 1,
            }
        )
        on_turn_event(
            {
                "type": "turn_started",
                "case_id": "C1",
                "run_index": 1,
                "turn": 1,
                "total_turns": 1,
                "question": "Hi?",
                "expected": "Hello",
            }
        )
        on_turn_event({"type": "turn_delta", "case_id": "C1", "run_index": 1, "turn": 1, "text": "Bad "})
        on_turn_event({"type": "turn_delta", "case_id": "C1", "run_index": 1, "turn": 1, "text": "draft"})
        # Simulate retry reset
        on_turn_event({"type": "turn_reset", "case_id": "C1", "run_index": 1, "turn": 1})
        on_turn_event({"type": "turn_delta", "case_id": "C1", "run_index": 1, "turn": 1, "text": "Hello "})
        # Let periodic flusher coalesce or flush on completion
        await asyncio.sleep(0.16)
        on_turn_event({"type": "turn_delta", "case_id": "C1", "run_index": 1, "turn": 1, "text": "world!"})
        on_turn_event(
            {
                "type": "turn_tool_event",
                "case_id": "C1",
                "run_index": 1,
                "turn": 1,
                "event": {"type": "tool_call", "name": "lookup", "args": {"k": 1}},
            }
        )
        on_turn_event(
            {
                "type": "turn_sources",
                "case_id": "C1",
                "run_index": 1,
                "turn": 1,
                "sources": ["kb.md"],
            }
        )
        turn_rec = {
            "turn": 1,
            "question": "Hi?",
            "expected": "Hello",
            "raw_response": {
                "text": "Hello world!",
                "sources": ["kb.md"],
                "tool_events": [{"type": "tool_call", "name": "lookup", "args": {"k": 1}}],
            },
            "eval_review": {"status": "PASS", "score": 1.0, "notes": "Exact match"},
        }
        on_turn_event(
            {
                "type": "turn_completed",
                "case_id": "C1",
                "run_index": 1,
                "turn": 1,
                "turn_record": turn_rec,
            }
        )
        on_progress(
            {
                "case_id": "C1",
                "run_index": 1,
                "total_runs": 1,
                "case_index": 0,
                "total_cases": 1,
                "stage": "judging",
                "current_turn": 1,
                "total_turns": 1,
            }
        )
        rec = {
            "id": "C1",
            "eval_review": {"status": "PASS", "score": 1.0, "notes": "Exact match"},
            "turns": [turn_rec],
        }
        if db and suite_id and job_id:
            db.record_case_result(
                suite_id=suite_id,
                case_id="C1",
                record=rec,
                job_id=job_id,
                run_index=1,
            )
        on_case_complete(1, rec)
        return [rec]

    monkeypatch.setattr(eval_runner, "run_eval_batch", fake_run_eval_batch)

    job = await service.start_run_job(proj, EvalRunRequest(suite_id=suite["id"]))
    overview_during = service.get_overview(proj, "dev", suite_id=suite["id"])
    assert len(overview_during["active_jobs"]) == 1
    assert overview_during["active_jobs"][0]["job_id"] == job.job_id
    assert overview_during["active_jobs"][0]["total_cases"] == 1

    received: list[dict[str, Any]] = []

    async def _consume() -> None:
        async for ev in service.stream_job(job.job_id):
            if len(received) == 0:
                runner_started.set()
            received.append(ev)

    await _consume()

    ev_types = [ev["type"] for ev in received]
    assert ev_types[0] == "snapshot"
    assert ev_types[-1] == "done"
    for expected_type in (
        "log",
        "case_progress",
        "turn_started",
        "turn_reset",
        "turn_delta",
        "turn_tool_event",
        "turn_sources",
        "turn_completed",
        "case_result",
    ):
        assert expected_type in ev_types

    # Reconstruct text from deltas after the turn_reset event to verify offset semantics
    reset_idx = ev_types.index("turn_reset")
    text_buf = ""
    for ev in received[reset_idx + 1 :]:
        if ev["type"] == "turn_delta":
            off = int(ev["offset"])
            text_buf = text_buf[:off] + str(ev["delta"])
    assert text_buf == "Hello world!"

    case_res_ev = next(ev for ev in received if ev["type"] == "case_result")
    assert case_res_ev["case_id"] == "C1"
    assert case_res_ev["case_summary"]["status"] == "PASS"
    assert case_res_ev["summary"]["pass_count"] == 1

    overview_after = service.get_overview(proj, "dev", suite_id=suite["id"])
    assert overview_after["active_jobs"] == []


@pytest.mark.asyncio
async def test_stream_job_reconnect_replays_live_snapshot_and_case_detail_overlay(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    proj, service = _setup_env(tmp_path)
    db = service.db

    suite = db.upsert_suite(
        proj.id,
        "dev",
        "Reconnect Suite",
        config={"endpoint": "https://agent.invalid/chat"},
        is_default=True,
    )
    db.upsert_cases(
        suite["id"],
        [
            {"id": "C1", "turns": [{"question": "Q1?", "expected_answer": "A1"}]},
            {"id": "C2", "turns": [{"question": "Q2?", "expected_answer": "A2"}]},
        ],
        replace_all=True,
    )

    mid_run_reached = asyncio.Event()
    resume_run = asyncio.Event()

    async def fake_run_eval_batch(
        *,
        db: AskWorkbenchDB | None = None,
        suite_id: str | None = None,
        job_id: str | None = None,
        on_case_complete: Any = None,
        on_progress: Any = None,
        on_turn_event: Any = None,
        **kwargs: Any,
    ) -> list[dict[str, Any]]:
        # Finish C1 first
        c1_rec = {
            "id": "C1",
            "eval_review": {"status": "PASS", "score": 1.0, "notes": "OK"},
            "turns": [
                {
                    "turn": 1,
                    "question": "Q1?",
                    "expected": "A1",
                    "raw_response": {"text": "A1", "sources": []},
                    "eval_review": {"status": "PASS", "score": 1.0, "notes": "OK"},
                }
            ],
        }
        if db and suite_id and job_id:
            db.record_case_result(suite_id=suite_id, case_id="C1", record=c1_rec, job_id=job_id, run_index=1)
        on_case_complete(1, c1_rec)

        # Start C2 and pause mid-stream so a fresh subscriber reconnects
        on_progress(
            {
                "case_id": "C2",
                "run_index": 1,
                "total_runs": 1,
                "case_index": 1,
                "total_cases": 2,
                "stage": "running_turn",
                "current_turn": 1,
                "total_turns": 1,
            }
        )
        on_turn_event(
            {
                "type": "turn_started",
                "case_id": "C2",
                "run_index": 1,
                "turn": 1,
                "total_turns": 1,
                "question": "Q2?",
                "expected": "A2",
            }
        )
        on_turn_event({"type": "turn_delta", "case_id": "C2", "run_index": 1, "turn": 1, "text": "Partial "})
        on_turn_event({"type": "turn_delta", "case_id": "C2", "run_index": 1, "turn": 1, "text": "answer"})
        on_turn_event(
            {
                "type": "turn_tool_event",
                "case_id": "C2",
                "run_index": 1,
                "turn": 1,
                "event": {"type": "tool_call", "name": "search", "args": {}},
            }
        )
        on_turn_event({"type": "turn_sources", "case_id": "C2", "run_index": 1, "turn": 1, "sources": ["doc.pdf"]})
        mid_run_reached.set()

        await resume_run.wait()

        on_turn_event({"type": "turn_delta", "case_id": "C2", "run_index": 1, "turn": 1, "text": "!"})
        c2_turn = {
            "turn": 1,
            "question": "Q2?",
            "expected": "A2",
            "raw_response": {
                "text": "Partial answer!",
                "sources": ["doc.pdf"],
                "tool_events": [{"type": "tool_call", "name": "search", "args": {}}],
            },
            "eval_review": {"status": "PASS", "score": 1.0, "notes": "Great"},
        }
        on_turn_event(
            {
                "type": "turn_completed",
                "case_id": "C2",
                "run_index": 1,
                "turn": 1,
                "turn_record": c2_turn,
            }
        )
        c2_rec = {
            "id": "C2",
            "eval_review": {"status": "PASS", "score": 1.0, "notes": "Great"},
            "turns": [c2_turn],
        }
        if db and suite_id and job_id:
            db.record_case_result(suite_id=suite_id, case_id="C2", record=c2_rec, job_id=job_id, run_index=1)
        on_case_complete(1, c2_rec)
        return [c1_rec, c2_rec]

    monkeypatch.setattr(eval_runner, "run_eval_batch", fake_run_eval_batch)

    job = await service.start_run_job(proj, EvalRunRequest(suite_id=suite["id"]))
    await mid_run_reached.wait()

    # Check live overlay in REST case detail while C2 is mid-turn
    detail_resp = service.get_case_detail(proj, "C2", "dev", suite_id=suite["id"], job_id=job.job_id)
    case_detail = detail_resp["case"]
    assert len(case_detail["iterations"]) == 1
    it1 = case_detail["iterations"][0]
    assert it1["live_stage"] == "running_turn"
    assert it1["turns"][0]["streaming"] is True
    assert it1["turns"][0]["raw_response"]["text"] == "Partial answer"
    assert it1["turns"][0]["raw_response"]["sources"] == ["doc.pdf"]

    # Now connect a fresh SSE subscriber mid-run (simulating page reload / reconnect)
    replayed_events: list[dict[str, Any]] = []

    async def _reconnect_stream() -> None:
        async for ev in service.stream_job(job.job_id):
            replayed_events.append(ev)
            if ev["type"] == "snapshot":
                resume_run.set()

    await _reconnect_stream()

    snapshot_ev = replayed_events[0]
    assert snapshot_ev["type"] == "snapshot"
    assert snapshot_ev["completed_iterations"] == 1
    assert len(snapshot_ev["case_results"]) == 1
    assert snapshot_ev["case_results"][0]["case_id"] == "C1"
    assert len(snapshot_ev["active_cases"]) == 1
    assert snapshot_ev["active_cases"][0]["case_id"] == "C2"
    assert len(snapshot_ev["live_turns"]) == 1
    assert snapshot_ev["live_turns"][0]["text"] == "Partial answer"

    # Reconstruct C2 turn 1 text starting from snapshot state + subsequent turn_deltas
    text_buf = str(snapshot_ev["live_turns"][0]["text"])
    for ev in replayed_events[1:]:
        if ev["type"] == "turn_delta" and ev["case_id"] == "C2":
            off = int(ev["offset"])
            text_buf = text_buf[:off] + str(ev["delta"])
    assert text_buf == "Partial answer!"
    assert replayed_events[-1]["type"] == "done"
    assert replayed_events[-1]["status"] == "completed"


@pytest.mark.asyncio
async def test_run_eval_batch_overlapping_per_turn_review_and_adk_final_hold(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    db = AskWorkbenchDB(tmp_path / "workbench.db")
    created = db.create_project("OverlapProj", {"dev": str(tmp_path)}, project_id="proj-overlap")
    suite = db.upsert_suite(
        created["id"],
        "dev",
        "Overlap Suite",
        config={
            "endpoint": "https://agent.invalid/adk",
            "request": {"format": "adk-reasoning-engine", "create_session": True},
        },
        is_default=True,
    )
    db.upsert_cases(
        suite["id"],
        [
            {
                "id": "C-MULTI",
                "turns": [
                    {"question": "Turn 1?", "expected_answer": "Ans 1"},
                    {"question": "Turn 2?", "expected_answer": "Ans 2"},
                ],
            }
        ],
        replace_all=True,
    )

    turn1_judge_started = asyncio.Event()
    turn2_judge_saw_session_summary = False
    timeline: list[str] = []

    async def fake_build_auth(*args: Any, **kwargs: Any) -> dict[str, str]:
        return {}

    async def fake_get_judge_client(*args: Any, **kwargs: Any) -> object:
        return object()

    async def fake_create_session(*args: Any, **kwargs: Any) -> str:
        timeline.append("create_session")
        return "sess-123"

    async def fake_get_session(*args: Any, **kwargs: Any) -> dict[str, Any]:
        timeline.append("get_session")
        return {"state": {"exported_presentations": [{"filename": "deck.pptx", "verification_receipt": {"ok": True}}]}}

    async def fake_delete_session(*args: Any, **kwargs: Any) -> None:
        timeline.append("delete_session")

    async def fake_execute_turn(
        *,
        question: str,
        **kwargs: Any,
    ) -> dict[str, Any]:
        if question == "Turn 1?":
            timeline.append("exec_turn_1")
            return {"raw_response": {"text": "Ans 1", "sources": []}}
        timeline.append("exec_turn_2_start")
        # Wait to prove Turn 1 judge starts while Turn 2 is executing!
        await asyncio.wait_for(turn1_judge_started.wait(), timeout=2.0)
        timeline.append("exec_turn_2_end")
        return {"raw_response": {"text": "Ans 2", "sources": []}}

    async def fake_evaluate_turn_result(
        *,
        record: dict[str, Any],
        **kwargs: Any,
    ) -> dict[str, Any]:
        nonlocal turn2_judge_saw_session_summary
        t_num = int(record.get("turn") or 0)
        timeline.append(f"judge_start_t{t_num}")
        if t_num == 1:
            turn1_judge_started.set()
            await asyncio.sleep(0.02)
            timeline.append("judge_end_t1")
            return {"status": "PASS", "score": 1.0, "notes": "T1 good"}
        turn2_judge_saw_session_summary = bool(
            (record.get("raw_response") or {}).get("session_state_summary")
        )
        timeline.append("judge_end_t2")
        return {"status": "PASS", "score": 1.0, "notes": "T2 good with receipt"}

    monkeypatch.setattr(eval_runner, "_build_auth_headers_async", fake_build_auth)
    monkeypatch.setattr(eval_runner, "_get_judge_client_async", fake_get_judge_client)
    monkeypatch.setattr(eval_runner, "_create_adk_session", fake_create_session)
    monkeypatch.setattr(eval_runner, "_get_adk_session", fake_get_session)
    monkeypatch.setattr(eval_runner, "_delete_adk_session", fake_delete_session)
    monkeypatch.setattr(eval_runner, "execute_turn", fake_execute_turn)
    monkeypatch.setattr(eval_runner, "evaluate_turn_result", fake_evaluate_turn_result)

    progress_events: list[dict[str, Any]] = []
    turn_events: list[dict[str, Any]] = []

    results = await eval_runner.run_eval_batch(
        config={
            "endpoint": "https://agent.invalid/adk",
            "request": {"format": "adk-reasoning-engine", "create_session": True},
        },
        evaluate=True,
        db=db,
        suite_id=suite["id"],
        fixtures_dir=tmp_path / "fixtures",
        artifacts_dir=tmp_path / "artifacts",
        on_progress=progress_events.append,
        on_turn_event=turn_events.append,
    )

    assert len(results) == 1
    assert results[0]["eval_review"]["status"] == "PASS"
    assert turn2_judge_saw_session_summary is True

    # Verify overlapping timing: judge_start_t1 occurred before exec_turn_2_end,
    # while judge_start_t2 waited until after get_session.
    assert timeline.index("judge_start_t1") < timeline.index("exec_turn_2_end")
    assert timeline.index("get_session") < timeline.index("judge_start_t2")

    stages = [ev["stage"] for ev in progress_events]
    assert stages == [
        "started",
        "creating_session",
        "running_turn",
        "running_turn",
        "inspecting_artifacts",
        "judging",
    ]

    t1_comp = next(
        ev for ev in turn_events if ev["type"] == "turn_completed" and ev["turn"] == 1
    )
    t2_comp = next(
        ev for ev in turn_events if ev["type"] == "turn_completed" and ev["turn"] == 2
    )
    assert t1_comp["reviewing"] is True
    assert t2_comp["reviewing"] is False

    ev_pairs = [(ev["type"], ev.get("turn")) for ev in turn_events]
    assert ("turn_review_started", 2) in ev_pairs
    assert ("turn_reviewed", 1) in ev_pairs
    assert ("turn_reviewed", 2) in ev_pairs


@pytest.mark.asyncio
async def test_eval_service_streams_turn_review_events_and_reconnect_snapshot(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    proj, service = _setup_env(tmp_path, project_id="proj-review-sse")
    db = service.db
    suite = db.upsert_suite(
        proj.id,
        "dev",
        "Review SSE Suite",
        config={"endpoint": "https://agent.invalid/chat"},
        is_default=True,
    )
    db.upsert_cases(
        suite["id"],
        [{"id": "C-REV", "turns": [{"question": "Q1?", "expected_answer": "A1"}]}],
        replace_all=True,
    )

    mid_review_reached = asyncio.Event()
    finish_review = asyncio.Event()

    async def fake_run_eval_batch(
        *,
        db: AskWorkbenchDB | None = None,
        suite_id: str | None = None,
        job_id: str | None = None,
        on_case_complete: Any = None,
        on_progress: Any = None,
        on_turn_event: Any = None,
        **kwargs: Any,
    ) -> list[dict[str, Any]]:
        on_progress(
            {
                "case_id": "C-REV",
                "run_index": 1,
                "total_runs": 1,
                "case_index": 1,
                "total_cases": 1,
                "stage": "running_turn",
                "current_turn": 1,
                "total_turns": 1,
            }
        )
        on_turn_event(
            {
                "type": "turn_started",
                "case_id": "C-REV",
                "run_index": 1,
                "turn": 1,
                "total_turns": 1,
                "question": "Q1?",
                "expected": "A1",
            }
        )
        turn_rec = {
            "turn": 1,
            "question": "Q1?",
            "expected": "A1",
            "raw_response": {"text": "A1", "sources": []},
            "eval_review": {"status": "PENDING_REVIEW", "score": 0.0, "notes": ""},
        }
        on_turn_event(
            {
                "type": "turn_completed",
                "case_id": "C-REV",
                "run_index": 1,
                "turn": 1,
                "turn_record": turn_rec,
                "reviewing": False,
            }
        )
        on_progress(
            {
                "case_id": "C-REV",
                "run_index": 1,
                "total_runs": 1,
                "case_index": 1,
                "total_cases": 1,
                "stage": "judging",
                "current_turn": 1,
                "total_turns": 1,
            }
        )
        on_turn_event(
            {
                "type": "turn_review_started",
                "case_id": "C-REV",
                "run_index": 1,
                "turn": 1,
            }
        )
        mid_review_reached.set()
        await finish_review.wait()

        reviewed = {"status": "PASS", "score": 1.0, "notes": "Reviewed live"}
        on_turn_event(
            {
                "type": "turn_reviewed",
                "case_id": "C-REV",
                "run_index": 1,
                "turn": 1,
                "eval_review": reviewed,
            }
        )
        rec = {
            "id": "C-REV",
            "eval_review": reviewed,
            "turns": [{**turn_rec, "eval_review": reviewed}],
        }
        if db and suite_id and job_id:
            db.record_case_result(
                suite_id=suite_id, case_id="C-REV", record=rec, job_id=job_id, run_index=1
            )
        on_case_complete(1, rec)
        return [rec]

    monkeypatch.setattr(eval_runner, "run_eval_batch", fake_run_eval_batch)

    job = await service.start_run_job(proj, EvalRunRequest(suite_id=suite["id"]))
    await mid_review_reached.wait()

    # Check REST overlay while turn is reviewing
    detail = service.get_case_detail(proj, "C-REV", "dev", suite_id=suite["id"], job_id=job.job_id)
    it1 = detail["case"]["iterations"][0]
    assert it1["live_stage"] == "judging"
    assert it1["turns"][0]["reviewing"] is True

    received: list[dict[str, Any]] = []
    async for ev in service.stream_job(job.job_id):
        received.append(ev)
        if ev["type"] == "snapshot":
            assert ev["live_turns"][0]["reviewing"] is True
            finish_review.set()

    rev_ev = next(ev for ev in received if ev["type"] == "turn_reviewed")
    assert rev_ev["turn"] == 1
    assert rev_ev["eval_review"]["status"] == "PASS"


@pytest.mark.asyncio
async def test_run_eval_batch_cancels_in_flight_judge_tasks_on_cancellation(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    db = AskWorkbenchDB(tmp_path / "workbench.db")
    created = db.create_project("CancelProj", {"dev": str(tmp_path)}, project_id="proj-cancel")
    suite = db.upsert_suite(
        created["id"],
        "dev",
        "Cancel Suite",
        config={"endpoint": "https://agent.invalid/http"},
        is_default=True,
    )
    db.upsert_cases(
        suite["id"],
        [
            {
                "id": "C-CAN",
                "turns": [
                    {"question": "Q1?", "expected_answer": "A1"},
                    {"question": "Q2?", "expected_answer": "A2"},
                ],
            }
        ],
        replace_all=True,
    )

    judge_started = asyncio.Event()
    judge_cancelled = False

    async def fake_build_auth(*args: Any, **kwargs: Any) -> dict[str, str]:
        return {}

    async def fake_get_judge_client(*args: Any, **kwargs: Any) -> object:
        return object()

    async def fake_execute_turn(*, question: str, **kwargs: Any) -> dict[str, Any]:
        if question == "Q1?":
            return {"raw_response": {"text": "A1", "sources": []}}
        await judge_started.wait()
        await asyncio.sleep(10)
        return {"raw_response": {"text": "A2", "sources": []}}

    async def fake_evaluate_turn_result(**kwargs: Any) -> dict[str, Any]:
        nonlocal judge_cancelled
        judge_started.set()
        try:
            await asyncio.sleep(10)
        except asyncio.CancelledError:
            judge_cancelled = True
            raise
        return {"status": "PASS", "score": 1.0, "notes": ""}

    monkeypatch.setattr(eval_runner, "_build_auth_headers_async", fake_build_auth)
    monkeypatch.setattr(eval_runner, "_get_judge_client_async", fake_get_judge_client)
    monkeypatch.setattr(eval_runner, "execute_turn", fake_execute_turn)
    monkeypatch.setattr(eval_runner, "evaluate_turn_result", fake_evaluate_turn_result)

    task = asyncio.create_task(
        eval_runner.run_eval_batch(
            config={"endpoint": "https://agent.invalid/http"},
            evaluate=True,
            db=db,
            suite_id=suite["id"],
            fixtures_dir=tmp_path / "fixtures",
            artifacts_dir=tmp_path / "artifacts",
        )
    )
    await judge_started.wait()
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task

    assert judge_cancelled is True


@pytest.mark.asyncio
async def test_eval_service_overlays_live_progress_on_overview_and_query_cases_preserving_started_at(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    proj, service = _setup_env(tmp_path, project_id="proj-live-list")
    db = service.db
    suite = db.upsert_suite(
        proj.id,
        "dev",
        "List Live Overlay Suite",
        config={"endpoint": "https://agent.invalid/chat"},
        is_default=True,
    )
    db.upsert_cases(
        suite["id"],
        [
            {"id": "SCEN-01", "turns": [{"question": "Q1?", "expected_answer": "A1"}]},
            {"id": "SCEN-02", "turns": [{"question": "Q2?", "expected_answer": "A2"}, {"question": "Q2b?", "expected_answer": "A2b"}]},
        ],
        replace_all=True,
    )

    mid_run = asyncio.Event()
    finish_run = asyncio.Event()

    async def fake_run_eval_batch(
        *,
        db: AskWorkbenchDB | None = None,
        suite_id: str | None = None,
        job_id: str | None = None,
        on_case_complete: Any = None,
        on_progress: Any = None,
        on_turn_event: Any = None,
        **kwargs: Any,
    ) -> list[dict[str, Any]]:
        on_progress(
            {
                "case_id": "SCEN-02",
                "run_index": 1,
                "total_runs": 1,
                "case_index": 1,
                "total_cases": 2,
                "stage": "started",
                "current_turn": 0,
                "total_turns": 2,
                "started_at": 1234.5,
            }
        )
        # Subsequent stage update intentionally omits started_at
        on_progress(
            {
                "case_id": "SCEN-02",
                "run_index": 1,
                "total_runs": 1,
                "case_index": 1,
                "total_cases": 2,
                "stage": "running_turn",
                "current_turn": 2,
                "total_turns": 2,
            }
        )
        on_turn_event(
            {
                "type": "turn_started",
                "case_id": "SCEN-02",
                "run_index": 1,
                "turn": 2,
                "total_turns": 2,
                "question": "Q2b?",
            }
        )
        mid_run.set()
        await finish_run.wait()

        rec2 = {
            "id": "SCEN-02",
            "eval_review": {"status": "PASS", "score": 1.0, "notes": "Done"},
            "turns": [],
        }
        if db and suite_id and job_id:
            db.record_case_result(suite_id=suite_id, case_id="SCEN-02", record=rec2, job_id=job_id, run_index=1)
        on_case_complete(1, rec2)
        return [rec2]

    monkeypatch.setattr(eval_runner, "run_eval_batch", fake_run_eval_batch)

    job = await service.start_run_job(proj, EvalRunRequest(suite_id=suite["id"]))
    await mid_run.wait()

    # Case detail iteration must retain initial started_at=1234.5
    detail = service.get_case_detail(proj, "SCEN-02", "dev", suite_id=suite["id"], job_id=job.job_id)
    it1 = detail["case"]["iterations"][0]
    assert it1["live_stage"] == "running_turn"
    assert it1["started_at"] == 1234.5

    # get_overview & query_cases for this live job_id must include live_progress on SCEN-02 and not on SCEN-01
    overview = service.get_overview(proj, "dev", suite_id=suite["id"], job_id=job.job_id)
    ov_by_id = {c["id"]: c for c in overview["cases"]}
    assert ov_by_id["SCEN-02"]["live_progress"]["stage"] == "running_turn"
    assert ov_by_id["SCEN-02"]["live_progress"]["current_turn"] == 2
    assert ov_by_id["SCEN-02"]["live_progress"]["started_at"] == 1234.5
    assert ov_by_id["SCEN-01"].get("live_progress") is None

    queried = service.query_cases(proj, "dev", suite_id=suite["id"], job_id=job.job_id)
    q_by_id = {c["id"]: c for c in queried["cases"]}
    assert q_by_id["SCEN-02"]["live_progress"]["stage"] == "running_turn"
    assert q_by_id["SCEN-01"].get("live_progress") is None

    finish_run.set()
    if job._task is not None:
        await job._task

    after_q = service.query_cases(proj, "dev", suite_id=suite["id"], job_id=job.job_id)
    after_by_id = {c["id"]: c for c in after_q["cases"]}
    assert after_by_id["SCEN-02"].get("live_progress") is None


@pytest.mark.asyncio
async def test_iter_eval_job_sse_chunks_emits_keepalive_and_forwards_done() -> None:
    from ask_workbench.main import iter_eval_job_sse_chunks

    class _FakeEvalService:
        async def stream_job(self, job_id: str):
            yield {"type": "snapshot", "job_id": job_id}
            await asyncio.sleep(0.08)
            yield {"type": "done", "status": "completed", "exit_code": 0}

    chunks: list[str] = []
    async for chunk in iter_eval_job_sse_chunks(
        _FakeEvalService(),  # type: ignore[arg-type]
        "eval_ka",
        keepalive_interval=0.02,
    ):
        chunks.append(chunk)

    assert any('"type": "snapshot"' in c for c in chunks)
    assert any(c == ": keepalive\n\n" for c in chunks)
    assert any('"type": "done"' in c for c in chunks)


