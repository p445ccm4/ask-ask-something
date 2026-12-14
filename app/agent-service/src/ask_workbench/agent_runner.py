from __future__ import annotations

import asyncio
from collections import Counter
from collections.abc import Awaitable, Callable
import json
from pathlib import Path
from typing import Any
from urllib.parse import urlencode

import ag_workbench
from ag_workbench.approval_broker import ApprovalBroker
from ag_workbench.artifacts import AG_ARTIFACTS_DIR_NAME
from ag_workbench.commands import default_user_skills_paths, merge_skills_paths
from ag_workbench.config import WorkbenchSettings
from ag_workbench.router import WorkbenchHooks, WorkspaceContext
from ag_workbench.runner import (
    AVAILABLE_MODELS,
    ActiveTurnRegistry,
    ConversationStore,
    ExecutionMode,
    build_capabilities,
    build_policies as _base_build_policies,
    is_destructive_command,
)

from ag_workbench.version import resolve_workbench_version

from . import __version__, xlsx_codec
from .ask_workbench_db import VALID_ENVS, EnvName
from .config import REPO_ROOT, SKILLS_ROOT, get_settings
from .deploy_service import compare_envs as _compare_envs
from .eval_service import EvalRunRequest, EvalService
from .workspaces import (
    ProjectEntry,
    ProjectRegistry,
    WorkspaceEntry,
    _has_endpoint,
    inspect_workspace_git,
)

_BUILTIN_WORKBENCH_SKILLS_DIR = Path(ag_workbench.__file__).resolve().parent / "skills"

_ASK_READ_ONLY_TOOL_NAMES = {
    "list_eval_suites",
    "get_eval_summary",
    "query_eval_cases",
    "get_eval_case_detail",
    "inspect_xlsx_file",
    "export_xlsx_suite",
    "get_git_diff",
    "compare_envs",
}

_ASK_READ_ONLY_BLOCKED_TOOLS = {
    "create_or_update_eval_suite",
    "upsert_eval_cases",
    "import_xlsx_suite",
    "run_eval_check",
}

_ASK_DESTRUCTIVE_REASON = (
    "Remote pushes (git push), destructive deletes (rm -rf), and cloud deployments are blocked for the AI agent. "
    "Use the Deploy / Promote action in the UI to push changes."
)

__all__ = [
    "AVAILABLE_MODELS",
    "ActiveTurnRegistry",
    "ApprovalBroker",
    "ConversationStore",
    "ExecutionMode",
    "build_capabilities",
    "build_host_tools",
    "build_policies",
    "build_system_instructions",
    "build_workbench_hooks",
    "is_destructive_command",
]


def _as_project(project_or_ws: ProjectEntry | WorkspaceEntry) -> ProjectEntry:
    if isinstance(project_or_ws, ProjectEntry):
        return project_or_ws
    return project_or_ws.to_project_entry()


def _resolve_xlsx_filename(path: Path, explicit_name: str | None = None) -> str:
    """Resolve original .xlsx filename when uploaded chat attachments are stored as <id>.bin."""
    if explicit_name and explicit_name.strip():
        return Path(explicit_name.strip()).name
    if path.suffix.lower() == ".bin":
        meta_path = path.with_suffix(".meta.json")
        if meta_path.is_file():
            try:
                meta = json.loads(meta_path.read_text(encoding="utf-8"))
                raw_fn = str(meta.get("filename") or "").strip()
                if raw_fn:
                    return Path(raw_fn).name
            except Exception:
                pass
    return path.name


def _extract_iteration_signals(it: dict[str, Any]) -> dict[str, Any]:
    rev = it.get("eval_review") or {}
    status = str(rev.get("status") or "PENDING").upper()
    score = float(rev.get("score") or 0.0)
    notes = str(rev.get("notes") or "").strip()
    tools: list[str] = []
    sources: list[str] = []
    seen_sources: set[str] = set()
    errors: list[str] = []
    ans_parts: list[str] = []

    for tr in it.get("turns") or []:
        raw = tr.get("raw_response") or {}
        for tev in raw.get("tool_events") or []:
            if isinstance(tev, dict):
                tname = str(
                    tev.get("name")
                    or tev.get("tool")
                    or tev.get("tool_name")
                    or tev.get("type")
                    or ""
                ).strip()
                if tname:
                    tools.append(tname)
            elif isinstance(tev, str) and tev.strip():
                tools.append(tev.strip())
        for s in raw.get("sources") or []:
            s_clean = str(s).strip()
            if s_clean and s_clean not in seen_sources:
                seen_sources.add(s_clean)
                sources.append(s_clean)
        err = str(raw.get("error") or "").strip()
        if err:
            errors.append(err)
        txt = str(raw.get("text") or "").strip()
        if txt:
            ans_parts.append(txt)

    answer_full = "\n".join(ans_parts)
    return {
        "run_index": int(it.get("run_index") or 0),
        "status": status,
        "score": score,
        "tools": tools,
        "sources": sources,
        "error": "; ".join(errors) if errors else None,
        "answer_preview": answer_full[:240],
        "notes": notes[:240],
        "_answer_sample": answer_full[:600],
        "_notes_sample": notes[:450],
    }


