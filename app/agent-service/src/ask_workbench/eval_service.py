from __future__ import annotations

import asyncio
import json
from pathlib import Path
import re
import subprocess
import time
from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from typing import Any
from uuid import uuid4

from pydantic import BaseModel, Field

from . import eval_runner, xlsx_codec
from .ask_workbench_db import (
    VALID_ENVS,
    AskWorkbenchDB,
    EnvName,
    aggregate_case_iterations,
    compute_run_summary_from_rows,
    infer_mime_type,
    merge_env_endpoint_into_config,
    merge_expected_fields,
    normalize_attachments,
    normalize_eval_review,
    parse_case_ids_filter,
    parse_case_ids_list,
    resolve_case_ids_filter,
    serialize_case_ids_filter,
    slugify_id,
)
from .config import get_settings
from .workspaces import ProjectEntry, WorkspaceEntry


def _as_project(project_or_ws: ProjectEntry | WorkspaceEntry) -> ProjectEntry:
    if isinstance(project_or_ws, ProjectEntry):
        return project_or_ws
    return project_or_ws.to_project_entry()


def _read_git_sha(repo_path: Path) -> str:
    if not repo_path.is_dir():
        return ""
    try:
        res = subprocess.run(
            ["git", "rev-parse", "--short", "HEAD"],
            cwd=str(repo_path),
            capture_output=True,
            text=True,
            check=True,
            timeout=3,
        )
        return res.stdout.strip()
    except Exception:
        return ""


class EvalRunRequest(BaseModel):
    suite_id: str | None = None
    name: str = ""
    case_ids: str | list[str] = ""
    turn: int | None = None
    runs: int = Field(default=1, ge=1, le=1000)
    limit: int | None = None
    no_eval: bool = False
    concurrency: int | None = None
    source_job_id: str | None = None
    triggered_by: str = ""
    env: EnvName | None = None
    repo: EnvName | None = None


UatRunRequest = EvalRunRequest


class UpdateCaseTurnsRequest(BaseModel):
    turns: list[dict[str, Any]] | None = None
    tags: list[str] | None = None
    env: EnvName | None = None


class PlaygroundChatRequest(BaseModel):
    question: str = ""
    history: list[dict[str, str]] = Field(default_factory=list)
    attachments: list[dict[str, Any]] = Field(default_factory=list)
    session_id: str | None = None
    user_id: str | None = None
    env: EnvName | None = None


class PlaygroundSessionDeleteRequest(BaseModel):
    session_id: str
    user_id: str | None = None
    env: EnvName | None = None


class PlaygroundJudgeRequest(BaseModel):
    turns: list[dict[str, Any]] = Field(default_factory=list)
    case_id: str = "PLAYGROUND"
    env: EnvName | None = None


class PlaygroundPromoteRequest(BaseModel):
    case_id: str
    turns: list[dict[str, Any]] = Field(default_factory=list)
    eval_review: dict[str, Any] | None = None
    tags: list[str] = Field(default_factory=list)
    overwrite: bool = False
    name: str = ""
    triggered_by: str = ""
    env: EnvName | None = None


class EvalSummaryStats(BaseModel):
    job_id: str | None = None
    total_cases: int = 0
    archived_cases: int = 0
    evaluated_cases: int = 0
    pass_count: int = 0
    partial_count: int = 0
    fail_count: int = 0
    flaky_count: int = 0
    total_score: float = 0.0
    score_pct: float = 0.0
    mean_score_pct: float = 0.0
    stddev_score_pct: float = 0.0
    pass_at_k_count: int = 0
    pass_at_k_pct: float = 0.0
    pass_all_k_count: int = 0
    pass_all_k_pct: float = 0.0
    runs_requested: int = 1
    per_run: list[dict[str, Any]] = Field(default_factory=list)
    failing_ids: list[str] = Field(default_factory=list)
    updated_at: float | None = None


UatSummaryStats = EvalSummaryStats


@dataclass
class EvalJob:
    job_id: str
    project_id: str
    env: EnvName
    suite_id: str
    command: list[str]
    name: str = ""
    run_number: int = 0
    runs_requested: int = 1
    case_ids_filter: str = ""
    triggered_by: str = ""
    total_cases: int = 0
    target_case_ids: list[str] = field(default_factory=list)
    case_order: dict[str, int] = field(default_factory=dict)
    status: str = "running"  # running, completed, failed, cancelled, interrupted
    exit_code: int | None = None
    started_at: float = field(default_factory=time.time)
    finished_at: float | None = None
    lines: list[str] = field(default_factory=list)
    active_cases: dict[tuple[str, int], dict[str, Any]] = field(default_factory=dict)
    live_turns: dict[tuple[str, int], dict[int, dict[str, Any]]] = field(default_factory=dict)
    _iter_reviews: dict[str, dict[int, dict[str, Any]]] = field(default_factory=dict, repr=False)
    completed_iterations: int = 0
    latest_summary: dict[str, Any] | None = None
    _subscribers: set[asyncio.Queue[dict[str, Any]]] = field(default_factory=set)
    _task: asyncio.Task[None] | None = field(default=None, repr=False)

    def publish(self, event: dict[str, Any]) -> None:
        for q in list(self._subscribers):
            q.put_nowait(event)

    def to_meta(self) -> dict[str, Any]:
        runs = max(1, int(self.runs_requested))
        return {
            "job_id": self.job_id,
            "env": self.env,
            "suite_id": self.suite_id,
            "name": self.name,
            "run_number": self.run_number,
            "status": self.status,
            "runs_requested": runs,
            "case_ids_filter": self.case_ids_filter,
            "triggered_by": self.triggered_by,
            "total_cases": self.total_cases,
            "total_iterations": self.total_cases * runs,
            "completed_iterations": self.completed_iterations,
            "started_at": self.started_at,
            "finished_at": self.finished_at,
            "active_cases_count": len(self.active_cases),
        }


UatJob = EvalJob


def compute_summary(results: list[dict[str, Any]]) -> EvalSummaryStats:
    pass_cnt = 0
    partial_cnt = 0
    fail_cnt = 0
    total_score = 0.0
    failing_ids: list[str] = []

    for item in results:
        rev = item.get("eval_review") or item.get("uat_review") or {}
        status = str(rev.get("status") or "").upper()
        score = float(rev.get("score") or 0.0)
        total_score += score
        if status == "PASS":
            pass_cnt += 1
        elif status == "PARTIAL":
            partial_cnt += 1
            failing_ids.append(str(item.get("id", "")))
        elif status == "FAIL":
            fail_cnt += 1
            failing_ids.append(str(item.get("id", "")))

    evaluated = len(results)
    pct = round((total_score / evaluated) * 100, 1) if evaluated else 0.0
    return EvalSummaryStats(
        total_cases=evaluated,
        evaluated_cases=evaluated,
        pass_count=pass_cnt,
        partial_count=partial_cnt,
        fail_count=fail_cnt,
        total_score=round(total_score, 2),
        score_pct=pct,
        mean_score_pct=pct,
        pass_at_k_count=pass_cnt,
        pass_at_k_pct=round((pass_cnt / evaluated) * 100, 1) if evaluated else 0.0,
        pass_all_k_count=pass_cnt,
        pass_all_k_pct=round((pass_cnt / evaluated) * 100, 1) if evaluated else 0.0,
        failing_ids=[fid for fid in failing_ids if fid],
    )


