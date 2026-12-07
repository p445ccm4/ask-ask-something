from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any

import pytest

from ask_workbench import eval_runner
from ask_workbench.ask_workbench_db import AskWorkbenchDB
from ask_workbench.eval_service import EvalRunRequest, EvalService
from ask_workbench.workspaces import ProjectRegistry


def _setup_service(tmp_path: Path):
    repo = tmp_path / "repo"
    repo.mkdir()

    db = AskWorkbenchDB(tmp_path / "wb.db")
    reg = ProjectRegistry(db, seed_defaults=False)
    proj = reg.add_project(name="EvalBot", environments={"dev": str(repo)})
    suite = db.upsert_suite(
        proj.id,
        "dev",
        "Default Suite",
        config={"endpoint": "https://example.invalid/chat", "auth": {"mode": "none"}},
    )
    db.upsert_cases(
        suite["id"],
        [{"id": "C1", "turns": [{"question": "Hi", "expected_answer": "Hello"}]}],
    )
    svc = EvalService(
        db,
        templates_dir=tmp_path / "templates",
        exports_dir=tmp_path / "exports",
    )
    return svc, proj, suite


async def test_eval_service_prunes_finished_jobs_and_preserves_sqlite_logs(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    svc, proj, suite = _setup_service(tmp_path)

    async def _fake_run_eval_batch(**kwargs: Any) -> list[dict[str, Any]]:
        cb = kwargs.get("log_callback")
        if cb:
            cb("job log line")
        return []

    monkeypatch.setattr(eval_runner, "run_eval_batch", _fake_run_eval_batch)

    job_ids: list[str] = []
    for _ in range(12):
        job = await svc.start_run_job(
            proj,
            EvalRunRequest(suite_id=suite["id"], env="dev"),
        )
        events = [ev async for ev in svc.stream_job(job.job_id)]
        assert any(ev.get("type") == "done" for ev in events)
        job_ids.append(job.job_id)

    assert len(svc._jobs) <= 10

    # Evicted oldest job must still resolve logs cleanly from SQLite.
    oldest_id = job_ids[0]
    assert oldest_id not in svc._jobs
    oldest_logs = svc.get_run_logs(oldest_id)
    assert oldest_logs["lines"] == ["job log line"]


async def test_eval_service_does_not_evict_finished_job_with_active_subscriber(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    svc, proj, suite = _setup_service(tmp_path)

    async def _fake_run_eval_batch(**kwargs: Any) -> list[dict[str, Any]]:
        cb = kwargs.get("log_callback")
        if cb:
            cb("job log line")
        return []

    monkeypatch.setattr(eval_runner, "run_eval_batch", _fake_run_eval_batch)

    pinned_job = await svc.start_run_job(
        proj,
        EvalRunRequest(suite_id=suite["id"], env="dev"),
    )
    sub_queue: asyncio.Queue[dict[str, object]] = asyncio.Queue()
    pinned_job._subscribers.add(sub_queue)
    try:
        while pinned_job.status == "running":
            await asyncio.sleep(0.01)

        for _ in range(12):
            job = await svc.start_run_job(
                proj,
                EvalRunRequest(suite_id=suite["id"], env="dev"),
            )
            _ = [ev async for ev in svc.stream_job(job.job_id)]

        assert pinned_job.job_id in svc._jobs
    finally:
        pinned_job._subscribers.discard(sub_queue)


async def test_eval_service_allows_overlapping_runs_and_supports_cancel(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    svc, proj, suite = _setup_service(tmp_path)
    started = asyncio.Event()
    release_second = asyncio.Event()
    call_count = 0

    async def _slow_run_eval_batch(**kwargs: Any) -> list[dict[str, Any]]:
        nonlocal call_count
        call_count += 1
        idx = call_count
        cb = kwargs.get("log_callback")
        if cb:
            cb("running batch...")
        started.set()
        if idx == 1:
            await asyncio.Future()
        else:
            await release_second.wait()
        return []

    monkeypatch.setattr(eval_runner, "run_eval_batch", _slow_run_eval_batch)

    job1 = await svc.start_run_job(
        proj,
        EvalRunRequest(suite_id=suite["id"], env="dev", runs=7),
    )
    await started.wait()

    # Starting a second overlapping run on the same suite is now allowed
    job2 = await svc.start_run_job(
        proj,
        EvalRunRequest(suite_id=suite["id"], env="dev", runs=3),
    )
    assert job2.job_id != job1.job_id
    overview = svc.get_overview(proj, "dev", suite_id=suite["id"])
    assert {j["job_id"] for j in overview["active_jobs"]} == {job1.job_id, job2.job_id}

    cancel_res = svc.cancel_job(job1.job_id)
    assert cancel_res["ok"] is True

    events1 = [ev async for ev in svc.stream_job(job1.job_id)]
    done_ev1 = next(ev for ev in events1 if ev.get("type") == "done")
    assert done_ev1["status"] == "cancelled"
    assert job1.status == "cancelled"

    release_second.set()
    events2 = [ev async for ev in svc.stream_job(job2.job_id)]
    done_ev2 = next(ev for ev in events2 if ev.get("type") == "done")
    assert done_ev2["status"] == "completed"
    assert job2.status == "completed"

