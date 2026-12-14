from __future__ import annotations

import subprocess
from pathlib import Path
import pytest

from ask_workbench.deploy_service import (
    compare_envs,
    execute_deploy,
    execute_pull,
    preview_deploy,
    preview_pull,
)
from ask_workbench.workspaces import ProjectEntry


def _git(cwd: Path, *args: str) -> str:
    res = subprocess.run(
        ["git", "-C", str(cwd), *args],
        capture_output=True,
        text=True,
        check=True,
    )
    return res.stdout.strip()


def _init_monorepo(tmp_path: Path, name: str, env_project: str) -> tuple[Path, Path]:
    bare = tmp_path / f"{name}_origin.git"
    subprocess.run(["git", "init", "--bare", "-b", "main", str(bare)], check=True, capture_output=True)

    repo = tmp_path / name
    repo.mkdir()
    _git(repo, "init", "-b", "main")
    _git(repo, "config", "user.email", "test@example.com")
    _git(repo, "config", "user.name", "Test User")
    _git(repo, "remote", "add", "origin", str(bare))

    svc = repo / "sample-agent-service"
    (svc / "src").mkdir(parents=True)
    (svc / "src" / "config.py").write_text(f'PROJECT_ID = "{env_project}"\n', encoding="utf-8")
    (svc / "src" / "prompt.py").write_text('SYSTEM_PROMPT = "v1"\n', encoding="utf-8")
    (svc / "scripts" / "uat" / "results").mkdir(parents=True)
    (svc / "scripts" / "uat" / "results" / "uat_results.json").write_text("[]", encoding="utf-8")

    sibling = repo / "other-service"
    sibling.mkdir(parents=True)
    (sibling / "main.py").write_text("print('other')\n", encoding="utf-8")

    _git(repo, "add", ".")
    _git(repo, "commit", "-m", "init")
    _git(repo, "push", "-u", "origin", "main")
    return repo, bare


def test_deploy_to_dev_scopes_strictly_to_service_and_pushes(tmp_path: Path) -> None:
    dev_repo, dev_bare = _init_monorepo(tmp_path, "dev_monorepo", "demo-project-dev")
    uat_repo, _ = _init_monorepo(tmp_path, "uat_monorepo", "demo-project-uat")

    (dev_repo / "sample-agent-service" / "src" / "prompt.py").write_text(
        'SYSTEM_PROMPT = "v2 fixed"\n', encoding="utf-8"
    )
    (dev_repo / "sample-agent-service" / "scripts" / "uat" / "results" / "uat_results.json").write_text(
        '[{"id": "Q1"}]', encoding="utf-8"
    )
    (dev_repo / "sample-agent-service" / ".ag-artifacts").mkdir(parents=True)
    (dev_repo / "sample-agent-service" / ".ag-artifacts" / "widget.html").write_text(
        "<div>ephemeral</div>", encoding="utf-8"
    )
    (dev_repo / "other-service" / "main.py").write_text("print('dirty sibling')\n", encoding="utf-8")

    proj = ProjectEntry(
        id="sample-agent",
        name="Sample Agent",
        active_env="dev",
        environments={
            "dev": str(dev_repo / "sample-agent-service"),
            "uat": str(uat_repo / "sample-agent-service"),
        },
    )

    prev = preview_deploy(proj, "dev")
    assert prev.can_deploy is True
    assert prev.mode == "direct_push"
    assert [f.path for f in prev.changed_files] == ["src/prompt.py"]
    assert "other-service" not in prev.diff
    assert ".ag-artifacts" not in prev.diff

    res = execute_deploy(proj, "dev", "fix(sample-agent-service): update prompt v2")
    assert res.ok is True
    assert res.commit_sha
    assert res.pushed_files == ["src/prompt.py"]

    sibling_status = _git(dev_repo, "status", "--porcelain", "--", "other-service")
    assert "other-service/main.py" in sibling_status

    pushed_files = _git(dev_bare, "show", "--name-only", "--pretty=format:", "main")
    assert "sample-agent-service/src/prompt.py" in pushed_files
    assert "other-service/main.py" not in pushed_files
    assert "uat_results.json" not in pushed_files
    assert ".ag-artifacts" not in pushed_files