def _compute_behavior_analysis(iterations: list[dict[str, Any]]) -> dict[str, Any]:
    """Compute exact status, score, tool-call, source, and behavioral cluster distributions across N runs."""
    total = len(iterations)
    if total == 0:
        return {"total_runs": 0}

    raw_digests = [_extract_iteration_signals(it) for it in iterations]
    status_counts: Counter[str] = Counter(d["status"] for d in raw_digests)
    score_counts: Counter[float] = Counter(round(float(d["score"]), 4) for d in raw_digests)
    tool_counts: Counter[tuple[str, ...]] = Counter(tuple(d["tools"]) for d in raw_digests)
    source_counts: Counter[tuple[str, ...]] = Counter(tuple(d["sources"]) for d in raw_digests)
    error_count = sum(1 for d in raw_digests if d["error"])

    clusters: dict[tuple[str, tuple[str, ...], tuple[str, ...]], dict[str, Any]] = {}
    for d in raw_digests:
        key = (d["status"], tuple(d["tools"]), tuple(d["sources"]))
        bucket = clusters.get(key)
        if bucket is None:
            bucket = {
                "status": d["status"],
                "tools": list(d["tools"]),
                "sources": list(d["sources"]),
                "count": 0,
                "sample_run_indices": [],
                "sample_answer": d["_answer_sample"],
                "sample_judge_notes": d["_notes_sample"],
            }
            clusters[key] = bucket
        bucket["count"] += 1
        if len(bucket["sample_run_indices"]) < 10:
            bucket["sample_run_indices"].append(d["run_index"])

    ordered_clusters = sorted(
        clusters.values(),
        key=lambda c: (-int(c["count"]), str(c["status"])),
    )
    for c in ordered_clusters:
        c["pct"] = round(int(c["count"]) * 100.0 / total, 2)

    return {
        "total_runs": total,
        "status_breakdown": {
            st: {"count": cnt, "pct": round(cnt * 100.0 / total, 2)}
            for st, cnt in sorted(
                status_counts.items(),
                key=lambda kv: (-kv[1], kv[0]),
            )
        },
        "score_distribution": [
            {"score": sc, "count": cnt, "pct": round(cnt * 100.0 / total, 2)}
            for sc, cnt in sorted(score_counts.items(), key=lambda kv: (-kv[1], -kv[0]))
        ],
        "tool_sequences": [
            {"tools": list(seq), "count": cnt, "pct": round(cnt * 100.0 / total, 2)}
            for seq, cnt in sorted(tool_counts.items(), key=lambda kv: (-kv[1], kv[0]))
        ],
        "source_combinations": [
            {"sources": list(srcs), "count": cnt, "pct": round(cnt * 100.0 / total, 2)}
            for srcs, cnt in sorted(source_counts.items(), key=lambda kv: (-kv[1], kv[0]))
        ],
        "error_runs": {"count": error_count, "pct": round(error_count * 100.0 / total, 2)},
        "behavior_clusters": ordered_clusters,
    }


def build_policies(
    mode: ExecutionMode,
    conversation_id: str,
    approval_broker: ApprovalBroker,
    emit_event: Callable[[dict[str, Any]], Awaitable[None]],
) -> list[Any]:
    return _base_build_policies(
        mode,
        conversation_id,
        approval_broker,
        emit_event,
        extra_read_only_tools=_ASK_READ_ONLY_TOOL_NAMES,
        read_only_blocked_tools=_ASK_READ_ONLY_BLOCKED_TOOLS,
        destructive_reason=_ASK_DESTRUCTIVE_REASON,
    )


