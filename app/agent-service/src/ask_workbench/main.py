from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
import contextlib
import json
import logging
from pathlib import Path
import re
from typing import Any, Literal
from fastapi import FastAPI, File, Form, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel, Field, field_validator

from ag_workbench.approval_broker import ApprovalBroker
from ag_workbench.attachments import AttachmentStore
from ag_workbench.auth import AuthLoginManager
from ag_workbench.housekeeping import run_workbench_housekeeping
from ag_workbench.router import create_workbench_router, sse_format
from ag_workbench.runner import (
    ActiveTurnRegistry,
    ConversationStore,
    WorkspaceLockRegistry,
)
from ag_workbench.workspaces import browse_directories

from .agent_runner import build_workbench_hooks
from .ask_workbench_db import (
    AskWorkbenchDB,
    EnvName,
    MAX_EVAL_CONCURRENCY,
    MIN_EVAL_CONCURRENCY,
    infer_mime_type,
    slugify_id,
)
from .config import Settings, get_settings
from .deploy_service import (
    DeployMode,
    TargetEnv,
    compare_envs,
    execute_deploy,
    execute_pull,
    preview_deploy,
    preview_pull,
)
from .endpoint_resolver import detect_endpoint_target, resolve_endpoint_target_async
from .eval_runner import get_gcloud_access_token
from .eval_service import (
    EvalRunRequest,
    EvalService,
    PlaygroundChatRequest,
    PlaygroundJudgeRequest,
    PlaygroundPromoteRequest,
    PlaygroundSessionDeleteRequest,
    UpdateCaseTurnsRequest,
)
from .workspaces import ProjectEntry, ProjectRegistry, inspect_workspace_git

logger = logging.getLogger(__name__)

_EVAL_SSE_KEEPALIVE = ": keepalive\n\n"
_EVAL_SSE_KEEPALIVE_INTERVAL_SECONDS = 8.0
_EVAL_SSE_HEADERS = {
    "Cache-Control": "no-cache, no-store, no-transform",
    "Connection": "keep-alive",
    "X-Accel-Buffering": "no",
}


async def iter_eval_job_sse_chunks(
    eval_service: EvalService,
    job_id: str,
    *,
    keepalive_interval: float = _EVAL_SSE_KEEPALIVE_INTERVAL_SECONDS,
) -> AsyncIterator[str]:
    ev_iter = eval_service.stream_job(job_id).__aiter__()
    pending_next: asyncio.Task[dict[str, Any]] | None = None
    try:
        while True:
            if pending_next is None:
                pending_next = asyncio.create_task(ev_iter.__anext__())
            done, _ = await asyncio.wait(
                {pending_next},
                timeout=keepalive_interval if keepalive_interval > 0 else None,
            )
            if not done:
                yield _EVAL_SSE_KEEPALIVE
                continue
            task = pending_next
            pending_next = None
            try:
                ev = task.result()
            except StopAsyncIteration:
                break
            yield sse_format(ev)
    finally:
        if pending_next is not None and not pending_next.done():
            pending_next.cancel()
            with contextlib.suppress(asyncio.CancelledError, StopAsyncIteration, Exception):
                await pending_next
        aclose = getattr(ev_iter, "aclose", None)
        if callable(aclose):
            with contextlib.suppress(Exception):
                await aclose()


class ResolveEndpointRequest(BaseModel):
    target: str = ""
    probe: bool = True


class CreateProjectRequest(BaseModel):
    name: str
    environments: dict[str, str | None] = Field(default_factory=dict)
    active_env: EnvName | None = None
    env_endpoints: dict[str, dict[str, Any] | None] | None = None
    # Optional convenience fields
    path: str | None = None
    uat_path: str | None = None
    env: EnvName | None = None


class UpdateProjectRequest(BaseModel):
    name: str | None = None
    environments: dict[str, str | None] | None = None
    active_env: EnvName | None = None
    env_endpoints: dict[str, dict[str, Any] | None] | None = None


class UpsertSuiteRequest(BaseModel):
    env: EnvName | None = None
    suite_id: str | None = None
    name: str
    slug: str | None = None
    description: str | None = None
    config: dict[str, Any] | None = None
    rubric_md: str | None = None
    excel_mapping: dict[str, Any] | None = None
    is_default: bool | None = None


class UpdateSuiteRequest(BaseModel):
    name: str | None = None
    description: str | None = None
    config: dict[str, Any] | None = None
    rubric_md: str | None = None
    excel_mapping: dict[str, Any] | None = None
    is_default: bool | None = None


class UpsertCasesRequest(BaseModel):
    env: EnvName | None = None
    cases: list[dict[str, Any]] = Field(default_factory=list)
    replace_all: bool = False


class CaseIdsBatchRequest(BaseModel):
    case_ids: list[str] = Field(default_factory=list)
    env: EnvName | None = None


class PinRunRequest(BaseModel):
    pinned: bool


class DeployExecuteRequest(BaseModel):
    target_env: TargetEnv
    source_env: TargetEnv | None = None
    commit_message: str
    selected_files: list[str] | None = None
    include_config_py: bool = False
    deploy_mode: DeployMode = "auto"
    force_overwrite: bool = False
    force_overwrite_uat: bool | None = None


class GitPullRequest(BaseModel):
    target_env: TargetEnv
    rebase_autostash: bool = False


class UpdateAppSettingsRequest(BaseModel):
    eval_concurrency: int | None = Field(
        default=None,
        ge=MIN_EVAL_CONCURRENCY,
        le=MAX_EVAL_CONCURRENCY,
    )
    theme: Literal["light", "dark", "system"] | None = None

    @field_validator("eval_concurrency", mode="before")
    @classmethod
    def _reject_bool_eval_concurrency(cls, value: Any) -> Any:
        if isinstance(value, bool):
            raise ValueError("eval_concurrency must be an integer, not a boolean.")
        return value