def test_deploy_to_uat_and_prod_promotes_while_protecting_config_py(tmp_path: Path) -> None:
    sbx_repo, _ = _init_monorepo(tmp_path, "sbx_monorepo", "demo-project-sbx")
    dev_repo, dev_bare = _init_monorepo(tmp_path, "dev_monorepo", "demo-project-dev")
    uat_repo, uat_bare = _init_monorepo(tmp_path, "uat_monorepo", "demo-project-uat")
    prod_repo, prod_bare = _init_monorepo(tmp_path, "prod_monorepo", "demo-project-prod")

    # Feature branch in SBX is allowed to push directly
    _git(sbx_repo, "checkout", "-b", "feat/sbx-exp")
    (sbx_repo / "sample-agent-service" / "src" / "prompt.py").write_text(
        'SYSTEM_PROMPT = "v2 fixed"\n', encoding="utf-8"
    )
    (sbx_repo / "sample-agent-service" / "src" / "new_helper.py").write_text(
        "def helper(): return 42\n", encoding="utf-8"
    )

    proj = ProjectEntry(
        id="sample-agent",
        name="Sample Agent",
        active_env="sbx",
        environments={
            "sbx": str(sbx_repo / "sample-agent-service"),
            "dev": str(dev_repo / "sample-agent-service"),
            "uat": str(uat_repo / "sample-agent-service"),
            "prod": str(prod_repo / "sample-agent-service"),
        },
    )

    # SBX direct push works on non-main feature branch
    sbx_prev = preview_deploy(proj, "sbx")
    assert sbx_prev.can_deploy is True
    assert sbx_prev.branch == "feat/sbx-exp"

    # Promote SBX -> DEV
    dev_promo_prev = preview_deploy(proj, "dev", deploy_mode="promote", source_env="sbx")
    assert dev_promo_prev.can_deploy is True
    assert dev_promo_prev.source_env == "sbx"
    assert {f.path for f in dev_promo_prev.changed_files} == {"src/prompt.py", "src/new_helper.py"}
    assert [f.path for f in dev_promo_prev.protected_files] == ["src/config.py"]

    res_dev = execute_deploy(
        proj, "dev", "feat: promote sbx->dev", deploy_mode="promote", source_env="sbx"
    )
    assert res_dev.ok is True
    assert "v2 fixed" in _git(dev_bare, "show", "main:sample-agent-service/src/prompt.py")
    assert "demo-project-dev" in _git(dev_bare, "show", "main:sample-agent-service/src/config.py")

    # Promote DEV -> UAT
    prev_uat = preview_deploy(proj, "uat")
    assert prev_uat.can_deploy is True
    assert prev_uat.mode == "promote_from_dev"
    res_uat = execute_deploy(proj, "uat", "fix: promote v2 from dev to uat")
    assert res_uat.ok is True
    assert "v2 fixed" in _git(uat_bare, "show", "main:sample-agent-service/src/prompt.py")
    assert "demo-project-uat" in _git(uat_bare, "show", "main:sample-agent-service/src/config.py")

    # Promote UAT -> PROD
    prev_prod = preview_deploy(proj, "prod")
    assert prev_prod.can_deploy is True
    assert prev_prod.source_env == "uat"
    assert prev_prod.mode == "promote"
    res_prod = execute_deploy(proj, "prod", "release: promote uat->prod")
    assert res_prod.ok is True
    assert "v2 fixed" in _git(prod_bare, "show", "main:sample-agent-service/src/prompt.py")
    assert "demo-project-prod" in _git(prod_bare, "show", "main:sample-agent-service/src/config.py")

    cmp = compare_envs(proj, source_env="uat", target_env="prod", include_config_py=False)
    assert cmp["in_sync"] is True


def test_deploy_refuses_non_main_branch_for_dev_uat_prod(tmp_path: Path) -> None:
    dev_repo, _ = _init_monorepo(tmp_path, "dev_monorepo", "demo-project-dev")
    _git(dev_repo, "checkout", "-b", "feature/test")
    (dev_repo / "sample-agent-service" / "src" / "prompt.py").write_text("changed\n", encoding="utf-8")

    proj = ProjectEntry(
        id="sample-agent",
        name="Sample Agent",
        active_env="dev",
        environments={"dev": str(dev_repo / "sample-agent-service")},
    )
    prev = preview_deploy(proj, "dev")
    assert prev.can_deploy is False
    assert "main" in (prev.blocking_reason or "")
    with pytest.raises(ValueError, match="main"):
        execute_deploy(proj, "dev", "should fail")


def test_preview_deploy_includes_source_branch_and_target_only_files(tmp_path: Path) -> None:
    sbx_repo, _ = _init_monorepo(tmp_path, "sbx_monorepo", "demo-project-sbx")
    uat_repo, _ = _init_monorepo(tmp_path, "uat_monorepo", "demo-project-uat")

    _git(sbx_repo, "checkout", "-b", "feat/sbx-branch")
    (uat_repo / "sample-agent-service" / "src" / "uat_legacy_only.py").write_text(
        "LEGACY = True\n", encoding="utf-8"
    )

    proj = ProjectEntry(
        id="sample-agent",
        name="Sample Agent",
        active_env="uat",
        environments={
            "sbx": str(sbx_repo / "sample-agent-service"),
            "uat": str(uat_repo / "sample-agent-service"),
        },
    )

    # Even when source -> target has no differing files (only target_only_files),
    # preview_deploy should report source_branch and target_only_files.
    prev = preview_deploy(proj, "uat", deploy_mode="promote", source_env="sbx")
    assert prev.source_env == "sbx"
    assert prev.source_branch == "feat/sbx-branch"
    assert prev.branch == "main"
    assert prev.target_only_files == ["src/uat_legacy_only.py"]
    assert prev.can_deploy is False

    # Direct push mode leaves source_branch empty and target_only_files empty
    direct_prev = preview_deploy(proj, "sbx", deploy_mode="direct_push")
    assert direct_prev.source_branch is None
    assert direct_prev.target_only_files == []