def build_system_instructions(
    project_or_ws: ProjectEntry | WorkspaceEntry | WorkspaceContext,
    mode: ExecutionMode,
) -> str:
    mode_note = {
        "read_only": (
            "CURRENT EXECUTION MODE: READ-ONLY INSPECT. "
            "You can inspect files, git diffs, Excel workbooks (`inspect_xlsx_file`), and Eval results/logs/exports (`export_xlsx_suite`), "
            "but you MUST NOT attempt edits, suite imports/mutations, or eval runs. "
            "If the user asks to import an Excel file, modify cases, or run evaluations, politely ask them to switch the mode dropdown at the bottom of the chatbox to 'Ask before fix' or 'Auto-fix'."
        ),
        "ask_before_fix": (
            "CURRENT EXECUTION MODE: ASK-BEFORE-FIX (Human-in-the-Loop). "
            "Read/search/eval-query/Excel-inspect/export tools run automatically, while file edits, shell commands, eval suite imports/edits, and eval runs pause for user approval in the UI."
        ),
        "sandboxed_auto": (
            "CURRENT EXECUTION MODE: SANDBOXED AUTO-FIX. "
            "You may edit files inside the mounted project repositories and run local tests inside the Linux sandbox. "
            "`git push` and destructive commands remain blocked — the human user pushes via the UI Deploy / Promote modal."
        ),
        "unsandboxed_auto": (
            "CURRENT EXECUTION MODE: UNSANDBOXED AUTO-FIX. "
            "You may edit files inside the mounted project repositories and run shell commands directly on the host without the Linux sandbox or destructive-command blocks. "
            "Still let the human user push changes via the UI Deploy / Promote modal."
        ),
    }[mode]

    env_lines: list[str] = []
    repo_count = 0
    active_env_label = "DEV"
    primary_path = project_or_ws.path
    active_has_repo = bool(primary_path and primary_path.strip())
    if isinstance(project_or_ws, (ProjectEntry, WorkspaceEntry)):
        proj = _as_project(project_or_ws)
        active_env_label = proj.active_env.upper()
        primary_path = proj.environments.get(proj.active_env, "") or ""
        active_has_repo = bool(primary_path and primary_path.strip())
        for env in VALID_ENVS:
            p = proj.environments.get(env)
            ep_cfg = proj.env_endpoints.get(env)
            has_ep = _has_endpoint(ep_cfg)
            marker = " (ACTIVE)" if env == proj.active_env else ""
            if p and p.strip():
                repo_count += 1
                ep_note = " [repo + endpoint]" if has_ep else ""
                env_lines.append(f"- {env.upper()}{marker}: '{p}'{ep_note}")
            elif env in proj.configured_envs or has_ep:
                env_lines.append(f"- {env.upper()}{marker}: (endpoint-only, no local repo)")
    else:
        if primary_path and primary_path.strip():
            repo_count += 1
            env_lines.append(f"- Primary: '{project_or_ws.path}'")
        for idx, ep in enumerate(getattr(project_or_ws, "extra_paths", []) or [], 1):
            if ep and ep.strip():
                repo_count += 1
                env_lines.append(f"- Extra repo {idx}: '{ep}'")

    env_section = ""
    if repo_count > 1:
        env_section = (
            "\nMULTI-ENVIRONMENT PROJECT WORKSPACE (REPOSITORIES EDITABLE):\n"
            + "\n".join(env_lines)
            + "\n- All configured local environment repositories above are mounted as editable workspaces for built-in file tools "
            "(`view_file`, `search_directory`, `find_file`, `list_directory`, `edit_file`, `create_file`) and `run_command`.\n"
            + (
                f"- Relative paths default to the currently active {active_env_label} repository ('{primary_path}'). "
                if active_has_repo
                else f"- Active environment {active_env_label} is endpoint-only (no local repo); "
            )
            + "Always pass explicit/absolute paths when inspecting or editing files in another environment, and verify `Cwd` when running shell commands.\n"
            "- Use `compare_envs(source_env=..., target_env=...)` to diff code/config between environments that have local repos (e.g. `sbx` vs `dev`, `dev` vs `uat`, `uat` vs `prod`).\n"
            "- Remember that `src/config.py` holds environment-specific `PROJECT_ID` / bucket configuration; do not overwrite another environment's `src/config.py` unless explicitly requested.\n"
        )
    elif env_lines and repo_count == 1:
        env_section = "\nCONFIGURED PROJECT ENVIRONMENTS:\n" + "\n".join(env_lines) + "\n"
    elif env_lines:
        env_section = (
            "\nCONFIGURED PROJECT ENVIRONMENTS (ENDPOINT-ONLY):\n"
            + "\n".join(env_lines)
            + "\n- No local agent source repositories are attached to this project. Focus on Eval suites, Test Sets, Playground testing, and endpoint evaluation.\n"
        )

    location_desc = (
        f"path: '{primary_path}'"
        if active_has_repo
        else "endpoint-only, no local repository"
    )
    return (
        f"You are the AskAsk* Maintainer Agent for project '{project_or_ws.name}' "
        f"(active environment: {active_env_label}, {location_desc}).\n"
        f"{mode_note}\n"
        f"{env_section}\n"
        "SQLITE EVAL SSOT & ZERO TARGET-REPO POLLUTION RULE:\n"
        "- ALL Eval Suites, Eval Cases, Judge Rubrics, Per-Environment Endpoint Configs (`project_environments`), Run History, Iterations, and Logs are stored centrally in the workbench SQLite database (Single Source of Truth) — NOT in `<repo>/scripts/uat/`.\n"
        "- NEVER create, update, or commit `scripts/uat/*`, `.json`, `.csv`, or `.xlsx` eval files inside any target agent repository.\n"
        "- Always use the DB-backed Eval host tools (`list_eval_suites`, `get_eval_summary`, `query_eval_cases`, `get_eval_case_detail`, `inspect_xlsx_file`, `import_xlsx_suite`, `export_xlsx_suite`, `create_or_update_eval_suite`, `upsert_eval_cases`, `run_eval_check`) instead of shelling out to scripts or writing JSON files.\n"
        "- When a user attaches an Excel `.xlsx` file in chat (shown as `[Attached binary file: ... Stored at: /.../attachments/<id>.bin]`), pass that `Stored at` path directly to `inspect_xlsx_file(xlsx_path=...)` and `import_xlsx_suite(xlsx_path=...)` — the original filename, best sheet, and column mapping are resolved automatically.\n"
        "- When exporting results back to Excel, call `export_xlsx_suite(suite_id=..., job_id=...)` to generate a format-preserving `.xlsx` with LLM-as-a-Judge columns appended and share the returned markdown download link.\n"
        "- For high-iteration probability/stability analysis (e.g. `runs=100`), use `run_eval_check(case_ids=..., runs=100, concurrency=50)` and inspect the returned `behavior_analysis_by_case` breakdown (exact status %, tool-call sequence %, retrieved source %, and behavioral clusters with sample answers/notes). To inspect full transcripts of specific sample runs, pass `run_indices='1,3,16'` to `get_eval_case_detail` instead of `include_full_iterations=True` or `run_command`.\n\n"
        "ARCHITECTURE & TOOL BOUNDARIES:\n"
        "- Built-in file tools (`view_file`, `search_directory`, `find_file`, `list_directory`, `edit_file`, `create_file`) "
        "and `run_command` are strictly scoped to the configured project workspace root(s).\n"
        "- Use `attach_output_file(file_path, caption)` to deliver any file, report, or image directly to the user in the chatbox.\n"
        f"- For interactive HTML widgets/mockups, follow the `generative_ui` skill (save self-contained `.html` files under `{AG_ARTIFACTS_DIR_NAME}/` and embed compact widgets via `<agent-embed src=\"{AG_ARTIFACTS_DIR_NAME}/widget.html\"></agent-embed>` or link larger dashboards with standard markdown links).\n"
        "- When `search_web` is enabled, use it to look up up-to-date external documentation, releases, or references when needed.\n"
        "- Follow the `ask-ask-something` debugging discipline: inspect actual vs expected answer/behavior & retrieved sources (`get_eval_case_detail`) -> "
        "inspect prompts/RAG/service code -> make targeted fixes -> verify with targeted `run_eval_check(case_ids=...)` and multi-run stability check (`runs=N`, e.g. 5 or 10) -> "
        "remind/run full regression (`run_eval_check(case_ids='')`).\n"
        "- NEVER attempt `git push`. When fixes are verified, summarize the git diff and tell the user they can use Deploy / Promote in the header."
    )


