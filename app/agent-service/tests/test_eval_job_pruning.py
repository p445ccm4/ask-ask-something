from __future__ import annotations

import asyncio
from pathlib import Path

from ask_workbench.ask_workbench_db import AskWorkbenchDB
from ask_workbench.uat_service import EvalRunRequest, EvalService
from ask_workbench.workspaces import ProjectRegistry


def _setup_service(tmp_path: Path):
    repo = tmp_path / "repo"
    repo.mkdir()
    scripts_dir = tmp_path / "scripts"
    scripts_dir.mkdir()
    (scripts_dir / "run_uat_batch.py").write_text(
        'import sys\nprint("job log line", flush=True)\n',
        encoding="utf-8",
    )
    (scripts_dir / "xlsx_to_uat.py").write_text("", encoding="utf-8")

    db = AskWorkbenchDB(tmp_path / "wb.db")
    reg = ProjectRegistry(db, seed_defaults=False)
    proj = reg.add_project(name="EvalBot", environments={"dev": str(repo)})
    suite = db.upsert_suite(
        proj.id,
        "dev",
        "Default Suite",
        config={"endpoint": "https://example.invalid/chat"},
    )
    db.upsert_cases(
        suite["id"],
        [{"id": "C1", "turns": [{"question": "Hi", "expected_answer": "Hello"}]}],
    )
    svc = EvalService(
        db,
        scripts_dir=scripts_dir,
        templates_dir=tmp_path / "templates",
        exports_dir=tmp_path / "exports",
    )
    return svc, proj, suite


async def test_eval_service_prunes_finished_jobs_and_preserves_sqlite_logs(
    tmp_path: Path,
) -> None:
    svc, proj, suite = _setup_service(tmp_path)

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
) -> None:
    svc, proj, suite = _setup_service(tmp_path)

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
