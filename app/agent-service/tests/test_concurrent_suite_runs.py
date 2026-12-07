from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any

import pytest

from ask_workbench import eval_runner
from ask_workbench.ask_workbench_db import AskWorkbenchDB
from ask_workbench.eval_service import EvalRunRequest, EvalService
from ask_workbench.workspaces import ProjectEntry


def _setup_env(tmp_path: Path, project_id: str = "proj-conc") -> tuple[ProjectEntry, EvalService]:
    repo = tmp_path / "repo"
    repo.mkdir(parents=True, exist_ok=True)
    db = AskWorkbenchDB(tmp_path / "workbench.db")
    created = db.create_project("ConcurrentProject", {"dev": str(repo)}, project_id=project_id)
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


@pytest.mark.asyncio
async def test_concurrent_same_suite_runs_and_triggered_by(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    proj, service = _setup_env(tmp_path)
    db = service.db
    suite = db.upsert_suite(
        proj.id,
        "dev",
        "Concurrent Suite",
        config={"endpoint": "https://agent.invalid/chat"},
        is_default=True,
    )
    db.upsert_cases(
        suite["id"],
        [
            {"id": "C1", "turns": [{"question": "Q1", "expected_answer": "A1"}]},
            {"id": "C2", "turns": [{"question": "Q2", "expected_answer": "A2"}]},
        ],
        replace_all=True,
    )

    gate_a = asyncio.Event()
    gate_b = asyncio.Event()

    async def fake_run_eval_batch(
        *,
        db: AskWorkbenchDB | None = None,
        suite_id: str | None = None,
        job_id: str | None = None,
        filter_id: str | None = None,
        on_case_complete: Any = None,
        **kwargs: Any,
    ) -> list[dict[str, Any]]:
        if filter_id == "C1":
            await gate_a.wait()
            rec = {"id": "C1", "eval_review": {"status": "PASS", "score": 1.0, "notes": "A"}, "turns": []}
        else:
            await gate_b.wait()
            rec = {"id": "C2", "eval_review": {"status": "FAIL", "score": 0.0, "notes": "B"}, "turns": []}
        if db and suite_id and job_id:
            db.record_case_result(
                suite_id=suite_id,
                case_id=rec["id"],
                record=rec,
                job_id=job_id,
                run_index=1,
            )
        if on_case_complete:
            on_case_complete(1, rec)
        return [rec]

    monkeypatch.setattr(eval_runner, "run_eval_batch", fake_run_eval_batch)

    job_a = await service.start_run_job(
        proj,
        EvalRunRequest(suite_id=suite["id"], case_ids="C1", triggered_by="Alice"),
    )
    job_b = await service.start_run_job(
        proj,
        EvalRunRequest(suite_id=suite["id"], case_ids="C2", triggered_by="Bob"),
    )

    assert job_a.job_id != job_b.job_id
    overview = service.get_overview(proj, "dev", suite_id=suite["id"])
    assert "active_job_id" not in overview
    assert "active_job" not in overview
    active_ids = {j["job_id"]: j for j in overview["active_jobs"]}
    assert set(active_ids.keys()) == {job_a.job_id, job_b.job_id}
    assert active_ids[job_a.job_id]["triggered_by"] == "Alice"
    assert active_ids[job_b.job_id]["triggered_by"] == "Bob"

    events_a: list[dict[str, Any]] = []
    events_b: list[dict[str, Any]] = []

    async def _consume(jid: str, out: list[dict[str, Any]], gate: asyncio.Event) -> None:
        async for ev in service.stream_job(jid):
            if ev["type"] == "snapshot":
                gate.set()
            out.append(ev)

    await asyncio.gather(
        _consume(job_a.job_id, events_a, gate_a),
        _consume(job_b.job_id, events_b, gate_b),
    )

    assert events_a[0]["triggered_by"] == "Alice"
    assert events_b[0]["triggered_by"] == "Bob"
    assert [ev["case_id"] for ev in events_a if ev["type"] == "case_result"] == ["C1"]
    assert [ev["case_id"] for ev in events_b if ev["type"] == "case_result"] == ["C2"]

    overview_after = service.get_overview(proj, "dev", suite_id=suite["id"])
    assert overview_after["active_jobs"] == []
    runs_by_id = {r["job_id"]: r for r in overview_after["runs"]}
    assert runs_by_id[job_a.job_id]["triggered_by"] == "Alice"
    assert runs_by_id[job_b.job_id]["triggered_by"] == "Bob"

    # Latest results merged C1 from job_a and C2 from job_b
    cases_by_id = {c["id"]: c for c in overview_after["cases"]}
    assert cases_by_id["C1"]["status"] == "PASS"
    assert cases_by_id["C1"]["job_id"] == job_a.job_id
    assert cases_by_id["C2"]["status"] == "FAIL"
    assert cases_by_id["C2"]["job_id"] == job_b.job_id


@pytest.mark.asyncio
async def test_no_eval_preserves_evaluated_latest_results_and_updates_pending(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    proj, service = _setup_env(tmp_path)
    db = service.db
    suite = db.upsert_suite(
        proj.id,
        "dev",
        "NoEval Suite",
        config={"endpoint": "https://agent.invalid/chat"},
        is_default=True,
    )
    db.upsert_cases(
        suite["id"],
        [
            {"id": "C1", "turns": [{"question": "Q1", "expected_answer": "A1"}]},
            {"id": "C2", "turns": [{"question": "Q2", "expected_answer": "A2"}]},
        ],
        replace_all=True,
    )

    # Prior evaluated job set C1=PASS in eval_latest_results; C2 remains un-evaluated
    db.create_run(
        job_id="job_eval",
        project_id=proj.id,
        env="dev",
        suite_id=suite["id"],
        endpoint="https://agent.invalid/chat",
    )
    db.record_case_result(
        suite_id=suite["id"],
        case_id="C1",
        record={
            "id": "C1",
            "eval_review": {"status": "PASS", "score": 1.0, "notes": "Verified pass"},
            "turns": [{"turn": 1, "question": "Q1", "raw_response": {"text": "Answer 1"}}],
        },
        job_id="job_eval",
        run_index=1,
    )
    db.finish_run("job_eval", status="completed", exit_code=0)

    async def fake_execute_turn(*args: Any, **kwargs: Any) -> dict[str, Any]:
        return {"raw_response": {"text": "Raw no-eval output", "sources": []}}

    monkeypatch.setattr(eval_runner, "execute_turn", fake_execute_turn)

    res = await service.run_and_collect(
        proj,
        EvalRunRequest(suite_id=suite["id"], no_eval=True),
    )
    no_eval_job = res["job_id"]

    # Run snapshot for no_eval_job shows PENDING_REVIEW for both
    job_cases = {c["id"]: c for c in db.query_cases(suite["id"], job_id=no_eval_job)["cases"]}
    assert job_cases["C1"]["status"] == "PENDING"
    assert job_cases["C2"]["status"] == "PENDING"

    # Latest results MUST preserve C1's evaluated PASS from job_eval, while inserting C2's raw output
    latest_c1 = db.get_case_detail(suite["id"], "C1")
    assert latest_c1["eval_review"]["status"] == "PASS"
    assert latest_c1["job_id"] == "job_eval"
    assert latest_c1["turns"][0]["raw_response"]["text"] == "Answer 1"

    latest_c2 = db.get_case_detail(suite["id"], "C2")
    assert latest_c2["job_id"] == no_eval_job
    assert latest_c2["turns"][0]["raw_response"]["text"] == "Raw no-eval output"


@pytest.mark.asyncio
async def test_source_job_id_replays_from_selected_job_and_scopes_adk_user_id(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    proj, service = _setup_env(tmp_path)
    db = service.db
    suite = db.upsert_suite(
        proj.id,
        "dev",
        "Replay Suite",
        config={
            "endpoint": "https://agent.invalid/chat",
            "request": {"format": "adk-reasoning-engine", "use_adk_session": True},
        },
        is_default=True,
    )
    db.upsert_cases(
        suite["id"],
        [
            {
                "id": "C1",
                "turns": [
                    {"question": "Turn1 Q", "expected_answer": "Turn1 A"},
                    {"question": "Turn2 Q", "expected_answer": "Turn2 A"},
                ],
            }
        ],
        replace_all=True,
    )

    # Job A wrote Turn 1 = "From Job A", then Job B overwrote Latest with "From Job B"
    db.create_run(
        job_id="job_a",
        project_id=proj.id,
        env="dev",
        suite_id=suite["id"],
        endpoint="https://agent.invalid/chat",
    )
    db.record_case_result(
        suite_id=suite["id"],
        case_id="C1",
        record={
            "id": "C1",
            "eval_review": {"status": "PASS", "score": 1.0, "notes": "A"},
            "turns": [{"turn": 1, "question": "Turn1 Q", "raw_response": {"text": "From Job A"}}],
        },
        job_id="job_a",
        run_index=1,
    )
    db.finish_run("job_a", status="completed", exit_code=0)

    db.create_run(
        job_id="job_b",
        project_id=proj.id,
        env="dev",
        suite_id=suite["id"],
        endpoint="https://agent.invalid/chat",
    )
    db.record_case_result(
        suite_id=suite["id"],
        case_id="C1",
        record={
            "id": "C1",
            "eval_review": {"status": "FAIL", "score": 0.0, "notes": "B"},
            "turns": [{"turn": 1, "question": "Turn1 Q", "raw_response": {"text": "From Job B"}}],
        },
        job_id="job_b",
        run_index=1,
    )
    db.finish_run("job_b", status="completed", exit_code=0)

    captured_user_ids: list[str] = []
    captured_histories: list[list[dict[str, str]]] = []

    async def fake_create_session(client: Any, *, user_id: str, **kwargs: Any) -> str:
        captured_user_ids.append(user_id)
        return f"sess_{user_id}"

    async def fake_execute_turn(
        *,
        history_turns: list[dict[str, str]],
        **kwargs: Any,
    ) -> dict[str, Any]:
        captured_histories.append(list(history_turns))
        return {"raw_response": {"text": "Turn 2 reply", "sources": []}}

    monkeypatch.setattr(eval_runner, "_create_adk_session", fake_create_session)
    monkeypatch.setattr(eval_runner, "execute_turn", fake_execute_turn)

    cmd, _, _ = service.build_run_command(
        proj,
        EvalRunRequest(suite_id=suite["id"], case_ids="C1", turn=2, source_job_id="job_a"),
        job_id="job_cli_check",
    )
    assert "--source-job-id" in cmd
    assert cmd[cmd.index("--source-job-id") + 1] == "job_a"

    res = await service.run_and_collect(
        proj,
        EvalRunRequest(
            suite_id=suite["id"],
            case_ids="C1",
            turn=2,
            no_eval=True,
            source_job_id="job_a",
        ),
    )
    replay_job_id = res["job_id"]
    assert captured_histories == [[{"question": "Turn1 Q", "answer": "From Job A"}]]
    assert captured_user_ids == [f"ask-eval-{replay_job_id}-C1-r1"]