def build_host_tools(
    project_or_ws: ProjectEntry | WorkspaceEntry,
    eval_service: EvalService,
    mode: ExecutionMode,
    *,
    registry: ProjectRegistry | None = None,
) -> list[Callable[..., Any]]:
    initial_proj = _as_project(project_or_ws)

    def _current_project() -> ProjectEntry:
        if registry is not None:
            try:
                return registry.get_entry(initial_proj.id)
            except KeyError:
                return initial_proj
        return initial_proj

    async def list_eval_suites(
        env: EnvName | None = None,
        search: str = "",
        limit: int = 50,
        offset: int = 0,
    ) -> dict[str, Any]:
        """List Eval Suites stored in SQLite for the active (or specified) project environment."""

        def _run() -> dict[str, Any]:
            proj = _current_project()
            try:
                res = eval_service.list_suites(proj, env=env, search=search, limit=limit, offset=offset)
                return {
                    "project": proj.name,
                    "env": env or proj.active_env,
                    **res,
                }
            except (ValueError, KeyError, FileNotFoundError) as exc:
                return {"error": str(exc), "env": env or proj.active_env}

        return await asyncio.to_thread(_run)

    async def get_eval_summary(
        env: EnvName | None = None,
        suite_id: str | None = None,
        job_id: str | None = None,
    ) -> dict[str, Any]:
        """Return overall Eval score, FAIL/PARTIAL case list, multi-run stats, endpoint config, and rubric preview from SQLite (latest or historical job_id)."""

        def _run() -> dict[str, Any]:
            proj = _current_project()
            target_env = env or proj.active_env
            try:
                overview = eval_service.get_overview(
                    proj,
                    env=target_env,
                    suite_id=suite_id,
                    job_id=job_id,
                    status="ALL",
                    limit=50,
                    offset=0,
                    include_details=False,
                )
                flagged_page = None
                active_suite = overview.get("active_suite")
                if active_suite:
                    fail_res = eval_service.query_cases(
                        proj,
                        env=target_env,
                        suite_id=active_suite["id"],
                        job_id=job_id,
                        status="FAIL",
                        limit=50,
                    )
                    partial_res = eval_service.query_cases(
                        proj,
                        env=target_env,
                        suite_id=active_suite["id"],
                        job_id=job_id,
                        status="PARTIAL",
                        limit=50,
                    )
                    flagged_page = [
                        {
                            "id": c["id"],
                            "status": c["status"],
                            "score": c["score"],
                            "notes": c["notes"],
                        }
                        for c in [*fail_res["cases"], *partial_res["cases"]]
                    ]
                return {
                    "project": proj.name,
                    "env": target_env,
                    "suites_total": overview["suites_total"],
                    "active_suite": active_suite,
                    "selected_job_id": overview.get("selected_job_id"),
                    "has_config": overview["has_config"],
                    "has_questions": overview["has_questions"],
                    "has_results": overview["has_results"],
                    "summary": overview["summary"],
                    "flagged_cases": flagged_page or [],
                    "rubric_preview": (overview.get("rubric_preview") or "")[:3000],
                }
            except (ValueError, KeyError, FileNotFoundError) as exc:
                return {"error": str(exc), "env": target_env}

        return await asyncio.to_thread(_run)

    async def query_eval_cases(
        env: EnvName | None = None,
        suite_id: str | None = None,
        job_id: str | None = None,
        status: str = "ALL",
        turn_filter: str = "ALL",
        search: str = "",
        sort_by: str = "ORDER",
        limit: int = 50,
        offset: int = 0,
    ) -> dict[str, Any]:
        """Search/filter paginated eval cases in SQLite by status (ALL, or comma-separated PASS/PARTIAL/FAIL/PENDING), turn_filter (ALL/SINGLE/MULTI), optional historical job_id, or search keyword."""

        def _run() -> dict[str, Any]:
            proj = _current_project()
            target_env = env or proj.active_env
            try:
                res = eval_service.query_cases(
                    proj,
                    env=target_env,
                    suite_id=suite_id,
                    job_id=job_id,
                    status=status,
                    turn_filter=turn_filter,
                    search=search,
                    sort_by=sort_by,
                    limit=limit,
                    offset=offset,
                    include_details=False,
                )
                return {"project": proj.name, "env": target_env, **res}
            except (ValueError, KeyError, FileNotFoundError) as exc:
                return {"error": str(exc), "env": target_env}

        return await asyncio.to_thread(_run)

    async def get_eval_case_detail(
        case_id: str,
        env: EnvName | None = None,
        suite_id: str | None = None,
        job_id: str | None = None,
        run_indices: str = "",
        include_full_iterations: bool = False,
    ) -> dict[str, Any]:
        """Fetch turn questions, expected answers/behaviors, actual answers, retrieved sources, judge reviews, multi-run iterations, and exact behavior_analysis percentages for an eval case ID (e.g. 'Q4'). Pass comma-separated run_indices (e.g. '1,3,16,55') to inspect full transcripts of specific runs out of a large multi-run batch."""

        def _run() -> dict[str, Any]:
            proj = _current_project()
            target_env = env or proj.active_env
            try:
                res = eval_service.get_case_detail(
                    proj, case_id, env=target_env, suite_id=suite_id, job_id=job_id
                )
                case_obj = res.get("case")
                if isinstance(case_obj, dict):
                    iters = list(case_obj.get("iterations") or [])
                    if len(iters) >= 1:
                        ba = _compute_behavior_analysis(iters)
                        res["behavior_analysis"] = ba
                        case_obj["behavior_analysis"] = ba
                    wanted_runs: set[int] = set()
                    if run_indices and run_indices.strip():
                        for tok in run_indices.split(","):
                            tok = tok.strip().lstrip("rR#")
                            if tok.isdigit():
                                wanted_runs.add(int(tok))
                    if wanted_runs:
                        case_obj = dict(case_obj)
                        case_obj["iterations"] = [
                            it for it in iters if int(it.get("run_index") or 0) in wanted_runs
                        ]
                        case_obj["filtered_run_indices"] = sorted(wanted_runs)
                        res["case"] = case_obj
                    elif len(iters) > 15 and not include_full_iterations:
                        case_obj = dict(case_obj)
                        case_obj["iterations"] = [
                            {
                                k: v
                                for k, v in _extract_iteration_signals(it).items()
                                if not k.startswith("_")
                            }
                            for it in iters
                        ]
                        case_obj["iterations_compacted"] = True
                        res["case"] = case_obj
                return res
            except (ValueError, FileNotFoundError, KeyError) as exc:
                return {"error": str(exc), "env": target_env, "case_id": case_id}

        return await asyncio.to_thread(_run)

    async def inspect_xlsx_file(
        xlsx_path: str,
        sheet_name: str | None = None,
        sample_rows: int = 6,
    ) -> dict[str, Any]:
        """Inspect sheets, sample rows, and auto-detected column mapping of an attached or local .xlsx workbook."""

        def _run() -> dict[str, Any]:
            p = Path(xlsx_path).expanduser()
            if not p.is_file():
                return {"error": f"Excel file not found: {p}"}
            try:
                orig_name = _resolve_xlsx_filename(p)
                info = xlsx_codec.inspect_workbook(
                    p, sheet_name=sheet_name, sample_rows=sample_rows, filename=orig_name
                )
                suggested = xlsx_codec.auto_detect_mapping(p, sheet_name=sheet_name)
                return {**info, "suggested_mapping": suggested}
            except Exception as exc:
                return {"error": str(exc)}

        return await asyncio.to_thread(_run)

    async def export_xlsx_suite(
        suite_id: str | None = None,
        env: EnvName | None = None,
        job_id: str | None = None,
        run_index: int | None = None,
    ) -> dict[str, Any]:
        """Export an eval suite's results into a format-preserving copy of its original .xlsx workbook with LLM-as-a-Judge columns populated/appended, returning a download URL."""

        def _run() -> dict[str, Any]:
            proj = _current_project()
            target_env = env or proj.active_env
            try:
                out_path = eval_service.export_xlsx(
                    proj,
                    env=target_env,
                    suite_id=suite_id,
                    job_id=job_id,
                    run_index=run_index,
                )
                resolved_sid = suite_id
                if not resolved_sid:
                    ov = eval_service.get_overview(proj, env=target_env, limit=1)
                    resolved_sid = (ov.get("active_suite") or {}).get("id") or ""
                suite_meta = eval_service.db.get_suite(resolved_sid)
                src_xlsx = str(suite_meta.get("source_xlsx_name") or "").strip()
                base_stem = Path(src_xlsx).stem if src_xlsx else resolved_sid
                dl_name = (
                    f"{base_stem}_{job_id}_eval_updated.xlsx"
                    if job_id
                    else f"{base_stem}_eval_updated.xlsx"
                )
                q_params: dict[str, Any] = {"env": target_env}
                if job_id and job_id.strip():
                    q_params["job_id"] = job_id.strip()
                if run_index is not None:
                    q_params["run_index"] = int(run_index)
                download_url = (
                    f"/api/projects/{proj.id}/eval/suites/{resolved_sid}/export-xlsx?"
                    + urlencode(q_params)
                )
                return {
                    "ok": True,
                    "suite_id": resolved_sid,
                    "filename": dl_name,
                    "download_url": download_url,
                    "size_bytes": out_path.stat().st_size,
                }
            except Exception as exc:
                return {"error": str(exc), "env": target_env}

        return await asyncio.to_thread(_run)

    async def get_git_diff(env: EnvName | None = None) -> dict[str, Any]:
        """Inspect branch, modified files, and unified git diff for the active (or specified: sbx/dev/uat/prod) repository."""

        def _run() -> dict[str, Any]:
            proj = _current_project()
            target_env = (env or proj.active_env).lower()
            try:
                path_str = proj.path_for_env(target_env)
            except ValueError as exc:
                return {"error": str(exc), "env": target_env}
            info = inspect_workspace_git(Path(path_str).expanduser())
            return {**info.model_dump(), "env": target_env}

        return await asyncio.to_thread(_run)

    async def compare_envs(
        source_env: EnvName = "dev",
        target_env: EnvName = "uat",
        include_config_py: bool = True,
        max_diff_chars: int = 20000,
    ) -> dict[str, Any]:
        """Compare code/config files and unified diffs between any two configured project environments (sbx, dev, uat, prod)."""

        def _run() -> dict[str, Any]:
            proj = _current_project()
            return _compare_envs(
                proj,
                source_env=source_env,
                target_env=target_env,
                include_config_py=include_config_py,
                max_diff_chars=max_diff_chars,
            )

        return await asyncio.to_thread(_run)

    async def create_or_update_eval_suite(
        name: str,
        env: EnvName | None = None,
        suite_id: str | None = None,
        description: str | None = None,
        config: dict[str, Any] | None = None,
        rubric_md: str | None = None,
        is_default: bool | None = None,
    ) -> dict[str, Any]:
        """Create or update an Eval Suite's Judge config, domain rubric, or metadata directly in SQLite (never writes to target repo). Note: target agent endpoints are normally configured per-environment on the project (`Project Settings -> Environments`)."""

        def _run() -> dict[str, Any]:
            proj = _current_project()
            try:
                suite = eval_service.create_or_update_suite(
                    proj,
                    env=env,
                    suite_id=suite_id,
                    name=name,
                    description=description,
                    config=config,
                    rubric_md=rubric_md,
                    is_default=is_default,
                )
                return {"ok": True, "suite": suite}
            except (ValueError, KeyError) as exc:
                return {"error": str(exc)}

        return await asyncio.to_thread(_run)

    async def upsert_eval_cases(
        suite_id: str,
        cases: list[dict[str, Any]],
        env: EnvName | None = None,
        replace_all: bool = False,
    ) -> dict[str, Any]:
        """Insert or update eval test cases (with single/multi-turn questions, expected_answer, expected_behavior) directly in SQLite."""

        def _run() -> dict[str, Any]:
            proj = _current_project()
            target_env = env or proj.active_env
            try:
                suite = eval_service.db.get_suite(suite_id)
                if suite["project_id"] != proj.id:
                    return {
                        "error": f"Eval suite '{suite_id}' does not belong to {proj.name}."
                    }
                cnt = eval_service.upsert_cases(suite_id, cases, replace_all=replace_all)
                return {
                    "ok": True,
                    "suite_id": suite_id,
                    "upserted_count": cnt,
                    "summary": eval_service.db.get_suite_summary(
                        suite_id, env=target_env
                    ),
                }
            except (ValueError, KeyError) as exc:
                return {"error": str(exc)}

        return await asyncio.to_thread(_run)

    async def import_xlsx_suite(
        xlsx_path: str,
        suite_name: str | None = None,
        env: EnvName | None = None,
        suite_id: str | None = None,
        mapping: dict[str, Any] | None = None,
        source_filename: str | None = None,
    ) -> dict[str, Any]:
        """Import an Excel (.xlsx) test sheet (including chat attachments at .data/attachments/<id>.bin) directly into SQLite and store its template centrally for format-preserving export."""

        def _run() -> dict[str, Any]:
            proj = _current_project()
            p = Path(xlsx_path).expanduser()
            if not p.is_file():
                return {"error": f"Excel file not found: {p}"}
            try:
                resolved_filename = _resolve_xlsx_filename(p, source_filename)
                res = eval_service.import_xlsx_bytes(
                    proj,
                    env=env,
                    content=p.read_bytes(),
                    filename=resolved_filename,
                    suite_name=suite_name,
                    suite_id=suite_id,
                    mapping=mapping,
                )
                return {
                    "ok": True,
                    "suite_id": res["suite"]["id"],
                    "suite_name": res["suite"]["name"],
                    "sheet": res["sheet"],
                    "excel_mapping": res["excel_mapping"],
                    "imported_cases": res["imported_cases"],
                    "total_turns": res["total_turns"],
                    "skipped_empty_rows": res["skipped_empty_rows"],
                }
            except Exception as exc:
                return {"error": str(exc)}

        return await asyncio.to_thread(_run)

    async def run_eval_check(
        case_ids: str = "",
        turn: int | None = None,
        runs: int = 1,
        concurrency: int | None = None,
        limit: int | None = None,
        env: EnvName | None = None,
        suite_id: str | None = None,
    ) -> dict[str, Any]:
        """Run Eval batch against the configured endpoint in SQLite for the active (or specified) environment. Pass case_ids (a JSON array string like '["ID 1", "ID 2"]' when IDs contain commas, a single exact case ID, or comma-separated IDs) for targeted debugging, runs=N (e.g. 100) for concurrent stability/behavior analysis, or leave case_ids empty for full suite regression."""
        proj = _current_project()
        effective_concurrency = concurrency
        if effective_concurrency is None and runs >= 25:
            def _check_suite_conc() -> int | None:
                try:
                    target_env = env or proj.active_env
                    s = (
                        eval_service.db.get_suite(suite_id)
                        if suite_id
                        else eval_service.db.get_default_or_first_suite(proj.id, target_env)
                    )
                    cur_c = int(float((s or {}).get("config", {}).get("concurrency") or 10))
                    return 25 if cur_c < 25 else None
                except Exception:
                    return 25

            effective_concurrency = await asyncio.to_thread(_check_suite_conc)

        req = EvalRunRequest(
            suite_id=suite_id,
            case_ids=case_ids,
            turn=turn,
            runs=runs,
            concurrency=effective_concurrency,
            limit=limit,
            env=env,
            triggered_by="AI Assistant",
        )
        res = await eval_service.run_and_collect(proj, req)
        summary_obj = res.get("summary")
        if isinstance(summary_obj, dict):
            per_run = summary_obj.get("per_run")
            if isinstance(per_run, list) and len(per_run) > 20:
                summary_copy = dict(summary_obj)
                summary_copy["per_run_total_count"] = len(per_run)
                summary_copy["per_run"] = per_run[:10]
                res["summary"] = summary_copy
        if runs > 1 and isinstance(res.get("cases"), list) and 1 <= len(res["cases"]) <= 5:
            def _attach_behaviors() -> dict[str, Any]:
                by_case: dict[str, Any] = {}
                for c in res["cases"]:
                    cid = str(c.get("id") or "")
                    if not cid:
                        continue
                    try:
                        det = eval_service.db.get_case_detail(
                            res["suite_id"], cid, job_id=res["job_id"]
                        )
                        by_case[cid] = _compute_behavior_analysis(list(det.get("iterations") or []))
                    except Exception:
                        pass
                return by_case

            res["behavior_analysis_by_case"] = await asyncio.to_thread(_attach_behaviors)
        return res

    repo_envs = [e for e in VALID_ENVS if initial_proj.has_repo(e)]
    tools: list[Callable[..., Any]] = [
        list_eval_suites,
        get_eval_summary,
        query_eval_cases,
        get_eval_case_detail,
        inspect_xlsx_file,
        export_xlsx_suite,
    ]
    if repo_envs:
        tools.append(get_git_diff)
    if len(repo_envs) >= 2:
        tools.append(compare_envs)
    if mode != "read_only":
        tools.extend(
            [
                create_or_update_eval_suite,
                upsert_eval_cases,
                import_xlsx_suite,
                run_eval_check,
            ]
        )
    return tools