async def _read_upload_with_limit(
    upload: UploadFile,
    *,
    max_bytes: int,
    chunk_size: int = 65536,
    file_label: str = "Excel file",
) -> bytes:
    chunks: list[bytes] = []
    total_bytes = 0
    limit_mb = max_bytes / (1024 * 1024)
    while chunk := await upload.read(chunk_size):
        total_bytes += len(chunk)
        if total_bytes > max_bytes:
            filename = upload.filename or "upload"
            raise HTTPException(
                status_code=413,
                detail=(
                    f"{file_label} '{filename}' exceeds the "
                    f"{limit_mb:.1f} MB ({max_bytes} bytes) size limit."
                ),
            )
        chunks.append(chunk)
    data = b"".join(chunks)
    if not data:
        raise HTTPException(status_code=400, detail=f"Uploaded {file_label.lower()} is empty.")
    return data


def create_app(settings: Settings | None = None) -> FastAPI:
    cfg = settings or get_settings()

    db = AskWorkbenchDB(cfg.workbench_db_file)
    db.mark_interrupted_runs()
    registry = ProjectRegistry(
        db,
        legacy_registry_file=cfg.workspaces_file,
        seed_defaults=True,
        default_workspaces_json=cfg.default_workspaces_json,
    )
    approval_broker = ApprovalBroker()
    eval_service = EvalService(
        db,
        templates_dir=cfg.templates_dir,
        exports_dir=cfg.exports_dir,
        fixtures_dir=cfg.eval_fixtures_dir,
        artifacts_dir=cfg.eval_artifacts_dir,
    )
    conv_store = ConversationStore(
        cfg.conversations_db_file,
        legacy_json_path=cfg.conversations_file,
    )
    turn_registry = ActiveTurnRegistry()
    workspace_locks = WorkspaceLockRegistry()
    attachment_store = AttachmentStore(
        cfg.attachments_dir,
        max_bytes=cfg.max_attachment_bytes,
    )
    cfg.sessions_dir
    auth_manager = AuthLoginManager()

    # Seed any legacy scripts/uat/ files read-only into SQLite on initial boot
    for proj in registry.list_entries():
        for env in proj.configured_envs:
            eval_service.ensure_env_seeded(proj, env)

    def _collect_workspace_paths() -> list[str]:
        paths: list[str] = []
        for proj in registry.list_entries():
            for env_path in proj.environments.values():
                if env_path and env_path.strip():
                    paths.append(env_path)
        return paths

    def _run_housekeeping_sync(active_ids: list[str] | tuple[str, ...] | set[str]) -> None:
        run_workbench_housekeeping(
            settings=cfg,
            conv_store=conv_store,
            att_store=attachment_store,
            workspace_paths=_collect_workspace_paths(),
            active_conversation_ids=active_ids,
        )

    @contextlib.asynccontextmanager
    async def _lifespan(_app: FastAPI) -> AsyncIterator[None]:
        startup_task: asyncio.Task[None] | None = None
        periodic_task: asyncio.Task[None] | None = None
        should_run = (
            cfg.resolved_retention_days > 0
            or cfg.resolved_session_retention_days > 0
            or cfg.resolved_attachment_retention_days > 0
            or cfg.resolved_max_retained_sessions > 0
        )

        async def _run_housekeeping_once() -> None:
            try:
                active_ids = turn_registry.active_conversation_ids()
                await asyncio.to_thread(_run_housekeeping_sync, active_ids)
            except asyncio.CancelledError:
                raise
            except Exception:
                logger.exception("Workbench housekeeping failed")

        if should_run:
            startup_task = asyncio.create_task(_run_housekeeping_once())
            _app.state.housekeeping_startup_task = startup_task

            interval_hours = max(0, int(cfg.housekeeping_interval_hours))
            if interval_hours > 0:
                interval_seconds = interval_hours * 3600.0

                async def _housekeeping_loop() -> None:
                    while True:
                        await asyncio.sleep(interval_seconds)
                        await _run_housekeeping_once()

                periodic_task = asyncio.create_task(_housekeeping_loop())
                _app.state.housekeeping_task = periodic_task
        else:
            _app.state.housekeeping_startup_task = None

        try:
            yield
        finally:
            for t in (periodic_task, startup_task):
                if t is not None:
                    t.cancel()
                    with contextlib.suppress(asyncio.CancelledError):
                        await t

    app = FastAPI(
        title="AskAsk* Workbench API",
        version="1.26.4",
        lifespan=_lifespan,
    )

    cors_origins = cfg.resolved_cors_origins
    cors_origin_kwargs: dict[str, Any] = (
        {"allow_origins": cors_origins}
        if cors_origins
        else {"allow_origin_regex": r"^https?://(localhost|127\.0\.0\.1)(:\d+)?$"}
    )
    app.add_middleware(
        CORSMiddleware,
        **cors_origin_kwargs,
        allow_credentials=False,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    app.state.settings = cfg
    app.state.db = db
    app.state.registry = registry
    app.state.approval_broker = approval_broker
    app.state.eval_service = eval_service
    app.state.uat_service = eval_service
    app.state.conv_store = conv_store
    app.state.turn_registry = turn_registry
    app.state.workspace_locks = workspace_locks
    app.state.attachment_store = attachment_store
    app.state.auth_manager = auth_manager

    app.include_router(
        create_workbench_router(
            settings=cfg,
            hooks=build_workbench_hooks(registry, eval_service, settings=cfg),
            approval_broker=approval_broker,
            conv_store=conv_store,
            turn_registry=turn_registry,
            workspace_locks=workspace_locks,
            attachment_store=attachment_store,
            auth_manager=auth_manager,
        )
    )

    def _get_project_or_404(project_id: str) -> ProjectEntry:
        try:
            return registry.get_entry(project_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc

    async def _browse_folders_impl(
        path: str | None = None,
        include_hidden: bool = False,
    ) -> dict[str, Any]:
        def _run() -> dict[str, Any]:
            registered = registry.all_registered_paths()
            return browse_directories(
                path,
                include_hidden=include_hidden,
                registered_paths=registered,
            )

        try:
            return await asyncio.to_thread(_run)
        except PermissionError as exc:
            raise HTTPException(status_code=403, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    # ------------------------------------------------------------------
    # App-Wide Settings
    # ------------------------------------------------------------------
    @app.get("/settings")
    async def get_app_settings() -> dict[str, Any]:
        return await asyncio.to_thread(db.get_app_settings)

    @app.patch("/settings")
    async def update_app_settings(req: UpdateAppSettingsRequest) -> dict[str, Any]:
        try:
            return await asyncio.to_thread(
                db.update_app_settings,
                eval_concurrency=req.eval_concurrency,
                theme=req.theme,
            )
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc

    # ------------------------------------------------------------------
    # Projects & Folder Browsing
    # ------------------------------------------------------------------
    @app.get("/workspaces/browse")
    async def browse_workspace_folders(
        path: str | None = Query(default=None),
        include_hidden: bool = Query(default=False),
    ) -> dict[str, Any]:
        return await _browse_folders_impl(path=path, include_hidden=include_hidden)

    @app.get("/projects/browse")
    async def browse_project_folders(
        path: str | None = Query(default=None),
        include_hidden: bool = Query(default=False),
    ) -> dict[str, Any]:
        return await _browse_folders_impl(path=path, include_hidden=include_hidden)

    @app.get("/projects")
    async def list_projects() -> dict[str, Any]:
        def _run() -> dict[str, Any]:
            return {"projects": [p.model_dump() for p in registry.list_summaries()]}

        return await asyncio.to_thread(_run)

    @app.post("/projects")
    async def create_project(req: CreateProjectRequest) -> dict[str, Any]:
        def _run() -> dict[str, Any]:
            envs: dict[str, str | None] = dict(req.environments or {})
            if req.path and req.path.strip():
                envs.setdefault(req.env or req.active_env or "dev", req.path.strip())
            if req.uat_path and req.uat_path.strip():
                envs.setdefault("uat", req.uat_path.strip())
            entry = registry.add_project(
                name=req.name,
                environments=envs,
                active_env=req.active_env or req.env,
                env_endpoints=req.env_endpoints,
            )
            for env in entry.configured_envs:
                eval_service.ensure_env_seeded(entry, env)
            return {"project": registry.summarize(entry).model_dump()}

        try:
            return await asyncio.to_thread(_run)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.get("/projects/{project_id}")
    async def get_project(project_id: str) -> dict[str, Any]:
        def _run() -> dict[str, Any]:
            entry = _get_project_or_404(project_id)
            return {"project": registry.summarize(entry).model_dump()}

        return await asyncio.to_thread(_run)

    @app.patch("/projects/{project_id}")
    async def update_project(project_id: str, req: UpdateProjectRequest) -> dict[str, Any]:
        def _run() -> dict[str, Any]:
            _get_project_or_404(project_id)
            entry = registry.update_project(
                project_id,
                name=req.name,
                environments=req.environments,
                active_env=req.active_env,
                env_endpoints=req.env_endpoints,
            )
            for env in entry.configured_envs:
                eval_service.ensure_env_seeded(entry, env)
            return {"project": registry.summarize(entry).model_dump()}

        try:
            return await asyncio.to_thread(_run)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.delete("/projects/{project_id}")
    async def delete_project(project_id: str) -> dict[str, Any]:
        deleted = await asyncio.to_thread(registry.delete_project, project_id)
        if not deleted:
            raise HTTPException(status_code=404, detail=f"Project not found: {project_id}")
        return {"ok": True, "deleted": True, "project_id": project_id}

    # ------------------------------------------------------------------
    # Git Diff, Environment Compare & Deploy / Promote
    # ------------------------------------------------------------------
    @app.get("/projects/{project_id}/git-diff")
    async def get_project_git_diff(
        project_id: str,
        env: EnvName | None = Query(default=None),
    ) -> dict[str, Any]:
        def _run() -> dict[str, Any]:
            entry = _get_project_or_404(project_id)
            target_env = env or entry.active_env
            path_str = entry.path_for_env(target_env)
            info = inspect_workspace_git(Path(path_str).expanduser())
            return {**info.model_dump(), "env": target_env}

        try:
            return await asyncio.to_thread(_run)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.get("/projects/{project_id}/compare")
    async def compare_project_envs(
        project_id: str,
        source_env: EnvName = Query(default="dev"),
        target_env: EnvName = Query(default="uat"),
        include_config_py: bool = Query(default=True),
        max_diff_chars: int = Query(default=20000, ge=1000, le=100000),
    ) -> dict[str, Any]:
        def _run() -> dict[str, Any]:
            entry = _get_project_or_404(project_id)
            return compare_envs(
                entry,
                source_env=source_env,
                target_env=target_env,
                include_config_py=include_config_py,
                max_diff_chars=max_diff_chars,
            )

        res = await asyncio.to_thread(_run)
        if "error" in res:
            raise HTTPException(status_code=400, detail=res["error"])
        return res

    @app.get("/projects/{project_id}/deploy/preview")
    async def get_deploy_preview(
        project_id: str,
        target_env: TargetEnv = Query(...),
        source_env: TargetEnv | None = Query(default=None),
        include_config_py: bool = Query(default=False),
        deploy_mode: DeployMode = Query(default="auto"),
        force_overwrite: bool = Query(default=False),
        force_overwrite_uat: bool | None = Query(default=None),
    ) -> dict[str, Any]:
        def _run() -> dict[str, Any]:
            entry = _get_project_or_404(project_id)
            overwrite = force_overwrite_uat if force_overwrite_uat is not None else force_overwrite
            prev = preview_deploy(
                entry,
                target_env=target_env,
                include_config_py=include_config_py,
                deploy_mode=deploy_mode,
                force_overwrite=overwrite,
                source_env=source_env,
            )
            return prev.model_dump()

        return await asyncio.to_thread(_run)

    @app.post("/projects/{project_id}/deploy/execute")
    async def run_deploy_execute(project_id: str, req: DeployExecuteRequest) -> dict[str, Any]:
        def _run() -> dict[str, Any]:
            entry = _get_project_or_404(project_id)
            overwrite = req.force_overwrite_uat if req.force_overwrite_uat is not None else req.force_overwrite
            res = execute_deploy(
                workspace=entry,
                target_env=req.target_env,
                commit_message=req.commit_message,
                selected_files=req.selected_files,
                include_config_py=req.include_config_py,
                deploy_mode=req.deploy_mode,
                force_overwrite=overwrite,
                source_env=req.source_env,
            )
            return res.model_dump()

        try:
            return await asyncio.to_thread(_run)
        except (ValueError, RuntimeError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.get("/projects/{project_id}/git/pull/preview")
    async def get_git_pull_preview(
        project_id: str,
        target_env: TargetEnv = Query(...),
        rebase_autostash: bool = Query(default=False),
    ) -> dict[str, Any]:
        def _run() -> dict[str, Any]:
            entry = _get_project_or_404(project_id)
            prev = preview_pull(
                entry,
                target_env=target_env,
                rebase_autostash=rebase_autostash,
            )
            return prev.model_dump()

        return await asyncio.to_thread(_run)

    @app.post("/projects/{project_id}/git/pull")
    async def run_git_pull(project_id: str, req: GitPullRequest) -> dict[str, Any]:
        def _run() -> dict[str, Any]:
            entry = _get_project_or_404(project_id)
            res = execute_pull(
                workspace=entry,
                target_env=req.target_env,
                rebase_autostash=req.rebase_autostash,
            )
            return res.model_dump()

        try:
            return await asyncio.to_thread(_run)
        except (ValueError, RuntimeError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    # ------------------------------------------------------------------
    # Eval Suites, Cases, Excel Import/Export, Batch Run & Logs
    # ------------------------------------------------------------------
    @app.get("/projects/{project_id}/eval/overview")
    async def get_eval_overview(
        project_id: str,
        env: EnvName | None = Query(default=None),
        suite_id: str | None = Query(default=None),
        job_id: str | None = Query(default=None),
        status: str = Query(default="ALL"),
        turn_filter: str = Query(default="ALL"),
        search: str = Query(default=""),
        sort_by: str = Query(default="ORDER"),
        archived: Literal["active", "archived", "all"] = Query(default="active"),
        limit: int = Query(default=200, ge=1, le=1000),
        offset: int = Query(default=0, ge=0),
    ) -> dict[str, Any]:
        def _run() -> dict[str, Any]:
            entry = _get_project_or_404(project_id)
            return eval_service.get_overview(
                entry,
                env=env,
                suite_id=suite_id,
                job_id=job_id,
                status=status,
                turn_filter=turn_filter,
                search=search,
                sort_by=sort_by,
                archived=archived,
                limit=limit,
                offset=offset,
                include_details=False,
            )

        try:
            return await asyncio.to_thread(_run)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except (ValueError, FileNotFoundError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.get("/projects/{project_id}/eval/suites")
    async def list_eval_suites(
        project_id: str,
        env: EnvName | None = Query(default=None),
        search: str = Query(default=""),
        limit: int = Query(default=50, ge=1, le=500),
        offset: int = Query(default=0, ge=0),
    ) -> dict[str, Any]:
        def _run() -> dict[str, Any]:
            entry = _get_project_or_404(project_id)
            return eval_service.list_suites(entry, env=env, search=search, limit=limit, offset=offset)

        try:
            return await asyncio.to_thread(_run)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/projects/{project_id}/eval/suites")
    async def create_or_update_eval_suite(
        project_id: str,
        req: UpsertSuiteRequest,
    ) -> dict[str, Any]:
        def _run() -> dict[str, Any]:
            entry = _get_project_or_404(project_id)
            suite = eval_service.create_or_update_suite(
                entry,
                env=req.env,
                suite_id=req.suite_id,
                name=req.name,
                slug=req.slug,
                description=req.description,
                config=req.config,
                rubric_md=req.rubric_md,
                excel_mapping=req.excel_mapping,
                is_default=req.is_default,
            )
            return {"suite": suite}

        try:
            return await asyncio.to_thread(_run)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc

    @app.get("/projects/{project_id}/eval/suites/{suite_id}")
    async def get_eval_suite(
        project_id: str,
        suite_id: str,
        env: EnvName | None = Query(default=None),
    ) -> dict[str, Any]:
        def _run() -> dict[str, Any]:
            entry = _get_project_or_404(project_id)
            suite = db.get_suite(suite_id)
            if suite["project_id"] != project_id:
                raise HTTPException(status_code=404, detail=f"Eval suite '{suite_id}' not found in project.")
            target_env = eval_service._resolve_env(entry, env) if env else entry.active_env
            eff_suite = {
                **suite,
                "config": eval_service._effective_suite_config(entry.id, target_env, suite),
            }
            return {
                "env": target_env,
                "suite": eff_suite,
                "summary": db.get_suite_summary(suite_id, env=target_env),
                "has_template_xlsx": (cfg.templates_dir / f"{suite_id}.xlsx").is_file(),
            }

        try:
            return await asyncio.to_thread(_run)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.patch("/projects/{project_id}/eval/suites/{suite_id}")
    async def patch_eval_suite(
        project_id: str,
        suite_id: str,
        req: UpdateSuiteRequest,
        env: EnvName | None = Query(default=None),
    ) -> dict[str, Any]:
        def _run() -> dict[str, Any]:
            entry = _get_project_or_404(project_id)
            existing = db.get_suite(suite_id)
            if existing["project_id"] != project_id:
                raise HTTPException(status_code=404, detail=f"Eval suite '{suite_id}' not found in project.")
            target_env = env or entry.active_env
            suite = eval_service.create_or_update_suite(
                entry,
                env=target_env,
                suite_id=suite_id,
                name=req.name if req.name is not None else existing["name"],
                description=req.description,
                config=req.config,
                rubric_md=req.rubric_md,
                excel_mapping=req.excel_mapping,
                is_default=req.is_default,
            )
            return {"suite": suite}

        try:
            return await asyncio.to_thread(_run)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.delete("/projects/{project_id}/eval/suites/{suite_id}")
    async def delete_eval_suite(project_id: str, suite_id: str) -> dict[str, Any]:
        def _run() -> dict[str, Any]:
            _get_project_or_404(project_id)
            existing = db.get_suite(suite_id)
            if existing["project_id"] != project_id:
                raise HTTPException(status_code=404, detail=f"Eval suite '{suite_id}' not found in project.")
            deleted = eval_service.delete_suite(suite_id)
            return {"ok": True, "deleted": deleted, "suite_id": suite_id}

        try:
            return await asyncio.to_thread(_run)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc

    @app.get("/projects/{project_id}/eval/suites/{suite_id}/cases")
    async def list_eval_cases(
        project_id: str,
        suite_id: str,
        env: EnvName | None = Query(default=None),
        job_id: str | None = Query(default=None),
        status: str = Query(default="ALL"),
        turn_filter: str = Query(default="ALL"),
        search: str = Query(default=""),
        sort_by: str = Query(default="ORDER"),
        archived: Literal["active", "archived", "all"] = Query(default="active"),
        limit: int = Query(default=200, ge=1, le=1000),
        offset: int = Query(default=0, ge=0),
        include_details: bool = Query(default=False),
    ) -> dict[str, Any]:
        def _run() -> dict[str, Any]:
            entry = _get_project_or_404(project_id)
            target_env = env or entry.active_env
            return eval_service.query_cases(
                entry,
                env=target_env,
                suite_id=suite_id,
                job_id=job_id,
                status=status,
                turn_filter=turn_filter,
                search=search,
                sort_by=sort_by,
                archived=archived,
                limit=limit,
                offset=offset,
                include_details=include_details,
            )

        try:
            return await asyncio.to_thread(_run)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/projects/{project_id}/eval/suites/{suite_id}/cases")
    async def upsert_eval_cases(
        project_id: str,
        suite_id: str,
        req: UpsertCasesRequest,
    ) -> dict[str, Any]:
        def _run() -> dict[str, Any]:
            entry = _get_project_or_404(project_id)
            existing = db.get_suite(suite_id)
            if existing["project_id"] != project_id:
                raise HTTPException(status_code=404, detail=f"Eval suite '{suite_id}' not found in project.")
            target_env = eval_service._resolve_env(entry, req.env) if req.env else entry.active_env
            cnt = eval_service.upsert_cases(
                suite_id, req.cases, replace_all=req.replace_all
            )
            return {
                "ok": True,
                "upserted_count": cnt,
                "summary": db.get_suite_summary(suite_id, env=target_env),
            }

        try:
            return await asyncio.to_thread(_run)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/projects/{project_id}/eval/suites/{suite_id}/cases/archive")
    async def archive_eval_cases_endpoint(
        project_id: str,
        suite_id: str,
        req: CaseIdsBatchRequest,
    ) -> dict[str, Any]:
        def _run() -> dict[str, Any]:
            entry = _get_project_or_404(project_id)
            return eval_service.archive_cases(
                entry, suite_id, req.case_ids, env=req.env
            )

        try:
            return await asyncio.to_thread(_run)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/projects/{project_id}/eval/suites/{suite_id}/cases/restore")
    async def restore_eval_cases_endpoint(
        project_id: str,
        suite_id: str,
        req: CaseIdsBatchRequest,
    ) -> dict[str, Any]:
        def _run() -> dict[str, Any]:
            entry = _get_project_or_404(project_id)
            return eval_service.restore_cases(
                entry, suite_id, req.case_ids, env=req.env
            )

        try:
            return await asyncio.to_thread(_run)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.get("/projects/{project_id}/eval/suites/{suite_id}/cases/{case_id}/history")
    async def get_eval_case_history_endpoint(
        project_id: str,
        suite_id: str,
        case_id: str,
        env: EnvName | None = Query(default=None),
        limit: int = Query(default=50, ge=1, le=200),
    ) -> dict[str, Any]:
        def _run() -> dict[str, Any]:
            entry = _get_project_or_404(project_id)
            existing = db.get_suite(suite_id)
            if existing["project_id"] != project_id:
                raise HTTPException(status_code=404, detail=f"Eval suite '{suite_id}' not found in project.")
            target_env = env or entry.active_env
            return eval_service.get_case_history(
                entry,
                case_id,
                env=target_env,
                suite_id=suite_id,
                limit=limit,
            )

        try:
            return await asyncio.to_thread(_run)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.get("/projects/{project_id}/eval/suites/{suite_id}/cases/{case_id}")
    async def get_eval_case_detail_endpoint(
        project_id: str,
        suite_id: str,
        case_id: str,
        env: EnvName | None = Query(default=None),
        job_id: str | None = Query(default=None),
    ) -> dict[str, Any]:
        def _run() -> dict[str, Any]:
            entry = _get_project_or_404(project_id)
            target_env = env or entry.active_env
            return eval_service.get_case_detail(
                entry, case_id, env=target_env, suite_id=suite_id, job_id=job_id
            )

        try:
            return await asyncio.to_thread(_run)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.patch("/projects/{project_id}/eval/suites/{suite_id}/cases/{case_id}")
    async def update_eval_case_turns_endpoint(
        project_id: str,
        suite_id: str,
        case_id: str,
        req: UpdateCaseTurnsRequest,
    ) -> dict[str, Any]:
        def _run() -> dict[str, Any]:
            entry = _get_project_or_404(project_id)
            return eval_service.update_case_turns(
                entry,
                suite_id,
                case_id,
                turns=req.turns,
                tags=req.tags,
                env=req.env,
            )

        try:
            return await asyncio.to_thread(_run)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.delete("/projects/{project_id}/eval/suites/{suite_id}/cases/{case_id}")
    async def delete_eval_case(
        project_id: str,
        suite_id: str,
        case_id: str,
        env: EnvName | None = Query(default=None),
    ) -> dict[str, Any]:
        def _run() -> dict[str, Any]:
            entry = _get_project_or_404(project_id)
            existing = db.get_suite(suite_id)
            if existing["project_id"] != project_id:
                raise HTTPException(status_code=404, detail=f"Eval suite '{suite_id}' not found in project.")
            target_env = eval_service._resolve_env(entry, env) if env else entry.active_env
            deleted = eval_service.delete_case(suite_id, case_id)
            if not deleted:
                raise HTTPException(status_code=404, detail=f"Eval case '{case_id}' not found.")
            return {
                "ok": True,
                "deleted": True,
                "summary": db.get_suite_summary(suite_id, env=target_env),
            }

        try:
            return await asyncio.to_thread(_run)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/projects/{project_id}/eval/suites/{suite_id}/playground/chat")
    async def playground_chat_stream(
        project_id: str,
        suite_id: str,
        req: PlaygroundChatRequest,
    ) -> StreamingResponse:
        entry = await asyncio.to_thread(_get_project_or_404, project_id)
        try:
            target_env = await asyncio.to_thread(
                eval_service._resolve_env, entry, req.env
            )
            await asyncio.to_thread(
                eval_service._load_playground_suite, entry, suite_id, target_env
            )
            from . import eval_runner as _er

            await asyncio.to_thread(
                _er.load_suite_eval_config, db, suite_id=suite_id, env=target_env
            )
            if not (req.question or "").strip() and not req.attachments:
                raise ValueError("Question or attachment is required.")
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except (ValueError, FileNotFoundError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        async def _gen() -> AsyncIterator[str]:
            try:
                async for ev in eval_service.stream_playground_turn(entry, suite_id, req):
                    yield sse_format(ev)
            except asyncio.CancelledError:
                return
            except Exception as exc:
                yield sse_format({"type": "error", "detail": str(exc)})

        return StreamingResponse(
            _gen(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"},
        )

    @app.delete("/projects/{project_id}/eval/suites/{suite_id}/playground/session")
    async def close_playground_session_endpoint(
        project_id: str,
        suite_id: str,
        session_id: str = Query(...),
        user_id: str | None = Query(default=None),
        env: EnvName | None = Query(default=None),
    ) -> dict[str, Any]:
        entry = await asyncio.to_thread(_get_project_or_404, project_id)
        try:
            return await eval_service.close_playground_session(
                entry,
                suite_id,
                PlaygroundSessionDeleteRequest(
                    session_id=session_id,
                    user_id=user_id,
                    env=env,
                ),
            )
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/projects/{project_id}/eval/suites/{suite_id}/playground/judge")
    async def judge_playground_turns_endpoint(
        project_id: str,
        suite_id: str,
        req: PlaygroundJudgeRequest,
    ) -> dict[str, Any]:
        entry = await asyncio.to_thread(_get_project_or_404, project_id)
        try:
            return await eval_service.judge_playground_turns(entry, suite_id, req)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/projects/{project_id}/eval/suites/{suite_id}/playground/promote")
    async def promote_playground_case_endpoint(
        project_id: str,
        suite_id: str,
        req: PlaygroundPromoteRequest,
    ) -> dict[str, Any]:
        def _run() -> dict[str, Any]:
            entry = _get_project_or_404(project_id)
            return eval_service.promote_playground_case(entry, suite_id, req)

        try:
            return await asyncio.to_thread(_run)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except FileExistsError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/projects/{project_id}/eval/inspect-xlsx")
    async def inspect_xlsx_upload(
        project_id: str,
        file: UploadFile = File(...),
        sheet: str | None = Form(default=None),
    ) -> dict[str, Any]:
        await asyncio.to_thread(_get_project_or_404, project_id)
        content = await _read_upload_with_limit(file, max_bytes=cfg.resolved_max_xlsx_bytes)
        try:
            return await asyncio.to_thread(
                eval_service.inspect_xlsx_bytes,
                content,
                file.filename or "upload.xlsx",
                sheet_name=sheet,
            )
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/projects/{project_id}/eval/import-xlsx")
    async def import_xlsx_upload(
        project_id: str,
        file: UploadFile = File(...),
        env: EnvName | None = Form(default=None),
        suite_name: str | None = Form(default=None),
        suite_id: str | None = Form(default=None),
        mapping_json: str | None = Form(default=None),
        config_json: str | None = Form(default=None),
        rubric_md: str | None = Form(default=None),
        replace_all: bool = Form(default=True),
    ) -> dict[str, Any]:
        entry = await asyncio.to_thread(_get_project_or_404, project_id)
        content = await _read_upload_with_limit(file, max_bytes=cfg.resolved_max_xlsx_bytes)
        try:
            mapping = json.loads(mapping_json) if mapping_json and mapping_json.strip() else None
            config_obj = json.loads(config_json) if config_json and config_json.strip() else None
        except json.JSONDecodeError as exc:
            raise HTTPException(status_code=400, detail=f"Invalid JSON field: {exc}") from exc

        try:
            return await asyncio.to_thread(
                eval_service.import_xlsx_bytes,
                entry,
                env=env,
                content=content,
                filename=file.filename or "eval_suite.xlsx",
                suite_name=suite_name,
                suite_id=suite_id,
                mapping=mapping,
                config=config_obj,
                rubric_md=rubric_md,
                replace_all=replace_all,
            )
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/projects/{project_id}/eval/import-legacy")
    async def import_legacy_eval(
        project_id: str,
        env: EnvName | None = Query(default=None),
        force: bool = Query(default=False),
    ) -> dict[str, Any]:
        def _run() -> dict[str, Any]:
            entry = _get_project_or_404(project_id)
            return eval_service.import_legacy_from_repo(
                entry, env=env, only_if_empty=not force
            )

        try:
            return await asyncio.to_thread(_run)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/projects/{project_id}/eval/run")
    async def start_eval_run(project_id: str, req: EvalRunRequest) -> dict[str, Any]:
        entry = await asyncio.to_thread(_get_project_or_404, project_id)
        try:
            job = await eval_service.start_run_job(entry, req)
            return {
                "job_id": job.job_id,
                "suite_id": job.suite_id,
                "name": job.name,
                "run_number": job.run_number,
                "env": job.env,
                "runs_requested": job.runs_requested,
                "triggered_by": job.triggered_by,
                "command": job.command,
            }
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except (ValueError, FileNotFoundError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/eval/resolve-endpoint")
    async def resolve_eval_endpoint(req: ResolveEndpointRequest) -> dict[str, Any]:
        raw = req.target.strip()
        try:
            detected = detect_endpoint_target(raw)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        should_probe = req.probe and (
            detected.needs_remote_resolution
            or detected.target_kind == "vertex_agent_engine"
        )
        if not should_probe:
            return {"ok": True, "resolved": detected.to_dict()}

        async def _token_provider() -> str:
            return await asyncio.to_thread(get_gcloud_access_token)

        try:
            resolved = await resolve_endpoint_target_async(
                raw,
                fetch_remote=True,
                probe_metadata=True,
                async_token_provider=_token_provider,
            )
            return {"ok": True, "resolved": resolved.to_dict()}
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except RuntimeError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.get("/eval/jobs/{job_id}/stream")
    async def stream_eval_job(job_id: str) -> StreamingResponse:
        try:
            await asyncio.to_thread(eval_service.get_job, job_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc

        return StreamingResponse(
            iter_eval_job_sse_chunks(eval_service, job_id),
            media_type="text/event-stream",
            headers=_EVAL_SSE_HEADERS,
        )

    @app.post("/eval/jobs/{job_id}/cancel")
    async def cancel_eval_job(job_id: str) -> dict[str, Any]:
        try:
            return await eval_service.acancel_job(job_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc

    @app.get("/eval/jobs/{job_id}")
    async def get_eval_job_logs(job_id: str) -> dict[str, Any]:
        try:
            return await asyncio.to_thread(eval_service.get_run_logs, job_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc

    @app.get("/projects/{project_id}/eval/suites/{suite_id}/runs")
    async def list_eval_suite_runs(
        project_id: str,
        suite_id: str,
        env: EnvName | None = Query(default=None),
        limit: int = Query(default=30, ge=1, le=200),
    ) -> dict[str, Any]:
        def _run() -> dict[str, Any]:
            _get_project_or_404(project_id)
            suite = db.get_suite(suite_id)
            if suite["project_id"] != project_id:
                raise HTTPException(status_code=404, detail=f"Eval suite '{suite_id}' not found in project.")
            return {"runs": db.list_runs(suite_id, limit=limit, env=env)}

        try:
            return await asyncio.to_thread(_run)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc

    @app.get("/projects/{project_id}/eval/suites/{suite_id}/runs/compare")
    async def compare_eval_suite_runs(
        project_id: str,
        suite_id: str,
        base_job_id: str = Query(...),
        target_job_id: str = Query(...),
    ) -> dict[str, Any]:
        def _run() -> dict[str, Any]:
            _get_project_or_404(project_id)
            suite = db.get_suite(suite_id)
            if suite["project_id"] != project_id:
                raise HTTPException(status_code=404, detail=f"Eval suite '{suite_id}' not found in project.")
            return db.compare_runs(suite_id, base_job_id, target_job_id)

        try:
            return await asyncio.to_thread(_run)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc

    @app.patch("/projects/{project_id}/eval/suites/{suite_id}/runs/{job_id}")
    async def pin_eval_suite_run(
        project_id: str,
        suite_id: str,
        job_id: str,
        req: PinRunRequest,
    ) -> dict[str, Any]:
        def _run() -> dict[str, Any]:
            _get_project_or_404(project_id)
            suite = db.get_suite(suite_id)
            if suite["project_id"] != project_id:
                raise HTTPException(status_code=404, detail=f"Eval suite '{suite_id}' not found in project.")
            run_rec = db.get_run(job_id)
            if run_rec["suite_id"] != suite_id:
                raise HTTPException(status_code=404, detail=f"Eval run '{job_id}' not found in suite.")
            updated = db.set_run_pinned(job_id, req.pinned)
            return {"ok": True, "run": updated}

        try:
            return await asyncio.to_thread(_run)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc

    @app.delete("/projects/{project_id}/eval/suites/{suite_id}/runs/{job_id}")
    async def delete_eval_suite_run(
        project_id: str,
        suite_id: str,
        job_id: str,
    ) -> dict[str, Any]:
        def _run() -> dict[str, Any]:
            _get_project_or_404(project_id)
            suite = db.get_suite(suite_id)
            if suite["project_id"] != project_id:
                raise HTTPException(status_code=404, detail=f"Eval suite '{suite_id}' not found in project.")
            run_rec = db.get_run(job_id)
            if run_rec["suite_id"] != suite_id:
                raise HTTPException(status_code=404, detail=f"Eval run '{job_id}' not found in suite.")
            if run_rec["status"] == "running":
                raise HTTPException(status_code=409, detail="Cannot delete an active running eval job. Cancel it first.")
            deleted = db.delete_run(job_id)
            return {"ok": True, "deleted": deleted, "job_id": job_id}

        try:
            return await asyncio.to_thread(_run)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc

    @app.get("/projects/{project_id}/eval/suites/{suite_id}/export-csv")
    async def export_eval_csv(
        project_id: str,
        suite_id: str,
        env: EnvName | None = Query(default=None),
        job_id: str | None = Query(default=None),
        run_index: int | None = Query(default=None, ge=1),
        case_id: str | None = Query(default=None),
    ) -> FileResponse:
        def _export() -> Path:
            entry = _get_project_or_404(project_id)
            target_env = env or entry.active_env
            return eval_service.export_csv(
                entry,
                env=target_env,
                suite_id=suite_id,
                job_id=job_id,
                run_index=run_index,
                case_id=case_id,
            )

        try:
            csv_path = await asyncio.to_thread(_export)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        parts = [suite_id]
        if case_id and case_id.strip():
            parts.append(slugify_id(case_id.strip(), fallback="case"))
        if job_id and job_id.strip():
            parts.append(job_id.strip())
        dl_name = f"{'_'.join(parts)}_eval_results.csv"
        return FileResponse(
            path=csv_path,
            filename=dl_name,
            media_type="text/csv; charset=utf-8",
        )

    @app.get("/projects/{project_id}/eval/suites/{suite_id}/export-xlsx")
    async def export_eval_xlsx(
        project_id: str,
        suite_id: str,
        env: EnvName | None = Query(default=None),
        job_id: str | None = Query(default=None),
        run_index: int | None = Query(default=None, ge=1),
    ) -> FileResponse:
        def _export() -> Path:
            entry = _get_project_or_404(project_id)
            target_env = env or entry.active_env
            return eval_service.export_xlsx(
                entry,
                env=target_env,
                suite_id=suite_id,
                job_id=job_id,
                run_index=run_index,
            )

        try:
            xlsx_path = await asyncio.to_thread(_export)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        suite_meta = db.get_suite(suite_id)
        src_xlsx = str(suite_meta.get("source_xlsx_name") or "").strip()
        base_stem = Path(src_xlsx).stem if src_xlsx else suite_id
        dl_name = f"{base_stem}_{job_id}_eval_updated.xlsx" if job_id else f"{base_stem}_eval_updated.xlsx"
        return FileResponse(
            path=xlsx_path,
            filename=dl_name,
            media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        )

    # ------------------------------------------------------------------
    # Multimodal Eval Fixtures & Inspected Output Artifacts
    # ------------------------------------------------------------------
    @app.post("/projects/{project_id}/eval/fixtures")
    async def upload_eval_fixture(
        project_id: str,
        file: UploadFile = File(...),
        suite_id: str | None = Form(default=None),
    ) -> dict[str, Any]:
        await asyncio.to_thread(_get_project_or_404, project_id)
        content = await _read_upload_with_limit(
            file,
            max_bytes=cfg.max_attachment_bytes,
            file_label="Attachment file",
        )
        try:
            meta = await asyncio.to_thread(
                eval_service.save_fixture,
                content=content,
                filename=file.filename or "attachment",
                project_id=project_id,
                suite_id=suite_id,
                mime_type=file.content_type,
            )
            return {"ok": True, "fixture": meta}
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.get("/projects/{project_id}/eval/fixtures")
    async def list_project_eval_fixtures(
        project_id: str,
        suite_id: str | None = Query(default=None),
    ) -> dict[str, Any]:
        await asyncio.to_thread(_get_project_or_404, project_id)
        items = await asyncio.to_thread(
            eval_service.list_fixtures,
            project_id=project_id,
            suite_id=suite_id,
        )
        return {"fixtures": items}

    @app.get("/eval/fixtures")
    async def list_eval_fixtures(
        project_id: str | None = Query(default=None),
        suite_id: str | None = Query(default=None),
    ) -> dict[str, Any]:
        items = await asyncio.to_thread(
            eval_service.list_fixtures,
            project_id=project_id,
            suite_id=suite_id,
        )
        return {"fixtures": items}

    @app.get("/eval/fixtures/{fixture_id}")
    async def get_eval_fixture(fixture_id: str) -> FileResponse:
        try:
            file_path, meta = await asyncio.to_thread(eval_service.get_fixture_file, fixture_id)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        return FileResponse(
            path=file_path,
            filename=meta.get("name") or file_path.name,
            media_type=meta.get("mime_type") or infer_mime_type(file_path.name),
            headers={"X-Content-Type-Options": "nosniff"},
        )

    @app.delete("/eval/fixtures/{fixture_id}")
    async def delete_eval_fixture(fixture_id: str) -> dict[str, Any]:
        try:
            deleted = await asyncio.to_thread(eval_service.delete_fixture, fixture_id)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        if not deleted:
            raise HTTPException(status_code=404, detail=f"Fixture not found: {fixture_id}")
        return {"ok": True, "deleted": True, "fixture_id": fixture_id}

    @app.get("/eval/artifacts/{suite_id}/{artifact_path:path}")
    async def get_eval_artifact(
        suite_id: str,
        artifact_path: str,
        download: bool = Query(default=False),
    ) -> FileResponse:
        clean_suite = (suite_id or "").strip()
        if not clean_suite or not re.fullmatch(r"[a-zA-Z0-9._-]+", clean_suite):
            raise HTTPException(status_code=400, detail="Invalid suite_id.")
        rel_parts = Path(artifact_path).parts
        if not rel_parts or any(part in ("..", "") for part in rel_parts):
            raise HTTPException(status_code=403, detail="Invalid artifact path.")

        base_dir = (cfg.eval_artifacts_dir / clean_suite).resolve()
        target = (base_dir / artifact_path).resolve()
        if not target.is_relative_to(base_dir):
            raise HTTPException(status_code=403, detail="Path traversal blocked.")
        if not target.is_file():
            raise HTTPException(status_code=404, detail="Artifact not found.")

        media_type = infer_mime_type(target.name)
        headers: dict[str, str] = {"X-Content-Type-Options": "nosniff"}
        if media_type == "text/html" and not download:
            headers["Content-Security-Policy"] = (
                "default-src 'self' 'unsafe-inline' data: blob:; "
                "img-src 'self' data: blob: https:; "
                "style-src 'self' 'unsafe-inline'; "
                "script-src 'self' 'unsafe-inline';"
            )
            return FileResponse(
                path=target,
                media_type="text/html; charset=utf-8",
                headers=headers,
            )
        if download:
            return FileResponse(
                path=target,
                filename=target.name,
                media_type=media_type,
                headers=headers,
            )
        return FileResponse(
            path=target,
            media_type=media_type,
            headers=headers,
        )

    return app


app = create_app()