class EvalService:
    """SQLite-backed Eval Suite, Excel import/export, and in-process N-run batch service."""

    def __init__(
        self,
        db: AskWorkbenchDB | None = None,
        *,
        scripts_dir: Path | None = None,  # Deprecated, kept for backward compatibility
        templates_dir: Path | None = None,
        exports_dir: Path | None = None,
        fixtures_dir: Path | None = None,
        artifacts_dir: Path | None = None,
    ) -> None:
        cfg = get_settings()
        self._db = db or AskWorkbenchDB(cfg.workbench_db_file)
        self._scripts_dir = scripts_dir
        self._templates_dir = Path(templates_dir or cfg.templates_dir)
        self._exports_dir = Path(exports_dir or cfg.exports_dir)
        self._fixtures_dir = Path(fixtures_dir or cfg.eval_fixtures_dir)
        self._artifacts_dir = Path(artifacts_dir or cfg.eval_artifacts_dir)
        self._jobs: dict[str, EvalJob] = {}
        self._seeded_envs: set[tuple[str, str]] = set()

    @property
    def db(self) -> AskWorkbenchDB:
        return self._db

    @staticmethod
    def _resolve_env(proj: ProjectEntry, env: EnvName | str | None = None) -> EnvName:
        chosen = (env or proj.active_env).lower()
        if chosen not in VALID_ENVS:
            raise ValueError(
                f"Unsupported environment '{chosen}'. Expected one of {', '.join(VALID_ENVS)}."
            )
        if chosen not in proj.configured_envs:
            raise ValueError(
                f"No {chosen.upper()} environment is configured for project '{proj.name}'."
            )
        return chosen  # type: ignore[return-value]

    # ------------------------------------------------------------------
    # Read-only Legacy Import (never writes to target repo)
    # ------------------------------------------------------------------
    @staticmethod
    def _discover_legacy_paths(repo_path: Path) -> dict[str, Path]:
        uat_dir = repo_path / "scripts" / "uat"
        dev_dir = repo_path / "scripts" / "dev"

        base_dir = uat_dir
        if not (uat_dir / "uat_questions.json").is_file() and (
            (dev_dir / "uat_questions_full.json").is_file()
            or (dev_dir / "uat_questions.json").is_file()
            or (dev_dir / "uat_results.json").is_file()
        ):
            base_dir = dev_dir

        cfg_path = base_dir / "uat_config.json"
        if not cfg_path.is_file() and (uat_dir / "uat_config.json").is_file():
            cfg_path = uat_dir / "uat_config.json"

        q_path = base_dir / "uat_questions.json"
        if not q_path.is_file() and (base_dir / "uat_questions_full.json").is_file():
            q_path = base_dir / "uat_questions_full.json"

        rubric_path = base_dir / "judge_rubric.md"
        if not rubric_path.is_file() and (uat_dir / "judge_rubric.md").is_file():
            rubric_path = uat_dir / "judge_rubric.md"

        mapping_path = base_dir / "excel_mapping.json"
        if not mapping_path.is_file() and (uat_dir / "excel_mapping.json").is_file():
            mapping_path = uat_dir / "excel_mapping.json"

        results_path = base_dir / "results" / "uat_results.json"
        if not results_path.is_file() and (base_dir / "uat_results.json").is_file():
            results_path = base_dir / "uat_results.json"

        return {
            "base_dir": base_dir,
            "config": cfg_path,
            "questions": q_path,
            "rubric": rubric_path,
            "mapping": mapping_path,
            "results": results_path,
        }

    def import_legacy_from_repo(
        self,
        project_or_ws: ProjectEntry | WorkspaceEntry,
        env: EnvName | str | None = None,
        *,
        only_if_empty: bool = True,
    ) -> dict[str, Any]:
        proj = _as_project(project_or_ws)
        target_env = self._resolve_env(proj, env)
        existing_default: dict[str, Any] | None = None
        if only_if_empty:
            existing = self._db.list_suites(proj.id, target_env, limit=50, offset=0)
            if existing["total"] > 0:
                default_cand = next(
                    (s for s in existing["suites"] if s.get("slug") == "default"),
                    None,
                )
                if default_cand and not self._db.has_env_eval_activity(
                    default_cand["id"], target_env
                ):
                    existing_default = default_cand
                else:
                    return {"imported": False, "reason": "already_exists"}

        if not proj.has_repo(target_env):
            return {"imported": False, "reason": "directory_missing"}

        ws = Path(proj.path_for_env(target_env)).expanduser()
        if not ws.is_dir():
            return {"imported": False, "reason": "directory_missing"}

        paths = self._discover_legacy_paths(ws)
        has_any = any(
            paths[k].is_file()
            for k in ("config", "questions", "rubric", "mapping", "results")
        )
        if not has_any:
            return {"imported": False, "reason": "no_legacy_files"}

        cfg: dict[str, Any] = {}
        if paths["config"].is_file():
            try:
                loaded = json.loads(paths["config"].read_text(encoding="utf-8"))
                if isinstance(loaded, dict):
                    cfg = loaded
            except json.JSONDecodeError:
                pass

        rubric_md = ""
        if paths["rubric"].is_file():
            rubric_md = paths["rubric"].read_text(encoding="utf-8")
        elif cfg and isinstance((cfg.get("judge") or {}).get("rubric_file"), str):
            rf = Path(cfg["judge"]["rubric_file"])
            cand = rf if rf.is_absolute() else (paths["base_dir"] / rf)
            if cand.is_file():
                rubric_md = cand.read_text(encoding="utf-8")

        excel_mapping: dict[str, Any] = {}
        if paths["mapping"].is_file():
            try:
                loaded_m = json.loads(paths["mapping"].read_text(encoding="utf-8"))
                if isinstance(loaded_m, dict):
                    excel_mapping = loaded_m
            except json.JSONDecodeError:
                pass

        questions: list[dict[str, Any]] = []
        if paths["questions"].is_file():
            try:
                loaded_q = json.loads(paths["questions"].read_text(encoding="utf-8"))
                if isinstance(loaded_q, list):
                    questions = [q for q in loaded_q if isinstance(q, dict)]
            except json.JSONDecodeError:
                pass

        results: list[dict[str, Any]] = []
        if paths["results"].is_file():
            try:
                loaded_r = json.loads(paths["results"].read_text(encoding="utf-8"))
                if isinstance(loaded_r, list):
                    results = [r for r in loaded_r if isinstance(r, dict)]
            except json.JSONDecodeError:
                pass

        if not questions and results:
            for item in results:
                cid = str(item.get("id") or "").strip()
                if not cid:
                    continue
                turns = item.get("turns") if isinstance(item.get("turns"), list) else []
                questions.append(
                    {
                        "id": cid,
                        "turns": [
                            {
                                "question": str(t.get("question") or f"Case {cid} Turn {idx}"),
                                "expected_answer": str(t.get("expected_answer") or ""),
                                "expected_behavior": str(t.get("expected_behavior") or ""),
                            }
                            for idx, t in enumerate(turns, 1)
                            if isinstance(t, dict)
                        ]
                        or [{"question": f"Case {cid}", "expected_answer": "", "expected_behavior": ""}],
                    }
                )

        if str(cfg.get("endpoint") or "").strip():
            try:
                self._db.set_env_endpoint_config(
                    proj.id,
                    target_env,
                    cfg,
                    only_if_empty=True,
                )
            except KeyError:
                pass

        if existing_default is not None:
            suite = self._db.get_suite(existing_default["id"])
        else:
            suite_name = str(cfg.get("agent_name") or "").strip() or f"{proj.name} ({target_env.upper()}) Eval"
            suite = self._db.upsert_suite(
                proj.id,
                target_env,
                suite_name,
                slug="default",
                description=f"Imported read-only from legacy {paths['base_dir'].relative_to(ws)}",
                config=cfg,
                rubric_md=rubric_md,
                excel_mapping=excel_mapping,
                is_default=True,
            )
        cases_cnt = self._db.upsert_cases(suite["id"], questions, replace_all=False)
        res_cnt = 0
        for item in results:
            cid = str(item.get("id") or "").strip()
            if cid:
                self._db.record_case_result(
                    suite_id=suite["id"],
                    case_id=cid,
                    record=item,
                    env=target_env,
                    job_id=None,
                )
                res_cnt += 1

        return {
            "imported": True,
            "suite_id": suite["id"],
            "cases_count": cases_cnt,
            "results_count": res_cnt,
        }

    def ensure_env_seeded(self, proj: ProjectEntry, env: EnvName) -> None:
        if not proj.has_repo(env):
            return
        cache_key = (proj.id, str(env))
        if cache_key in self._seeded_envs:
            return
        existing = self._db.list_suites(proj.id, env, limit=50, offset=0)
        if existing["total"] == 0:
            self.import_legacy_from_repo(proj, env, only_if_empty=True)
            self._seeded_envs.add(cache_key)
            return
        default_cand = next(
            (s for s in existing["suites"] if s.get("slug") == "default"),
            None,
        )
        if default_cand and not self._db.has_env_eval_activity(default_cand["id"], env):
            self.import_legacy_from_repo(proj, env, only_if_empty=True)
        self._seeded_envs.add(cache_key)

    def _effective_suite_config(
        self,
        proj_id: str,
        env: EnvName,
        suite: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        env_ep_cfg = self._db.get_env_endpoint_config(proj_id, env)
        suite_cfg = suite.get("config") if isinstance(suite, dict) else {}
        return merge_env_endpoint_into_config(env_ep_cfg, suite_cfg)

    # ------------------------------------------------------------------
    # Suites & Cases CRUD / Queries
    # ------------------------------------------------------------------
    def list_suites(
        self,
        project_or_ws: ProjectEntry | WorkspaceEntry,
        env: EnvName | str | None = None,
        *,
        search: str = "",
        limit: int = 50,
        offset: int = 0,
    ) -> dict[str, Any]:
        proj = _as_project(project_or_ws)
        target_env = self._resolve_env(proj, env)
        self.ensure_env_seeded(proj, target_env)
        return self._db.list_suites(
            proj.id,
            target_env,
            search=search,
            limit=limit,
            offset=offset,
        )

    def _resolve_suite(
        self,
        proj: ProjectEntry,
        env: EnvName,
        suite_id: str | None = None,
    ) -> dict[str, Any] | None:
        self.ensure_env_seeded(proj, env)
        if suite_id and suite_id.strip():
            suite = self._db.get_suite(suite_id.strip())
            if suite["project_id"] != proj.id:
                raise KeyError(
                    f"Eval suite '{suite_id}' does not belong to {proj.name}."
                )
            return suite
        return self._db.get_default_or_first_suite(proj.id, env)

    def create_or_update_suite(
        self,
        project_or_ws: ProjectEntry | WorkspaceEntry,
        env: EnvName | str | None = None,
        *,
        suite_id: str | None = None,
        name: str = "New Eval Suite",
        slug: str | None = None,
        description: str | None = None,
        config: dict[str, Any] | None = None,
        rubric_md: str | None = None,
        excel_mapping: dict[str, Any] | None = None,
        is_default: bool | None = None,
    ) -> dict[str, Any]:
        proj = _as_project(project_or_ws)
        target_env = self._resolve_env(proj, env)
        return self._db.upsert_suite(
            proj.id,
            target_env,
            name,
            suite_id=suite_id,
            slug=slug,
            description=description,
            config=config,
            rubric_md=rubric_md,
            excel_mapping=excel_mapping,
            is_default=is_default,
        )

    def delete_suite(self, suite_id: str) -> bool:
        tmpl = self._templates_dir / f"{suite_id}.xlsx"
        if tmpl.is_file():
            tmpl.unlink(missing_ok=True)
        return self._db.delete_suite(suite_id)

    def _active_jobs_for_suite(
        self, suite_id: str, env: EnvName | None = None
    ) -> list[EvalJob]:
        jobs = [
            job
            for job in self._jobs.values()
            if job.suite_id == suite_id
            and job.status == "running"
            and (env is None or job.env == env)
        ]
        jobs.sort(key=lambda j: j.started_at, reverse=True)
        return jobs

    def get_overview(
        self,
        project_or_ws: ProjectEntry | WorkspaceEntry,
        env: EnvName | str | None = None,
        *,
        repo: EnvName | str | None = None,
        suite_id: str | None = None,
        job_id: str | None = None,
        status: str = "ALL",
        turn_filter: str = "ALL",
        search: str = "",
        sort_by: str = "ORDER",
        archived: str = "active",
        limit: int = 200,
        offset: int = 0,
        include_details: bool = False,
    ) -> dict[str, Any]:
        proj = _as_project(project_or_ws)
        target_env = self._resolve_env(proj, env or repo)
        suite = self._resolve_suite(proj, target_env, suite_id=suite_id)
        suites_page = self._db.list_suites(proj.id, target_env, limit=50, offset=0)

        if not suite:
            env_ep_cfg = self._db.get_env_endpoint_config(proj.id, target_env)
            return {
                "project_id": proj.id,
                "project_name": proj.name,
                "env": target_env,
                "workspace_id": proj.id,
                "workspace_name": proj.name,
                "repo": target_env,
                "suites_total": suites_page["total"],
                "suites": suites_page["suites"],
                "active_suite": None,
                "selected_job_id": None,
                "active_jobs": [],
                "has_config": bool(str(env_ep_cfg.get("endpoint") or "").strip()),
                "has_questions": False,
                "has_results": False,
                "has_template_xlsx": False,
                "config": env_ep_cfg or None,
                "rubric_preview": "",
                "questions_count": 0,
                "summary": EvalSummaryStats().model_dump(),
                "cases": [],
                "cases_total": 0,
                "cases_has_more": False,
                "runs": [],
                "results_updated_at": None,
            }

        selected_job = job_id.strip() if job_id and job_id.strip() else None
        summary_raw = self._db.get_suite_summary(
            suite["id"], env=target_env, job_id=selected_job
        )
        cases_page = self._db.query_cases(
            suite["id"],
            env=target_env,
            status=status,
            turn_filter=turn_filter,
            search=search,
            sort_by=sort_by,
            archived=archived,
            limit=limit,
            offset=offset,
            include_details=include_details,
            job_id=selected_job,
        )
        runs = self._db.list_runs(suite["id"], limit=50, env=target_env)
        cfg = self._effective_suite_config(proj.id, target_env, suite)
        has_template = (self._templates_dir / f"{suite['id']}.xlsx").is_file()
        active_jobs = self._active_jobs_for_suite(suite["id"], env=target_env)
        live_job = self._jobs.get(selected_job) if selected_job else None
        overview_cases = (
            self._overlay_live_case_summaries(cases_page["cases"], live_job)
            if live_job is not None
            and live_job.suite_id == suite["id"]
            and live_job.env == target_env
            and live_job.status == "running"
            else cases_page["cases"]
        )

        return {
            "project_id": proj.id,
            "project_name": proj.name,
            "env": target_env,
            "workspace_id": proj.id,
            "workspace_name": proj.name,
            "repo": target_env,
            "suites_total": suites_page["total"],
            "suites": suites_page["suites"],
            "active_suite": {
                "id": suite["id"],
                "slug": suite["slug"],
                "name": suite["name"],
                "description": suite["description"],
                "endpoint": str(cfg.get("endpoint") or ""),
                "source_xlsx_name": suite["source_xlsx_name"],
                "is_default": suite["is_default"],
                "next_run_number": int(suite.get("next_run_number") or 1),
                "has_template_xlsx": has_template,
                "excel_mapping": suite.get("excel_mapping") or {},
                "updated_at": suite["updated_at"],
            },
            "selected_job_id": selected_job,
            "active_jobs": [j.to_meta() for j in active_jobs],
            "has_config": bool(str(cfg.get("endpoint") or "").strip()),
            "has_questions": (summary_raw["total_cases"] > 0) or (int(summary_raw.get("archived_cases") or 0) > 0),
            "has_results": summary_raw["evaluated_cases"] > 0,
            "has_template_xlsx": has_template,
            "config": cfg,
            "rubric_preview": suite.get("rubric_md") or "",
            "questions_count": summary_raw["total_cases"],
            "summary": summary_raw,
            "cases": overview_cases,
            "cases_total": cases_page["total"],
            "cases_has_more": cases_page["has_more"],
            "runs": runs,
            "results_updated_at": summary_raw.get("updated_at"),
        }

    def query_cases(
        self,
        project_or_ws: ProjectEntry | WorkspaceEntry,
        env: EnvName | str | None = None,
        *,
        suite_id: str | None = None,
        job_id: str | None = None,
        status: str = "ALL",
        turn_filter: str = "ALL",
        search: str = "",
        sort_by: str = "ORDER",
        archived: str = "active",
        limit: int = 200,
        offset: int = 0,
        include_details: bool = False,
    ) -> dict[str, Any]:
        proj = _as_project(project_or_ws)
        target_env = self._resolve_env(proj, env)
        suite = self._resolve_suite(proj, target_env, suite_id=suite_id)
        if not suite:
            return {"cases": [], "total": 0, "limit": limit, "offset": offset, "has_more": False}
        clean_job_id = job_id.strip() if job_id and job_id.strip() else None
        res = self._db.query_cases(
            suite["id"],
            env=target_env,
            status=status,
            turn_filter=turn_filter,
            search=search,
            sort_by=sort_by,
            archived=archived,
            limit=limit,
            offset=offset,
            include_details=include_details,
            job_id=clean_job_id,
        )
        live_job = self._jobs.get(clean_job_id) if clean_job_id else None
        if (
            live_job is not None
            and live_job.suite_id == suite["id"]
            and live_job.env == target_env
            and live_job.status == "running"
        ):
            res["cases"] = self._overlay_live_case_summaries(res["cases"], live_job)
        res["suite_id"] = suite["id"]
        return res

    @staticmethod
    def _stage_priority(stage: str | None) -> int:
        s = str(stage or "").lower()
        if s == "running_turn":
            return 4
        if s == "inspecting_artifacts":
            return 3
        if s == "judging":
            return 2
        if s in ("creating_session", "started"):
            return 1
        return 0

    @classmethod
    def _overlay_live_case_summaries(
        cls,
        cases: list[dict[str, Any]],
        job: EvalJob,
    ) -> list[dict[str, Any]]:
        if not job.active_cases or not cases:
            return cases
        by_case_lower: dict[str, dict[str, Any]] = {}
        for prog in list(job.active_cases.values()):
            cid_lower = str(prog.get("case_id") or "").lower()
            if not cid_lower:
                continue
            existing = by_case_lower.get(cid_lower)
            if existing is None:
                by_case_lower[cid_lower] = dict(prog)
                continue
            next_pri = cls._stage_priority(prog.get("stage"))
            cur_pri = cls._stage_priority(existing.get("stage"))
            if next_pri > cur_pri or (
                next_pri == cur_pri
                and int(prog.get("run_index") or 1) < int(existing.get("run_index") or 1)
            ):
                by_case_lower[cid_lower] = dict(prog)
        if not by_case_lower:
            return cases
        out: list[dict[str, Any]] = []
        for item in cases:
            cid_lower = str(item.get("id") or "").lower()
            prog = by_case_lower.get(cid_lower)
            if prog is not None:
                out.append({**item, "live_progress": dict(prog)})
            else:
                out.append(item)
        return out

    @staticmethod
    def _overlay_live_case_detail(detail: dict[str, Any], job: EvalJob) -> dict[str, Any]:
        canonical_cid = str(detail.get("id") or "")
        cid_lower = canonical_cid.lower()
        base_turns = detail.get("turns") if isinstance(detail.get("turns"), list) else []
        existing_iters = [
            dict(it) for it in (detail.get("iterations") or []) if isinstance(it, dict)
        ]
        iter_by_run: dict[int, dict[str, Any]] = {
            int(it.get("run_index") or 1): it for it in existing_iters
        }

        live_run_indices: set[int] = set()
        for c_key, r_idx in list(job.live_turns.keys()):
            if c_key.lower() == cid_lower:
                live_run_indices.add(r_idx)
        for c_key, r_idx in list(job.active_cases.keys()):
            if c_key.lower() == cid_lower:
                live_run_indices.add(r_idx)

        if not live_run_indices:
            return detail

        for r_idx in sorted(live_run_indices):
            t_map: dict[int, dict[str, Any]] = {}
            for (c_key, ri), val in list(job.live_turns.items()):
                if c_key.lower() == cid_lower and ri == r_idx:
                    t_map = dict(val)
                    break
            active_info: dict[str, Any] | None = None
            for (c_key, ri), val in list(job.active_cases.items()):
                if c_key.lower() == cid_lower and ri == r_idx:
                    active_info = dict(val)
                    break

            existing = iter_by_run.get(r_idx)
            if existing and active_info is None:
                continue

            merged_turns: list[dict[str, Any]] = []
            seen_t: set[int] = set()
            for bt in base_turns:
                if not isinstance(bt, dict):
                    continue
                t_num = int(bt.get("turn") or (len(merged_turns) + 1))
                seen_t.add(t_num)
                live_t = t_map.get(t_num)
                if live_t:
                    raw_r: dict[str, Any] = {
                        "text": str(live_t.get("text") or ""),
                        "sources": list(live_t.get("sources") or []),
                    }
                    if live_t.get("tool_events"):
                        raw_r["tool_events"] = list(live_t["tool_events"])
                    if live_t.get("error"):
                        raw_r["error"] = live_t["error"]
                    merged_turns.append(
                        {
                            **bt,
                            "turn": t_num,
                            "raw_response": raw_r,
                            "eval_review": dict(
                                live_t.get("eval_review")
                                or bt.get("eval_review")
                                or {"status": "PENDING", "score": 0.0, "notes": ""}
                            ),
                            "streaming": bool(live_t.get("streaming")),
                            "reviewing": bool(live_t.get("reviewing")),
                        }
                    )
                else:
                    merged_turns.append(dict(bt))

            for t_num in sorted(t_map.keys()):
                if t_num in seen_t:
                    continue
                live_t = t_map[t_num]
                raw_r = {
                    "text": str(live_t.get("text") or ""),
                    "sources": list(live_t.get("sources") or []),
                }
                if live_t.get("tool_events"):
                    raw_r["tool_events"] = list(live_t["tool_events"])
                if live_t.get("error"):
                    raw_r["error"] = live_t["error"]
                merged_turns.append(
                    {
                        "turn": t_num,
                        "question": str(live_t.get("question") or ""),
                        "expected": str(live_t.get("expected") or ""),
                        "expected_answer": str(live_t.get("expected_answer") or ""),
                        "expected_behavior": str(live_t.get("expected_behavior") or ""),
                        "attachments": list(live_t.get("attachments") or []),
                        "raw_response": raw_r,
                        "eval_review": dict(
                            live_t.get("eval_review")
                            or {"status": "PENDING", "score": 0.0, "notes": ""}
                        ),
                        "streaming": bool(live_t.get("streaming")),
                        "reviewing": bool(live_t.get("reviewing")),
                    }
                )

            iter_by_run[r_idx] = {
                "run_index": r_idx,
                "eval_review": (
                    dict(existing["eval_review"])
                    if existing
                    else {"status": "PENDING", "score": 0.0, "notes": ""}
                ),
                "turns": merged_turns,
                "updated_at": time.time(),
                "live_stage": active_info.get("stage") if active_info else None,
                "current_turn": active_info.get("current_turn") if active_info else None,
                "total_turns": active_info.get("total_turns") if active_info else len(merged_turns),
                "started_at": active_info.get("started_at") if active_info else (existing.get("started_at") if existing else None),
            }

        sorted_iters = [iter_by_run[k] for k in sorted(iter_by_run.keys())]
        out = dict(detail)
        out["iterations"] = sorted_iters
        if sorted_iters:
            out["turns"] = sorted_iters[0]["turns"]
        return out

    def get_case_detail(
        self,
        project_or_ws: ProjectEntry | WorkspaceEntry,
        case_id: str,
        env: EnvName | str | None = None,
        *,
        repo: EnvName | str | None = None,
        suite_id: str | None = None,
        job_id: str | None = None,
    ) -> dict[str, Any]:
        proj = _as_project(project_or_ws)
        target_env = self._resolve_env(proj, env or repo)
        suite = self._resolve_suite(proj, target_env, suite_id=suite_id)
        if not suite:
            raise KeyError(
                f"No eval suite found in {target_env.upper()} environment of project '{proj.name}'."
            )
        clean_job_id = job_id.strip() if job_id and job_id.strip() else None
        detail = self._db.get_case_detail(
            suite["id"],
            case_id,
            env=target_env,
            job_id=clean_job_id,
        )
        live_job = self._jobs.get(clean_job_id) if clean_job_id else None
        if (
            live_job is not None
            and live_job.suite_id == suite["id"]
            and live_job.env == target_env
            and live_job.status == "running"
        ):
            detail = self._overlay_live_case_detail(detail, live_job)
        return {
            "found_in": "sqlite",
            "env": target_env,
            "repo": target_env,
            "suite_id": suite["id"],
            "suite_name": suite["name"],
            "case": detail,
        }

    def get_case_history(
        self,
        project_or_ws: ProjectEntry | WorkspaceEntry,
        case_id: str,
        env: EnvName | str | None = None,
        *,
        repo: EnvName | str | None = None,
        suite_id: str | None = None,
        limit: int = 50,
    ) -> dict[str, Any]:
        proj = _as_project(project_or_ws)
        target_env = self._resolve_env(proj, env or repo)
        suite = self._resolve_suite(proj, target_env, suite_id=suite_id)
        if not suite:
            raise KeyError(
                f"No eval suite found in {target_env.upper()} environment of project '{proj.name}'."
            )
        history = self._db.get_case_history(
            suite["id"], case_id, env=target_env, limit=limit
        )
        canonical_cid = history[0]["case_id"] if history else case_id.strip()
        return {
            "env": target_env,
            "suite_id": suite["id"],
            "suite_name": suite["name"],
            "case_id": canonical_cid,
            "history": history,
        }

    def upsert_cases(
        self,
        suite_id: str,
        cases: list[dict[str, Any]],
        *,
        replace_all: bool = False,
        validate_expectations: bool = True,
    ) -> int:
        return self._db.upsert_cases(
            suite_id,
            cases,
            replace_all=replace_all,
            validate_expectations=validate_expectations,
        )

    def update_case_turns(
        self,
        project_or_ws: ProjectEntry | WorkspaceEntry,
        suite_id: str,
        case_id: str,
        *,
        turns: list[dict[str, Any]] | None = None,
        tags: list[str] | None = None,
        env: EnvName | str | None = None,
    ) -> dict[str, Any]:
        proj = _as_project(project_or_ws)
        target_env = self._resolve_env(proj, env) if env else None
        suite = self._db.get_suite(suite_id)
        if suite["project_id"] != proj.id:
            raise KeyError(f"Eval suite '{suite_id}' not found in project '{proj.id}'.")
        existing = self._db.get_case_detail(suite_id, case_id, env=target_env)
        canonical_id = str(existing["id"])
        existing_turns = existing.get("turns") or []

        if turns is None:
            merged_case_turns = list(existing_turns)
            if not merged_case_turns:
                raise ValueError(f"Case '{canonical_id}' must contain at least one turn.")
        else:
            if not turns:
                raise ValueError(f"Case '{canonical_id}' must contain at least one turn.")
            prev_by_turn: dict[int, dict[str, Any]] = {}
            for p_idx, pt in enumerate(existing_turns, 1):
                if isinstance(pt, dict):
                    t_num = int(pt.get("turn") or p_idx)
                    prev_by_turn[t_num] = pt

            merged_case_turns = []
            for idx, t in enumerate(turns, 1):
                if not isinstance(t, dict):
                    raise ValueError(f"Turn {idx} must be an object.")
                raw_turn_num = t.get("turn")
                prev_t = (
                    prev_by_turn.get(int(raw_turn_num))
                    if isinstance(raw_turn_num, (int, float))
                    else None
                )
                if prev_t is None and idx - 1 < len(existing_turns):
                    prev_t = existing_turns[idx - 1]
                prev_t = prev_t or {}

                if "attachments" in t:
                    atts = normalize_attachments(t.get("attachments"))
                else:
                    atts = normalize_attachments(prev_t.get("attachments"))

                if "question" in t:
                    q = str(t.get("question") or "").strip()
                    if not q and atts:
                        q = f"[Attached {', '.join(a['name'] for a in atts)}]"
                else:
                    q = str(prev_t.get("question") or "").strip()
                if not q:
                    raise ValueError(f"Case '{canonical_id}' Turn {idx} is missing a question.")

                if "expected" in t or "expected_answer" in t or "expected_behavior" in t:
                    exp = merge_expected_fields(t)
                else:
                    exp = merge_expected_fields(prev_t)

                turn_obj: dict[str, Any] = {
                    "question": q,
                    "expected": exp,
                }
                if atts:
                    turn_obj["attachments"] = atts

                merged_case_turns.append(turn_obj)

        self._db.upsert_cases(
            suite_id,
            [
                {
                    "id": canonical_id,
                    "sort_order": existing.get("sort_order"),
                    "tags": tags if tags is not None else existing.get("tags", []),
                    "turns": merged_case_turns,
                }
            ],
            replace_all=False,
            validate_expectations=True,
        )
        return {
            "ok": True,
            "case": self._db.get_case_detail(suite_id, canonical_id, env=target_env),
            "summary": self._db.get_suite_summary(suite_id, env=target_env),
        }

    def delete_case(self, suite_id: str, case_id: str) -> bool:
        return self._db.delete_case(suite_id, case_id)

    def archive_cases(
        self,
        project_or_ws: ProjectEntry | WorkspaceEntry,
        suite_id: str,
        case_ids: list[str],
        *,
        env: EnvName | str | None = None,
    ) -> dict[str, Any]:
        proj = _as_project(project_or_ws)
        target_env = self._resolve_env(proj, env) if env else None
        suite = self._db.get_suite(suite_id)
        if suite["project_id"] != proj.id:
            raise KeyError(f"Eval suite '{suite_id}' not found in project '{proj.id}'.")
        res = self._db.archive_cases(suite_id, case_ids)
        return {
            "ok": True,
            **res,
            "summary": self._db.get_suite_summary(suite_id, env=target_env),
        }

    def restore_cases(
        self,
        project_or_ws: ProjectEntry | WorkspaceEntry,
        suite_id: str,
        case_ids: list[str],
        *,
        env: EnvName | str | None = None,
    ) -> dict[str, Any]:
        proj = _as_project(project_or_ws)
        target_env = self._resolve_env(proj, env) if env else None
        suite = self._db.get_suite(suite_id)
        if suite["project_id"] != proj.id:
            raise KeyError(f"Eval suite '{suite_id}' not found in project '{proj.id}'.")
        res = self._db.restore_cases(suite_id, case_ids)
        return {
            "ok": True,
            **res,
            "summary": self._db.get_suite_summary(suite_id, env=target_env),
        }

    # ------------------------------------------------------------------
    # Interactive Playground (Live Chat, Inline Expectations, Judge, Promote)
    # ------------------------------------------------------------------
    def _load_playground_suite(
        self,
        project_or_ws: ProjectEntry | WorkspaceEntry,
        suite_id: str,
        env: EnvName | str | None = None,
    ) -> dict[str, Any]:
        proj = _as_project(project_or_ws)
        if env:
            self._resolve_env(proj, env)
        suite = self._db.get_suite(suite_id)
        if suite["project_id"] != proj.id:
            raise KeyError(f"Eval suite '{suite_id}' does not belong to project '{proj.name}'.")
        return suite

    async def stream_playground_turn(
        self,
        project_or_ws: ProjectEntry | WorkspaceEntry,
        suite_id: str,
        req: PlaygroundChatRequest,
    ) -> AsyncIterator[dict[str, Any]]:
        question = (req.question or "").strip()
        raw_atts = normalize_attachments(req.attachments)
        if not question:
            if not raw_atts:
                raise ValueError("Question must not be empty.")
            question = f"[Attached {', '.join(str(a.get('name') or 'file') for a in raw_atts)}]"
        proj = _as_project(project_or_ws)
        target_env = await asyncio.to_thread(self._resolve_env, proj, req.env)
        suite = await asyncio.to_thread(
            self._load_playground_suite, proj, suite_id, target_env
        )
        runner_cfg, _ = eval_runner.load_suite_eval_config(
            self._db, suite_id=suite["id"], env=target_env
        )
        runtime_atts: list[dict[str, Any]] = []
        if raw_atts:
            max_att_bytes = int(getattr(get_settings(), "max_attachment_bytes", 20 * 1024 * 1024))
            _, runtime_atts = await asyncio.to_thread(
                eval_runner._resolve_turn_attachments,
                raw_atts,
                self._fixtures_dir,
                max_bytes=max_att_bytes,
            )
        async for ev in eval_runner.stream_playground_turn(
            history_turns=list(req.history),
            question=question,
            config=runner_cfg,
            session_id=req.session_id,
            user_id=req.user_id,
            attachments=runtime_atts or None,
        ):
            yield ev

    async def close_playground_session(
        self,
        project_or_ws: ProjectEntry | WorkspaceEntry,
        suite_id: str,
        req: PlaygroundSessionDeleteRequest,
    ) -> dict[str, Any]:
        proj = _as_project(project_or_ws)
        target_env = await asyncio.to_thread(self._resolve_env, proj, req.env)
        suite = await asyncio.to_thread(
            self._load_playground_suite, proj, suite_id, target_env
        )
        cfg = await asyncio.to_thread(
            self._effective_suite_config,
            suite["project_id"],
            target_env,
            suite,
        )
        if cfg.get("endpoint"):
            runner_cfg, _ = eval_runner.load_suite_eval_config(
                self._db, suite_id=suite["id"], env=target_env
            )
            await eval_runner.close_playground_session(
                config=runner_cfg,
                session_id=req.session_id,
                user_id=req.user_id,
            )
        return {"ok": True}

    async def judge_playground_turns(
        self,
        project_or_ws: ProjectEntry | WorkspaceEntry,
        suite_id: str,
        req: PlaygroundJudgeRequest,
    ) -> dict[str, Any]:
        proj = _as_project(project_or_ws)
        target_env = await asyncio.to_thread(self._resolve_env, proj, req.env)
        suite = await asyncio.to_thread(
            self._load_playground_suite, proj, suite_id, target_env
        )
        cfg = await asyncio.to_thread(
            self._effective_suite_config,
            suite["project_id"],
            target_env,
            suite,
        )
        judge_cfg = cfg.get("judge") or {}
        agent_name = str(
            cfg.get("display_name") or cfg.get("agent_name") or suite.get("name") or "AI Agent"
        )
        domain_rubric = str(suite.get("rubric_md") or "")
        return await eval_runner.judge_conversation_turns(
            turns=req.turns,
            agent_name=agent_name,
            judge_cfg=judge_cfg,
            domain_rubric=domain_rubric,
            case_id=(req.case_id or "PLAYGROUND").strip() or "PLAYGROUND",
            fixtures_dir=self._fixtures_dir,
        )

    def promote_playground_case(
        self,
        project_or_ws: ProjectEntry | WorkspaceEntry,
        suite_id: str,
        req: PlaygroundPromoteRequest,
    ) -> dict[str, Any]:
        proj = _as_project(project_or_ws)
        target_env = self._resolve_env(proj, req.env)
        suite = self._load_playground_suite(proj, suite_id, target_env)
        cid = (req.case_id or "").strip()
        if not cid:
            raise ValueError("Case ID is required.")

        existing_sort_order: Any = None
        try:
            existing_case = self._db.get_case_detail(
                suite["id"], cid, env=target_env
            )
            if not req.overwrite:
                if existing_case.get("archived"):
                    raise FileExistsError(
                        f"Eval case '{cid}' exists in Archived Cases of this suite. "
                        "Restore it from Archived view, choose a different Case ID, or enable overwrite."
                    )
                raise FileExistsError(
                    f"Eval case '{cid}' already exists in this suite. "
                    "Choose a different Case ID or enable overwrite."
                )
            existing_sort_order = existing_case.get("sort_order")
        except KeyError:
            pass

        if not req.turns:
            raise ValueError("At least one turn is required to save an eval case.")

        case_turns: list[dict[str, Any]] = []
        result_turns: list[dict[str, Any]] = []
        has_any_response = False

        for idx, t in enumerate(req.turns, 1):
            if not isinstance(t, dict):
                raise ValueError(f"Turn {idx} must be an object.")
            q = str(t.get("question") or "").strip()
            atts = normalize_attachments(t.get("attachments"))
            if not q:
                if not atts:
                    raise ValueError(f"Case '{cid}' Turn {idx} is missing a question.")
                q = f"[Attached {', '.join(str(a.get('name') or 'file') for a in atts)}]"
            exp = merge_expected_fields(t)
            case_turn: dict[str, Any] = {"question": q, "expected": exp}
            if atts:
                case_turn["attachments"] = atts
            case_turns.append(case_turn)

            raw_resp = t.get("raw_response")
            if isinstance(raw_resp, dict):
                has_any_response = True
            rev = normalize_eval_review(
                t.get("eval_review") or t.get("uat_review"),
                preserve_fractional_score=False,
            )
            res_turn: dict[str, Any] = {
                "turn": int(t.get("turn") or idx),
                "question": q,
                "expected": exp,
                "raw_response": raw_resp,
                "eval_review": rev,
            }
            if atts:
                res_turn["attachments"] = atts
            result_turns.append(res_turn)

        upsert_payload: dict[str, Any] = {
            "id": cid,
            "tags": list(req.tags or []),
            "turns": case_turns,
        }
        if existing_sort_order is not None:
            upsert_payload["sort_order"] = existing_sort_order

        self._db.upsert_cases(
            suite["id"],
            [upsert_payload],
            replace_all=False,
            validate_expectations=False,
        )

        created_job_id: str | None = None
        created_run_meta: dict[str, Any] | None = None
        if has_any_response or req.eval_review:
            conv_rev = (
                normalize_eval_review(req.eval_review, preserve_fractional_score=True)
                if req.eval_review
                else eval_runner._aggregate_conversation_review(
                    result_turns,
                    evaluate=any(
                        str((rt.get("eval_review") or {}).get("status", "")).upper()
                        in ("PASS", "PARTIAL", "FAIL")
                        for rt in result_turns
                    ),
                )
            )
            created_job_id = f"eval_{uuid4().hex[:10]}"
            git_sha = ""
            if proj.has_repo(target_env):
                try:
                    repo_cwd = Path(proj.path_for_env(target_env)).expanduser()
                    git_sha = _read_git_sha(repo_cwd)
                except Exception:
                    git_sha = ""
            suite_cfg = self._effective_suite_config(proj.id, target_env, suite)
            created_run_meta = self._db.create_run(
                job_id=created_job_id,
                project_id=proj.id,
                env=target_env,
                suite_id=suite["id"],
                name=req.name,
                endpoint=str(suite_cfg.get("endpoint") or ""),
                command=["playground-save", cid],
                runs_requested=1,
                case_ids_filter=cid,
                git_sha=git_sha,
                triggered_by=(req.triggered_by or "").strip(),
                config_snapshot=suite_cfg if isinstance(suite_cfg, dict) else {},
                rubric_snapshot_md=str(suite.get("rubric_md") or ""),
            )
            self._db.record_case_result(
                suite_id=suite["id"],
                case_id=cid,
                record={
                    "id": cid,
                    "eval_review": conv_rev,
                    "turns": result_turns,
                },
                env=target_env,
                job_id=created_job_id,
                run_index=1,
            )
            self._db.finish_run(created_job_id, status="completed", exit_code=0)

        return {
            "ok": True,
            "env": target_env,
            "suite_id": suite["id"],
            "job_id": created_job_id,
            "run_name": created_run_meta["name"] if created_run_meta else None,
            "run_number": created_run_meta["run_number"] if created_run_meta else None,
            "case": self._db.get_case_detail(suite["id"], cid, env=target_env),
            "summary": self._db.get_suite_summary(suite["id"], env=target_env),
        }

    # ------------------------------------------------------------------
    # Multimodal Fixtures (Uploaded Input Files for Eval Cases)
    # ------------------------------------------------------------------
    @staticmethod
    def _validate_fixture_id(fixture_id: str) -> str:
        fid = (fixture_id or "").strip()
        if not fid or not re.fullmatch(r"[a-zA-Z0-9_-]+", fid):
            raise ValueError(f"Invalid fixture_id: {fixture_id!r}")
        return fid

    def save_fixture(
        self,
        *,
        content: bytes,
        filename: str,
        project_id: str,
        suite_id: str | None = None,
        mime_type: str | None = None,
    ) -> dict[str, Any]:
        if not content:
            raise ValueError("Uploaded fixture file is empty.")
        self._fixtures_dir.mkdir(parents=True, exist_ok=True)
        raw_name = Path(filename or "attachment").name
        safe_name = re.sub(r"[^a-zA-Z0-9._-]+", "_", raw_name).strip("._-") or "attachment"
        fixture_id = f"fx_{uuid4().hex[:12]}"
        eff_mime = (mime_type or "").split(";", 1)[0].strip() or infer_mime_type(safe_name)
        data_path = self._fixtures_dir / f"{fixture_id}__{safe_name}"
        meta_path = self._fixtures_dir / f"{fixture_id}.meta.json"
        meta: dict[str, Any] = {
            "fixture_id": fixture_id,
            "name": safe_name,
            "mime_type": eff_mime,
            "size_bytes": len(content),
            "project_id": project_id,
            "suite_id": suite_id or "",
            "url": f"/api/eval/fixtures/{fixture_id}",
            "created_at": time.time(),
        }
        data_path.write_bytes(content)
        meta_path.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
        return meta

    def list_fixtures(
        self,
        *,
        project_id: str | None = None,
        suite_id: str | None = None,
    ) -> list[dict[str, Any]]:
        if not self._fixtures_dir.is_dir():
            return []
        items: list[dict[str, Any]] = []
        for meta_file in self._fixtures_dir.glob("*.meta.json"):
            try:
                meta = json.loads(meta_file.read_text(encoding="utf-8"))
            except Exception:
                continue
            if not isinstance(meta, dict):
                continue
            if project_id and meta.get("project_id") != project_id:
                continue
            if suite_id and meta.get("suite_id") != suite_id:
                continue
            items.append(meta)
        items.sort(key=lambda x: float(x.get("created_at") or 0.0), reverse=True)
        return items

    def get_fixture_file(self, fixture_id: str) -> tuple[Path, dict[str, Any]]:
        fid = self._validate_fixture_id(fixture_id)
        if not self._fixtures_dir.is_dir():
            raise FileNotFoundError(f"Fixture not found: {fid}")
        base_resolved = self._fixtures_dir.resolve()
        matches = [
            p
            for p in sorted(self._fixtures_dir.glob(f"{fid}__*"))
            if p.is_file() and not p.name.endswith(".meta.json") and p.resolve().is_relative_to(base_resolved)
        ]
        if not matches:
            raise FileNotFoundError(f"Fixture not found: {fid}")
        data_path = matches[0]
        meta_path = self._fixtures_dir / f"{fid}.meta.json"
        meta: dict[str, Any] = {}
        if meta_path.is_file():
            try:
                loaded = json.loads(meta_path.read_text(encoding="utf-8"))
                if isinstance(loaded, dict):
                    meta = loaded
            except Exception:
                pass
        if not meta:
            orig_name = data_path.name.split("__", 1)[1] if "__" in data_path.name else data_path.name
            meta = {
                "fixture_id": fid,
                "name": orig_name,
                "mime_type": infer_mime_type(orig_name),
                "size_bytes": data_path.stat().st_size,
                "url": f"/api/eval/fixtures/{fid}",
            }
        return data_path, meta

    def delete_fixture(self, fixture_id: str) -> bool:
        fid = self._validate_fixture_id(fixture_id)
        if not self._fixtures_dir.is_dir():
            return False
        base_resolved = self._fixtures_dir.resolve()
        removed = False
        for p in list(self._fixtures_dir.glob(f"{fid}__*")) + [self._fixtures_dir / f"{fid}.meta.json"]:
            if p.is_file() and p.resolve().is_relative_to(base_resolved):
                p.unlink(missing_ok=True)
                removed = True
        return removed

    # ------------------------------------------------------------------
    # Excel (.xlsx) Inspection, Import & Export (In-Memory, Zero Temp Files)
    # ------------------------------------------------------------------
    def inspect_xlsx_bytes(
        self,
        content: bytes,
        filename: str = "upload.xlsx",
        *,
        sheet_name: str | None = None,
    ) -> dict[str, Any]:
        safe_name = Path(filename or "upload.xlsx").name
        info = xlsx_codec.inspect_workbook(content, sheet_name=sheet_name, filename=safe_name)
        suggested = xlsx_codec.auto_detect_mapping(content, sheet_name=sheet_name)
        return {
            "filename": safe_name,
            "sheets": info["sheets"],
            "details": info["details"],
            "suggested_mapping": suggested,
        }

    def import_xlsx_bytes(
        self,
        project_or_ws: ProjectEntry | WorkspaceEntry,
        env: EnvName | str | None = None,
        *,
        content: bytes,
        filename: str,
        suite_name: str | None = None,
        suite_id: str | None = None,
        mapping: dict[str, Any] | None = None,
        config: dict[str, Any] | None = None,
        rubric_md: str | None = None,
        replace_all: bool = True,
    ) -> dict[str, Any]:
        proj = _as_project(project_or_ws)
        target_env = self._resolve_env(proj, env)
        self.ensure_env_seeded(proj, target_env)

        safe_name = Path(filename or "eval_suite.xlsx").name
        chosen_sheet, resolved_cfg, cases, skipped_empty = xlsx_codec.parse_xlsx_cases(
            content, mapping
        )

        display_name = (suite_name or "").strip() or Path(safe_name).stem
        suite = self._db.upsert_suite(
            proj.id,
            target_env,
            display_name,
            suite_id=suite_id,
            config=config,
            rubric_md=rubric_md,
            excel_mapping=resolved_cfg,
            source_xlsx_name=safe_name,
        )

        # Store uploaded template safely inside agent-service/.data/templates/
        self._templates_dir.mkdir(parents=True, exist_ok=True)
        (self._templates_dir / f"{suite['id']}.xlsx").write_bytes(content)

        imported_cnt = self._db.upsert_cases(suite["id"], cases, replace_all=replace_all)
        total_turns = sum(len(c.get("turns") or []) for c in cases)
        summary = self._db.get_suite_summary(suite["id"], env=target_env)

        return {
            "suite": suite,
            "sheet": chosen_sheet,
            "excel_mapping": resolved_cfg,
            "imported_cases": imported_cnt,
            "total_turns": total_turns,
            "skipped_empty_rows": skipped_empty,
            "summary": summary,
        }

    def export_csv(
        self,
        project_or_ws: ProjectEntry | WorkspaceEntry,
        env: EnvName | str | None = None,
        *,
        suite_id: str | None = None,
        job_id: str | None = None,
        run_index: int | None = None,
        case_id: str | None = None,
    ) -> Path:
        proj = _as_project(project_or_ws)
        target_env = self._resolve_env(proj, env)
        suite = self._resolve_suite(proj, target_env, suite_id=suite_id)
        if not suite:
            raise FileNotFoundError(f"No eval suite found for {proj.name} ({target_env.upper()}).")

        clean_job = job_id.strip() if job_id and job_id.strip() else None
        clean_case = case_id.strip() if case_id and case_id.strip() else None
        records = self._db.list_full_results_for_export(
            suite["id"],
            env=target_env,
            job_id=clean_job,
            run_index=run_index,
            all_iterations=bool(clean_job and run_index is None),
            case_id=clean_case,
        )
        self._exports_dir.mkdir(parents=True, exist_ok=True)
        suffix = f"_{slugify_id(clean_case, fallback='case')}" if clean_case else ""
        if clean_job:
            suffix += f"_{clean_job}"
        if run_index is not None:
            suffix += f"_r{run_index}"
        out_path = self._exports_dir / f"{suite['id']}{suffix}.csv"
        xlsx_codec.export_records_to_csv(records, out_path)
        return out_path

    def export_xlsx(
        self,
        project_or_ws: ProjectEntry | WorkspaceEntry,
        env: EnvName | str | None = None,
        *,
        suite_id: str | None = None,
        job_id: str | None = None,
        run_index: int | None = None,
    ) -> Path:
        proj = _as_project(project_or_ws)
        target_env = self._resolve_env(proj, env)
        suite = self._resolve_suite(proj, target_env, suite_id=suite_id)
        if not suite:
            raise FileNotFoundError(f"No eval suite found for {proj.name} ({target_env.upper()}).")

        template_path = self._templates_dir / f"{suite['id']}.xlsx"
        if not template_path.is_file():
            raise FileNotFoundError(
                "No .xlsx template is stored for this eval suite. Re-import the original .xlsx or use Export CSV."
            )

        clean_job = job_id.strip() if job_id and job_id.strip() else None
        records = self._db.list_full_results_for_export(
            suite["id"],
            env=target_env,
            job_id=clean_job,
            run_index=run_index,
            all_iterations=False,
        )
        mapping = suite.get("excel_mapping") or None
        self._exports_dir.mkdir(parents=True, exist_ok=True)
        suffix = f"_{clean_job}" if clean_job else ""
        if run_index is not None:
            suffix += f"_r{run_index}"
        out_path = self._exports_dir / f"{suite['id']}{suffix}_updated.xlsx"
        xlsx_codec.update_xlsx_from_records(template_path, records, out_path, mapping)
        return out_path

    # ------------------------------------------------------------------
    # Eval Batch Execution (In-Process N-Run Runner & Live SSE Streaming)
    # ------------------------------------------------------------------
    def build_run_command(
        self,
        project_or_ws: ProjectEntry | WorkspaceEntry,
        req: EvalRunRequest,
        *,
        job_id: str | None = None,
    ) -> tuple[list[str], EnvName, dict[str, Any]]:
        proj = _as_project(project_or_ws)
        target_env = self._resolve_env(proj, req.env or req.repo)
        suite = self._resolve_suite(proj, target_env, suite_id=req.suite_id)
        if not suite:
            raise FileNotFoundError(
                f"No eval suite found in {target_env.upper()} environment of project '{proj.name}'."
            )
        cfg = self._effective_suite_config(proj.id, target_env, suite)
        if not str(cfg.get("endpoint") or "").strip():
            raise ValueError(
                f"Environment '{target_env.upper()}' of project '{proj.name}' is missing an endpoint URL. "
                "Configure Endpoint in Project Settings -> Environments."
            )
        summary = self._db.get_suite_summary(suite["id"], env=target_env)
        if summary["total_cases"] <= 0:
            raise ValueError(
                f"Eval suite '{suite['name']}' has no eval cases. Import an .xlsx workbook or add cases first."
            )

        cmd = [
            "ask-eval-run",
            "--db",
            str(self._db.db_path),
            "--suite-id",
            suite["id"],
            "--env",
            target_env,
        ]
        if job_id:
            cmd.extend(["--job-id", job_id])
        if isinstance(req.case_ids, list):
            for cid in parse_case_ids_list(req.case_ids):
                cmd.extend(["--id", cid])
        elif str(req.case_ids or "").strip():
            raw_ids = str(req.case_ids).strip()
            if raw_ids.startswith("["):
                for cid in parse_case_ids_list(raw_ids):
                    cmd.extend(["--id", cid])
            else:
                cmd.extend(["--id", raw_ids])
        if req.turn is not None:
            cmd.extend(["--turn", str(req.turn)])
        if req.runs > 1:
            cmd.extend(["--runs", str(req.runs)])
        if req.limit is not None and req.limit > 0:
            cmd.extend(["--limit", str(req.limit)])
        if req.concurrency is not None and req.concurrency > 0:
            cmd.extend(["--concurrency", str(req.concurrency)])
        if req.source_job_id and req.source_job_id.strip():
            cmd.extend(["--source-job-id", req.source_job_id.strip()])
        if req.no_eval:
            cmd.append("--no-eval")

        return cmd, target_env, suite

    def _prepare_run(
        self,
        proj: ProjectEntry,
        req: EvalRunRequest,
        *,
        job_id: str,
    ) -> tuple[EnvName, dict[str, Any], dict[str, Any], str, list[str], str]:
        cmd, target_env, suite = self.build_run_command(proj, req, job_id=job_id)

        git_sha = ""
        if proj.has_repo(target_env):
            repo_cwd = Path(proj.path_for_env(target_env)).expanduser()
            if not repo_cwd.is_dir():
                raise FileNotFoundError(f"{target_env.upper()} directory not found: {repo_cwd}")
            git_sha = _read_git_sha(repo_cwd)

        overrides = {}
        if req.concurrency is not None and req.concurrency > 0:
            overrides["concurrency"] = req.concurrency
        runner_cfg, domain_rubric = eval_runner.load_suite_eval_config(
            db=self._db,
            suite_id=suite["id"],
            env=target_env,
            overrides=overrides or None,
        )
        return target_env, suite, runner_cfg, domain_rubric, cmd, git_sha

    async def start_run_job(
        self,
        project_or_ws: ProjectEntry | WorkspaceEntry,
        req: EvalRunRequest,
    ) -> EvalJob:
        proj = _as_project(project_or_ws)
        job_id = f"eval_{uuid4().hex[:10]}"
        clean_triggered_by = req.triggered_by.strip()
        clean_source_job_id = req.source_job_id.strip() if req.source_job_id and req.source_job_id.strip() else None

        def _prepare_and_create() -> tuple[
            EnvName, dict[str, Any], dict[str, Any], str, list[str], str, list[str], dict[str, int], dict[str, Any]
        ]:
            target_env, suite, runner_cfg, domain_rubric, cmd, git_sha = self._prepare_run(
                proj, req, job_id=job_id
            )
            _, _, _, questions_data, _ = self._db.load_runner_inputs(
                suite["id"], env=target_env, source_job_id=clean_source_job_id
            )
            has_raw_filter = (
                any(str(x or "").strip() for x in req.case_ids)
                if isinstance(req.case_ids, list)
                else bool(str(req.case_ids or "").strip())
            )
            known_ids = [str(q.get("id")) for q in questions_data if q.get("id")]
            requested_ids = resolve_case_ids_filter(req.case_ids, known_case_ids=known_ids)
            if has_raw_filter:
                allowed_ids = set(requested_ids)
                questions_data = [
                    q for q in questions_data if str(q.get("id")) in allowed_ids
                ]
                if not questions_data:
                    raise ValueError(
                        "No active test cases matched the requested case IDs "
                        "(archived cases cannot be executed until restored)."
                    )
            if req.limit is not None and req.limit > 0:
                questions_data = questions_data[: req.limit]
            target_case_ids = [str(q.get("id")) for q in questions_data if q.get("id")]
            case_order = {cid: idx for idx, cid in enumerate(target_case_ids)}
            canonical_filter_str = (
                serialize_case_ids_filter(requested_ids) if has_raw_filter else ""
            )

            endpoint = str(runner_cfg.get("endpoint") or "")
            run_meta = self._db.create_run(
                job_id=job_id,
                project_id=proj.id,
                env=target_env,
                suite_id=suite["id"],
                name=req.name,
                endpoint=endpoint,
                command=cmd,
                runs_requested=req.runs,
                case_ids_filter=canonical_filter_str,
                git_sha=git_sha,
                triggered_by=clean_triggered_by,
                config_snapshot=runner_cfg,
                rubric_snapshot_md=domain_rubric,
            )
            return (
                target_env,
                suite,
                runner_cfg,
                domain_rubric,
                cmd,
                canonical_filter_str,
                target_case_ids,
                case_order,
                run_meta,
            )

        (
            target_env,
            suite,
            runner_cfg,
            domain_rubric,
            cmd,
            canonical_filter_str,
            target_case_ids,
            case_order,
            run_meta,
        ) = await asyncio.to_thread(_prepare_and_create)

        initial_summary = compute_run_summary_from_rows(
            job_id,
            [],
            case_order=case_order,
            runs_requested=req.runs,
            target_ids=set(target_case_ids) if target_case_ids else None,
        )

        job = EvalJob(
            job_id=job_id,
            project_id=proj.id,
            env=target_env,
            suite_id=suite["id"],
            command=cmd,
            name=str(run_meta.get("name") or ""),
            run_number=int(run_meta.get("run_number") or 0),
            runs_requested=req.runs,
            case_ids_filter=canonical_filter_str,
            triggered_by=clean_triggered_by,
            total_cases=len(target_case_ids),
            target_case_ids=target_case_ids,
            case_order=case_order,
            latest_summary=initial_summary,
        )
        self._jobs[job_id] = job
        job._task = asyncio.create_task(
            self._execute_job(job, req, runner_cfg, domain_rubric)
        )
        return job

    def _prune_finished_jobs(self, max_finished: int = 10) -> None:
        finished = [
            (j.finished_at or j.started_at, jid)
            for jid, j in self._jobs.items()
            if j.status != "running" and not j._subscribers
        ]
        if len(finished) <= max_finished:
            return
        finished.sort()
        for _, jid in finished[:-max_finished]:
            self._jobs.pop(jid, None)

    def _finalize_run_sync(
        self,
        job_id: str,
        suite_id: str,
        *,
        status: str,
        exit_code: int,
    ) -> dict[str, Any]:
        summary = self._db.compute_run_summary(job_id, suite_id=suite_id)
        self._db.finish_run(
            job_id,
            status=status,
            exit_code=exit_code,
            summary=summary,
        )
        return summary

    def _build_job_snapshot(self, job: EvalJob) -> dict[str, Any]:
        all_rows = [
            row
            for m in job._iter_reviews.values()
            for k in sorted(m.keys())
            for row in (m[k],)
        ]
        target_set = (
            set(job.target_case_ids)
            if job.target_case_ids
            else (parse_case_ids_filter(job.case_ids_filter) or None)
        )
        summary = job.latest_summary or compute_run_summary_from_rows(
            job.job_id,
            all_rows,
            case_order=job.case_order,
            runs_requested=job.runs_requested,
            target_ids=target_set,
        )
        active_cases = [dict(v) for v in job.active_cases.values()]
        live_turns: list[dict[str, Any]] = []
        for (cid, r_idx), t_map in job.live_turns.items():
            for t_num in sorted(t_map.keys()):
                entry = dict(t_map[t_num])
                entry["case_id"] = cid
                entry["run_index"] = r_idx
                entry["turn"] = t_num
                live_turns.append(entry)
        case_results: list[dict[str, Any]] = []
        ordered_cids = sorted(
            job._iter_reviews.keys(),
            key=lambda cid: (job.case_order.get(cid, 10**9), cid),
        )
        for cid in ordered_cids:
            m = job._iter_reviews[cid]
            iters = [m[k] for k in sorted(m.keys())]
            agg = aggregate_case_iterations(iters)
            case_results.append(
                {
                    "case_id": cid,
                    "case_summary": agg,
                    "iterations": iters,
                }
            )
        runs = max(1, int(job.runs_requested))
        total_cases = job.total_cases or int(summary.get("total_cases") or 0)
        return {
            "type": "snapshot",
            "job_id": job.job_id,
            "suite_id": job.suite_id,
            "name": job.name,
            "run_number": job.run_number,
            "status": job.status,
            "runs_requested": runs,
            "case_ids_filter": job.case_ids_filter,
            "triggered_by": job.triggered_by,
            "total_cases": total_cases,
            "total_iterations": total_cases * runs,
            "completed_iterations": job.completed_iterations,
            "started_at": job.started_at,
            "finished_at": job.finished_at,
            "summary": summary,
            "active_cases": active_cases,
            "live_turns": live_turns,
            "case_results": case_results,
        }

    async def _execute_job(
        self,
        job: EvalJob,
        req: EvalRunRequest,
        runner_cfg: dict[str, Any],
        domain_rubric: str,
    ) -> None:
        seq = 0
        log_buffer: list[tuple[int, str]] = []
        buffer_lock = asyncio.Lock()
        pending_deltas: dict[tuple[str, int, int], list[str]] = {}
        done_flag = False

        def _append_log(raw_msg: str) -> None:
            nonlocal seq
            lines = raw_msg.splitlines() or [""]
            for line in lines:
                seq += 1
                job.lines.append(line)
                log_buffer.append((seq, line))
                job.publish({"type": "log", "line": line})

        def _flush_pending_deltas(only_case_run: tuple[str, int] | None = None) -> None:
            if not pending_deltas:
                return
            keys = (
                [k for k in pending_deltas if k[0] == only_case_run[0] and k[1] == only_case_run[1]]
                if only_case_run is not None
                else list(pending_deltas.keys())
            )
            for key in keys:
                chunks = pending_deltas.pop(key, None)
                if not chunks or not job._subscribers:
                    continue
                joined = "".join(chunks)
                if not joined:
                    continue
                cid, r_idx, t_num = key
                cur_text = str(
                    (job.live_turns.get((cid, r_idx), {}).get(t_num) or {}).get("text") or ""
                )
                offset = max(0, len(cur_text) - len(joined))
                job.publish(
                    {
                        "type": "turn_delta",
                        "case_id": cid,
                        "run_index": r_idx,
                        "turn": t_num,
                        "delta": joined,
                        "offset": offset,
                    }
                )

        async def _flush_logs() -> None:
            async with buffer_lock:
                if not log_buffer:
                    return
                batch = list(log_buffer)
                log_buffer.clear()
            await asyncio.to_thread(self._db.append_run_logs_batch, job.job_id, batch)

        async def _periodic_flusher() -> None:
            tick = 0
            while not done_flag:
                await asyncio.sleep(0.12)
                tick += 1
                _flush_pending_deltas()
                if tick % 2 == 0 and log_buffer:
                    await _flush_logs()

        def _on_progress(ev: dict[str, Any]) -> None:
            cid = str(ev.get("case_id") or "")
            r_idx = int(ev.get("run_index") or 1)
            prev = job.active_cases.get((cid, r_idx)) or {}
            next_ev = dict(ev)
            if next_ev.get("started_at") is None:
                prev_started = prev.get("started_at")
                next_ev["started_at"] = prev_started if prev_started is not None else time.time()
            job.active_cases[(cid, r_idx)] = next_ev
            job.publish({"type": "case_progress", **next_ev})

        def _on_turn_event(ev: dict[str, Any]) -> None:
            ev_type = str(ev.get("type") or "")
            cid = str(ev.get("case_id") or "")
            r_idx = int(ev.get("run_index") or 1)
            t_num = int(ev.get("turn") or 1)
            turn_map = job.live_turns.setdefault((cid, r_idx), {})

            if ev_type == "turn_started":
                turn_map[t_num] = {
                    "turn": t_num,
                    "question": str(ev.get("question") or ""),
                    "expected": str(ev.get("expected") or ""),
                    "expected_answer": str(ev.get("expected_answer") or ""),
                    "expected_behavior": str(ev.get("expected_behavior") or ""),
                    "attachments": list(ev.get("attachments") or []),
                    "text": "",
                    "tool_events": [],
                    "sources": [],
                    "streaming": True,
                    "reviewing": False,
                }
                if job._subscribers:
                    job.publish(
                        {
                            "type": "turn_started",
                            "case_id": cid,
                            "run_index": r_idx,
                            "turn": t_num,
                            "total_turns": int(ev.get("total_turns") or 1),
                            "question": turn_map[t_num]["question"],
                            "expected": turn_map[t_num]["expected"],
                            "expected_answer": turn_map[t_num]["expected_answer"],
                            "expected_behavior": turn_map[t_num]["expected_behavior"],
                            "attachments": turn_map[t_num]["attachments"],
                        }
                    )
            elif ev_type == "turn_reset":
                pending_deltas.pop((cid, r_idx, t_num), None)
                entry = turn_map.setdefault(
                    t_num,
                    {"turn": t_num, "text": "", "tool_events": [], "sources": [], "streaming": True, "reviewing": False},
                )
                entry["text"] = ""
                entry["tool_events"] = []
                entry["sources"] = []
                entry["streaming"] = True
                entry["reviewing"] = False
                if job._subscribers:
                    job.publish(
                        {
                            "type": "turn_reset",
                            "case_id": cid,
                            "run_index": r_idx,
                            "turn": t_num,
                        }
                    )
            elif ev_type == "turn_delta":
                delta = str(ev.get("text") or "")
                if delta:
                    entry = turn_map.setdefault(
                        t_num,
                        {"turn": t_num, "text": "", "tool_events": [], "sources": [], "streaming": True, "reviewing": False},
                    )
                    entry["text"] = f"{entry.get('text', '')}{delta}"
                    if job._subscribers:
                        pending_deltas.setdefault((cid, r_idx, t_num), []).append(delta)
            elif ev_type == "turn_tool_event":
                tev = ev.get("event")
                if tev is not None:
                    entry = turn_map.setdefault(
                        t_num,
                        {"turn": t_num, "text": "", "tool_events": [], "sources": [], "streaming": True, "reviewing": False},
                    )
                    entry.setdefault("tool_events", []).append(tev)
                    if job._subscribers:
                        job.publish(
                            {
                                "type": "turn_tool_event",
                                "case_id": cid,
                                "run_index": r_idx,
                                "turn": t_num,
                                "event": tev,
                            }
                        )
            elif ev_type == "turn_sources":
                srcs = list(ev.get("sources") or [])
                entry = turn_map.setdefault(
                    t_num,
                    {"turn": t_num, "text": "", "tool_events": [], "sources": [], "streaming": True, "reviewing": False},
                )
                entry["sources"] = srcs
                if job._subscribers:
                    job.publish(
                        {
                            "type": "turn_sources",
                            "case_id": cid,
                            "run_index": r_idx,
                            "turn": t_num,
                            "sources": srcs,
                        }
                    )
            elif ev_type == "turn_completed":
                tr = ev.get("turn_record") or {}
                raw_r = tr.get("raw_response") or {}
                chunks = pending_deltas.pop((cid, r_idx, t_num), None)
                if chunks and job._subscribers:
                    joined = "".join(chunks)
                    if joined:
                        cur_text = str(
                            (turn_map.get(t_num) or {}).get("text") or raw_r.get("text") or ""
                        )
                        job.publish(
                            {
                                "type": "turn_delta",
                                "case_id": cid,
                                "run_index": r_idx,
                                "turn": t_num,
                                "delta": joined,
                                "offset": max(0, len(cur_text) - len(joined)),
                            }
                        )
                prev_entry = turn_map.get(t_num) or {}
                is_reviewing = bool(ev.get("reviewing"))
                turn_map[t_num] = {
                    **prev_entry,
                    "turn": t_num,
                    "question": str(tr.get("question") or prev_entry.get("question") or ""),
                    "expected": str(tr.get("expected") or prev_entry.get("expected") or ""),
                    "expected_answer": str(
                        tr.get("expected_answer") or prev_entry.get("expected_answer") or ""
                    ),
                    "expected_behavior": str(
                        tr.get("expected_behavior") or prev_entry.get("expected_behavior") or ""
                    ),
                    "attachments": list(
                        tr.get("attachments") or prev_entry.get("attachments") or []
                    ),
                    "text": str(raw_r.get("text") or ""),
                    "sources": list(raw_r.get("sources") or []),
                    "tool_events": list(raw_r.get("tool_events") or []),
                    "error": raw_r.get("error"),
                    "eval_review": tr.get("eval_review"),
                    "streaming": False,
                    "reviewing": is_reviewing,
                }
                if job._subscribers:
                    job.publish(
                        {
                            "type": "turn_completed",
                            "case_id": cid,
                            "run_index": r_idx,
                            "turn": t_num,
                            "text": turn_map[t_num]["text"],
                            "sources": turn_map[t_num]["sources"],
                            "tool_events": turn_map[t_num]["tool_events"],
                            "error": turn_map[t_num].get("error"),
                            "eval_review": turn_map[t_num].get("eval_review"),
                            "reviewing": is_reviewing,
                        }
                    )
            elif ev_type == "turn_review_started":
                entry = turn_map.setdefault(
                    t_num,
                    {"turn": t_num, "text": "", "tool_events": [], "sources": [], "streaming": False},
                )
                entry["reviewing"] = True
                if job._subscribers:
                    job.publish(
                        {
                            "type": "turn_review_started",
                            "case_id": cid,
                            "run_index": r_idx,
                            "turn": t_num,
                        }
                    )
            elif ev_type == "turn_reviewed":
                entry = turn_map.setdefault(
                    t_num,
                    {"turn": t_num, "text": "", "tool_events": [], "sources": [], "streaming": False},
                )
                entry["eval_review"] = ev.get("eval_review")
                entry["reviewing"] = False
                if job._subscribers:
                    job.publish(
                        {
                            "type": "turn_reviewed",
                            "case_id": cid,
                            "run_index": r_idx,
                            "turn": t_num,
                            "eval_review": entry["eval_review"],
                        }
                    )

        def _on_case_complete(run_idx: int, record: dict[str, Any]) -> None:
            cid = str(record.get("id") or "")
            if not cid:
                return
            _flush_pending_deltas((cid, int(run_idx)))
            job.active_cases.pop((cid, int(run_idx)), None)
            job.live_turns.pop((cid, int(run_idx)), None)

            conv_rev = record.get("eval_review") or {}
            st = str(conv_rev.get("status") or "PENDING").upper()
            if st not in ("PASS", "PARTIAL", "FAIL"):
                st = "PENDING"
            iter_row = {
                "case_id": cid,
                "run_index": int(run_idx),
                "status": st,
                "score": float(conv_rev.get("score") or 0.0),
                "notes": str(conv_rev.get("notes") or ""),
                "updated_at": time.time(),
            }
            job._iter_reviews.setdefault(cid, {})[int(run_idx)] = iter_row
            job.completed_iterations = sum(len(m) for m in job._iter_reviews.values())

            case_iters = [
                job._iter_reviews[cid][k] for k in sorted(job._iter_reviews[cid].keys())
            ]
            case_agg = aggregate_case_iterations(case_iters)
            all_rows = [
                row
                for m in job._iter_reviews.values()
                for k in sorted(m.keys())
                for row in (m[k],)
            ]
            target_set = (
                set(job.target_case_ids)
                if job.target_case_ids
                else (parse_case_ids_filter(job.case_ids_filter) or None)
            )
            summary = compute_run_summary_from_rows(
                job.job_id,
                all_rows,
                case_order=job.case_order,
                runs_requested=job.runs_requested,
                target_ids=target_set,
            )
            job.latest_summary = summary
            job.publish(
                {
                    "type": "case_result",
                    "case_id": cid,
                    "run_index": int(run_idx),
                    "total_runs": job.runs_requested,
                    "completed_iterations": job.completed_iterations,
                    "case_summary": case_agg,
                    "iteration_review": iter_row,
                    "summary": summary,
                }
            )

        flusher_task = asyncio.create_task(_periodic_flusher())

        try:
            clean_source_job_id = (
                req.source_job_id.strip()
                if req.source_job_id and req.source_job_id.strip()
                else None
            )
            await eval_runner.run_eval_batch(
                config=runner_cfg,
                filter_id=job.case_ids_filter or None,
                limit=req.limit,
                evaluate=not req.no_eval,
                domain_rubric=domain_rubric,
                target_turn=req.turn,
                runs=req.runs,
                db=self._db,
                suite_id=job.suite_id,
                env=job.env,
                job_id=job.job_id,
                source_job_id=clean_source_job_id,
                fixtures_dir=self._fixtures_dir,
                artifacts_dir=self._artifacts_dir,
                log_callback=_append_log,
                on_case_complete=_on_case_complete,
                on_progress=_on_progress,
                on_turn_event=_on_turn_event,
            )

            job.exit_code = 0
            job.status = "completed"
            job.finished_at = time.time()
            summary = await asyncio.to_thread(
                self._finalize_run_sync,
                job.job_id,
                job.suite_id,
                status=job.status,
                exit_code=0,
            )
            job.latest_summary = summary
            job.publish(
                {
                    "type": "done",
                    "status": job.status,
                    "exit_code": 0,
                    "suite_id": job.suite_id,
                    "summary": summary,
                }
            )
        except asyncio.CancelledError:
            job.status = "cancelled"
            job.exit_code = -2
            job.finished_at = time.time()
            _append_log("Eval run cancelled by user.")
            summary = await asyncio.to_thread(
                self._finalize_run_sync,
                job.job_id,
                job.suite_id,
                status="cancelled",
                exit_code=-2,
            )
            job.latest_summary = summary
            job.publish(
                {
                    "type": "done",
                    "status": "cancelled",
                    "exit_code": -2,
                    "suite_id": job.suite_id,
                    "summary": summary,
                }
            )
        except Exception as exc:
            job.status = "failed"
            job.exit_code = -1
            job.finished_at = time.time()
            _append_log(f"ERROR: {exc}")
            summary = await asyncio.to_thread(
                self._finalize_run_sync,
                job.job_id,
                job.suite_id,
                status="failed",
                exit_code=-1,
            )
            job.latest_summary = summary
            job.publish(
                {
                    "type": "done",
                    "status": "failed",
                    "exit_code": -1,
                    "suite_id": job.suite_id,
                    "summary": summary,
                }
            )
        finally:
            done_flag = True
            flusher_task.cancel()
            try:
                await flusher_task
            except asyncio.CancelledError:
                pass
            _flush_pending_deltas()
            job.active_cases.clear()
            job.live_turns.clear()
            await _flush_logs()
            self._prune_finished_jobs()

    def _cancel_db_run(self, job_id: str) -> dict[str, Any]:
        run_rec = self._db.get_run(job_id)
        if run_rec["status"] == "running":
            self._db.finish_run(job_id, status="cancelled", exit_code=-2)
            return {"ok": True, "job_id": job_id, "cancelling": False, "status": "cancelled"}
        return {"ok": True, "job_id": job_id, "cancelling": False, "status": run_rec["status"]}

    def cancel_job(self, job_id: str) -> dict[str, Any]:
        job = self._jobs.get(job_id)
        if job is not None:
            if job.status == "running" and job._task is not None and not job._task.done():
                job._task.cancel()
                return {"ok": True, "job_id": job_id, "cancelling": True, "status": "cancelling"}
            return {"ok": True, "job_id": job_id, "cancelling": False, "status": job.status}
        return self._cancel_db_run(job_id)

    async def acancel_job(self, job_id: str) -> dict[str, Any]:
        job = self._jobs.get(job_id)
        if job is not None:
            if job.status == "running" and job._task is not None and not job._task.done():
                job._task.cancel()
                return {"ok": True, "job_id": job_id, "cancelling": True, "status": "cancelling"}
            return {"ok": True, "job_id": job_id, "cancelling": False, "status": job.status}
        return await asyncio.to_thread(self._cancel_db_run, job_id)

    def get_job(self, job_id: str) -> EvalJob:
        if job_id in self._jobs:
            return self._jobs[job_id]
        run_rec = self._db.get_run(job_id)
        logs = self._db.get_run_logs(job_id)
        return EvalJob(
            job_id=run_rec["job_id"],
            project_id=run_rec["project_id"],
            env=run_rec["env"],
            suite_id=run_rec["suite_id"],
            command=run_rec["command"],
            name=str(run_rec.get("name") or ""),
            run_number=int(run_rec.get("run_number") or 0),
            runs_requested=run_rec.get("runs_requested", 1),
            case_ids_filter=run_rec.get("case_ids_filter", ""),
            triggered_by=run_rec.get("triggered_by", ""),
            status=run_rec["status"],
            exit_code=run_rec["exit_code"],
            started_at=run_rec["started_at"],
            finished_at=run_rec["finished_at"],
            lines=logs,
        )

    async def stream_job(self, job_id: str) -> AsyncIterator[dict[str, Any]]:
        if job_id not in self._jobs:
            job = await asyncio.to_thread(self.get_job, job_id)
            summary = await asyncio.to_thread(
                self._db.compute_run_summary, job.job_id, suite_id=job.suite_id
            )
            runs = max(1, int(job.runs_requested))
            total_cases = int(summary.get("total_cases") or 0)
            yield {
                "type": "snapshot",
                "job_id": job.job_id,
                "suite_id": job.suite_id,
                "name": job.name,
                "run_number": job.run_number,
                "status": job.status,
                "runs_requested": runs,
                "case_ids_filter": job.case_ids_filter,
                "triggered_by": job.triggered_by,
                "total_cases": total_cases,
                "total_iterations": total_cases * runs,
                "completed_iterations": int(summary.get("completed_iterations") or 0),
                "started_at": job.started_at,
                "finished_at": job.finished_at,
                "summary": summary,
                "active_cases": [],
                "live_turns": [],
                "case_results": [],
            }
            for line in job.lines:
                yield {"type": "log", "line": line}
            yield {
                "type": "done",
                "status": job.status,
                "exit_code": job.exit_code,
                "suite_id": job.suite_id,
                "summary": summary,
            }
            return

        job = self._jobs[job_id]
        q: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
        job._subscribers.add(q)
        try:
            snapshot_ev = self._build_job_snapshot(job)
            initial_lines = list(job.lines)
            is_running = job.status == "running"

            yield snapshot_ev
            for line in initial_lines:
                yield {"type": "log", "line": line}
            if not is_running:
                summary = job.latest_summary or await asyncio.to_thread(
                    self._db.compute_run_summary, job.job_id, suite_id=job.suite_id
                )
                yield {
                    "type": "done",
                    "status": job.status,
                    "exit_code": job.exit_code,
                    "suite_id": job.suite_id,
                    "summary": summary,
                }
                return
            while True:
                ev = await q.get()
                yield ev
                if ev.get("type") == "done":
                    break
        finally:
            job._subscribers.discard(q)
            self._prune_finished_jobs()

    def get_run_logs(self, job_id: str) -> dict[str, Any]:
        run_rec = self._db.get_run(job_id)
        lines = (
            list(self._jobs[job_id].lines)
            if job_id in self._jobs
            else self._db.get_run_logs(job_id)
        )
        return {**run_rec, "lines": lines}

    async def run_and_collect(
        self,
        project_or_ws: ProjectEntry | WorkspaceEntry,
        req: EvalRunRequest,
    ) -> dict[str, Any]:
        proj = _as_project(project_or_ws)
        effective_req = (
            req
            if req.triggered_by.strip()
            else req.model_copy(update={"triggered_by": "AI Assistant"})
        )
        job = await self.start_run_job(proj, effective_req)
        if job._task is not None:
            await job._task

        def _query_final() -> tuple[dict[str, Any], dict[str, Any]]:
            summary = job.latest_summary or self._db.compute_run_summary(
                job.job_id, suite_id=job.suite_id
            )
            cases_page = self._db.query_cases(
                job.suite_id,
                env=job.env,
                limit=200,
                offset=0,
                include_details=False,
                job_id=job.job_id,
            )
            return summary, cases_page

        summary, cases_page = await asyncio.to_thread(_query_final)
        rc = job.exit_code if job.exit_code is not None else (0 if job.status == "completed" else -1)
        return {
            "project_id": proj.id,
            "env": job.env,
            "repo": job.env,
            "suite_id": job.suite_id,
            "job_id": job.job_id,
            "name": job.name,
            "run_number": job.run_number,
            "runs_requested": effective_req.runs,
            "exit_code": rc,
            "summary": summary,
            "cases": cases_page["cases"],
            "logs_tail": "\n".join(job.lines[-60:]),
        }


UatService = EvalService