def build_workbench_hooks(
    registry: ProjectRegistry,
    eval_service: EvalService,
    settings: WorkbenchSettings | None = None,
) -> WorkbenchHooks:
    def _resolve_ws(project_id: str) -> WorkspaceContext:
        entry = registry.get_entry(project_id)
        primary_path = (entry.environments.get(entry.active_env) or "").strip()
        if not primary_path:
            for env in VALID_ENVS:
                candidate = (entry.environments.get(env) or "").strip()
                if candidate:
                    primary_path = candidate
                    break
        if not primary_path:
            base_data_dir = (
                Path(settings.data_dir)
                if (settings is not None and getattr(settings, "data_dir", None))
                else get_settings().data_dir
            )
            sandbox_dir = (base_data_dir / "endpoint_workspaces" / entry.id).resolve()
            sandbox_dir.mkdir(parents=True, exist_ok=True)
            primary_path = str(sandbox_dir)
        primary_resolved = Path(primary_path).expanduser().resolve()

        extra_paths: list[str] = []
        seen: set[Path] = {primary_resolved}
        for env in VALID_ENVS:
            raw = entry.environments.get(env)
            if not raw or not raw.strip():
                continue
            resolved = Path(raw).expanduser().resolve()
            if resolved.is_dir() and resolved not in seen:
                seen.add(resolved)
                extra_paths.append(str(resolved))

        return WorkspaceContext(
            id=entry.id,
            name=entry.name,
            path=primary_path,
            extra_paths=extra_paths,
        )

    def _build_sys_instructions(ws: WorkspaceContext, mode: ExecutionMode) -> str:
        try:
            entry = registry.get_entry(ws.id)
            return build_system_instructions(entry, mode)
        except KeyError:
            return build_system_instructions(ws, mode)

    def _build_tools(ws: WorkspaceContext, mode: ExecutionMode) -> list[Callable[..., Any]]:
        entry = registry.get_entry(ws.id)
        return build_host_tools(entry, eval_service, mode, registry=registry)

    def _resolve_skills(_ws: WorkspaceContext | None) -> list[str]:
        configured = settings.resolved_skills_paths if settings is not None else []
        builtin_skills = (
            [_BUILTIN_WORKBENCH_SKILLS_DIR]
            if _BUILTIN_WORKBENCH_SKILLS_DIR.is_dir()
            else []
        )
        return merge_skills_paths(
            [SKILLS_ROOT] if SKILLS_ROOT.is_dir() else [],
            configured,
            builtin_skills,
            default_user_skills_paths(),
            existing_only=True,
        )

    async def _on_mutated(ws: WorkspaceContext) -> dict[str, Any]:
        def _collect_git() -> dict[str, Any]:
            env_git: dict[str, Any] = {}
            active_git: dict[str, Any] | None = None
            uat_git_dump: dict[str, Any] | None = None
            try:
                entry = registry.get_entry(ws.id)
                for env in entry.configured_envs:
                    raw_p = entry.environments.get(env)
                    if not raw_p or not raw_p.strip():
                        continue
                    p = Path(raw_p).expanduser()
                    info = inspect_workspace_git(p).model_dump()
                    env_git[env] = info
                    if env == entry.active_env:
                        active_git = info
                    if env == "uat":
                        uat_git_dump = info
            except KeyError:
                active_git = inspect_workspace_git(Path(ws.path)).model_dump()
                if ws.extra_paths:
                    uat_git_dump = inspect_workspace_git(Path(ws.extra_paths[0])).model_dump()

            return {
                "type": "git_diff_updated",
                "workspace_id": ws.id,
                "project_id": ws.id,
                "git": active_git,
                "env_git": env_git,
                "uat_git": uat_git_dump,
            }

        return await asyncio.to_thread(_collect_git)

    host_info = resolve_workbench_version(repo_root=REPO_ROOT)

    return WorkbenchHooks(
        resolve_workspace=_resolve_ws,
        build_system_instructions=_build_sys_instructions,
        build_host_tools=_build_tools,
        extra_read_only_tool_names=set(_ASK_READ_ONLY_TOOL_NAMES),
        read_only_blocked_tools=set(_ASK_READ_ONLY_BLOCKED_TOOLS),
        skills_paths=[str(SKILLS_ROOT)] if SKILLS_ROOT.is_dir() else [],
        resolve_skills_paths=_resolve_skills,
        destructive_reason=_ASK_DESTRUCTIVE_REASON,
        on_turn_mutated=_on_mutated,
        host_name="AskAsk* Workbench",
        host_version=__version__,
        host_commit=host_info.commit,
    )
