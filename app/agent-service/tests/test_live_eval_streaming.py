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
            "eval_review": {"status": "PASS", "score": 1.0, "comment": "Exact match"},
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
            "eval_review": {"status": "PASS", "score": 1.0, "comment": "Exact match"},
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
    assert overview_during["active_job_id"] == job.job_id
    assert overview_during["active_job"] is not None
    assert overview_during["active_job"]["total_cases"] == 1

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
    assert overview_after["active_job_id"] is None
    assert overview_after["active_job"] is None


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
            "eval_review": {"status": "PASS", "score": 1.0, "comment": "OK"},
            "turns": [
                {
                    "turn": 1,
                    "question": "Q1?",
                    "expected": "A1",
                    "raw_response": {"text": "A1", "sources": []},
                    "eval_review": {"status": "PASS", "score": 1.0, "comment": "OK"},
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
            "eval_review": {"status": "PASS", "score": 1.0, "comment": "Great"},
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
            "eval_review": {"status": "PASS", "score": 1.0, "comment": "Great"},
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