def test_pull_fast_forward_and_up_to_date(tmp_path: Path) -> None:
    dev_repo, dev_bare = _init_monorepo(tmp_path, "dev_monorepo", "demo-project-dev")

    # Clone a second working copy to push an upstream commit into dev_bare
    upstream = tmp_path / "upstream_clone"
    subprocess.run(["git", "clone", str(dev_bare), str(upstream)], check=True, capture_output=True)
    _git(upstream, "config", "user.email", "peer@example.com")
    _git(upstream, "config", "user.name", "Peer Dev")
    (upstream / "sample-agent-service" / "src" / "prompt.py").write_text(
        'SYSTEM_PROMPT = "v3 from upstream"\n', encoding="utf-8"
    )
    (upstream / "other-service" / "main.py").write_text("print('upstream other')\n", encoding="utf-8")
    _git(upstream, "add", ".")
    _git(upstream, "commit", "-m", "feat: upstream update")
    _git(upstream, "push", "origin", "main")

    proj = ProjectEntry(
        id="sample-agent",
        name="Sample Agent",
        active_env="dev",
        environments={"dev": str(dev_repo / "sample-agent-service")},
    )

    prev = preview_pull(proj, "dev")
    assert prev.can_pull is True
    assert prev.behind_count == 1
    assert prev.ahead_count == 0
    assert prev.requires_rebase_autostash is False
    assert [f.path for f in prev.changed_files] == ["src/prompt.py"]
    assert "other-service" not in prev.diff
    assert len(prev.incoming_commits) == 1

    res = execute_pull(proj, "dev")
    assert res.ok is True
    assert res.before_sha and res.after_sha and res.before_sha != res.after_sha
    assert res.pulled_commits_count == 1
    assert res.updated_files == ["src/prompt.py"]
    assert 'v3 from upstream' in (dev_repo / "sample-agent-service" / "src" / "prompt.py").read_text(encoding="utf-8")

    after_prev = preview_pull(proj, "dev")
    assert after_prev.can_pull is False
    assert after_prev.behind_count == 0
    assert "up to date" in (after_prev.blocking_reason or "").lower()


def test_pull_requires_rebase_autostash_when_dirty_and_aborts_on_conflict(tmp_path: Path) -> None:
    dev_repo, dev_bare = _init_monorepo(tmp_path, "dev_monorepo", "demo-project-dev")

    upstream = tmp_path / "upstream_clone"
    subprocess.run(["git", "clone", str(dev_bare), str(upstream)], check=True, capture_output=True)
    _git(upstream, "config", "user.email", "peer@example.com")
    _git(upstream, "config", "user.name", "Peer Dev")
    (upstream / "sample-agent-service" / "src" / "new_from_remote.py").write_text(
        "REMOTE = True\n", encoding="utf-8"
    )
    _git(upstream, "add", ".")
    _git(upstream, "commit", "-m", "feat: add remote file")
    _git(upstream, "push", "origin", "main")

    # Local uncommitted edit on a different file
    (dev_repo / "sample-agent-service" / "src" / "prompt.py").write_text(
        'SYSTEM_PROMPT = "local wip"\n', encoding="utf-8"
    )

    proj = ProjectEntry(
        id="sample-agent",
        name="Sample Agent",
        active_env="dev",
        environments={"dev": str(dev_repo / "sample-agent-service")},
    )

    blocked = preview_pull(proj, "dev", rebase_autostash=False)
    assert blocked.can_pull is False
    assert blocked.requires_rebase_autostash is True
    assert blocked.local_dirty_files == ["src/prompt.py"]

    allowed = preview_pull(proj, "dev", rebase_autostash=True)
    assert allowed.can_pull is True
    res = execute_pull(proj, "dev", rebase_autostash=True)
    assert res.ok is True
    assert (dev_repo / "sample-agent-service" / "src" / "new_from_remote.py").is_file()
    assert 'local wip' in (dev_repo / "sample-agent-service" / "src" / "prompt.py").read_text(encoding="utf-8")

    # Now create a true diverged conflict on prompt.py and verify rebase is aborted cleanly
    (upstream / "sample-agent-service" / "src" / "prompt.py").write_text(
        'SYSTEM_PROMPT = "remote conflict"\n', encoding="utf-8"
    )
    _git(upstream, "add", ".")
    _git(upstream, "commit", "-m", "feat: conflicting remote edit")
    _git(upstream, "push", "origin", "main")

    (dev_repo / "sample-agent-service" / "src" / "prompt.py").write_text(
        'SYSTEM_PROMPT = "local commit conflict"\n', encoding="utf-8"
    )
    _git(dev_repo, "add", "sample-agent-service/src/prompt.py")
    _git(dev_repo, "commit", "-m", "local conflicting commit")

    with pytest.raises(RuntimeError, match="aborted"):
        execute_pull(proj, "dev", rebase_autostash=True)

    # Verify repo is not stuck in mid-rebase (HEAD still on main)
    assert _git(dev_repo, "rev-parse", "--abbrev-ref", "HEAD") == "main"


