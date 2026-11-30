from __future__ import annotations

import json
import os
import shutil
import stat
import subprocess
from pathlib import Path

APP_DIR = Path(__file__).resolve().parents[2]


def _write_exe(path: Path, content: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8")
    path.chmod(path.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)


def _prepare_ask_launcher_fixture(tmp_path: Path) -> tuple[Path, Path, Path]:
    app = tmp_path / "app"
    (app / "agent-service").mkdir(parents=True)
    (app / "web").mkdir(parents=True)
    (app / "vendor" / "antigravity-workbench" / "scripts").mkdir(parents=True)
    (app / "vendor" / "antigravity-workbench" / "backend" / "src").mkdir(parents=True)
    logs = tmp_path / "logs"
    logs.mkdir()
    fake_bin = tmp_path / "bin"
    fake_bin.mkdir()

    shutil.copy2(APP_DIR / "dev.sh", app / "dev.sh")
    shutil.copy2(APP_DIR / "prod.sh", app / "prod.sh")
    shutil.copy2(
        APP_DIR / "vendor" / "antigravity-workbench" / "scripts" / "artifact_registry.sh",
        app / "vendor" / "antigravity-workbench" / "scripts" / "artifact_registry.sh",
    )

    _write_exe(app / "setup_mounts.sh", "#!/usr/bin/env bash\nexit 0\n")

    _write_exe(
        app / "agent-service" / ".venv" / "bin" / "python",
        f"""#!/usr/bin/env python3
import json, os, sys, time
with open({str(logs / "python_calls.jsonl")!r}, "a", encoding="utf-8") as f:
    f.write(json.dumps({{
        "argv": sys.argv[1:],
        "PYTHONPATH": os.environ.get("PYTHONPATH", ""),
        "UV_PYTHON_INSTALL_DIR": os.environ.get("UV_PYTHON_INSTALL_DIR", ""),
        "NODE_OPTIONS": os.environ.get("NODE_OPTIONS", ""),
    }}) + "\\n")
time.sleep(0.35)
""",
    )

    _write_exe(
        app / "web" / "node_modules" / ".bin" / "next",
        f"""#!/usr/bin/env python3
import json, os, sys, time
with open({str(logs / "next_calls.jsonl")!r}, "a", encoding="utf-8") as f:
    f.write(json.dumps({{
        "argv": sys.argv[1:],
        "NODE_OPTIONS": os.environ.get("NODE_OPTIONS", ""),
    }}) + "\\n")
time.sleep(0.35)
""",
    )

    _write_exe(
        fake_bin / "uv",
        f"""#!/usr/bin/env bash
printf 'uv %s\\n' "$*" >> "{logs / "forbidden_wrappers.log"}"
exit 99
""",
    )
    _write_exe(
        fake_bin / "npm",
        f"""#!/usr/bin/env bash
printf 'npm %s\\n' "$*" >> "{logs / "forbidden_wrappers.log"}"
exit 98
""",
    )

    (app / "web" / ".next").mkdir(parents=True)
    (app / "web" / ".next" / "BUILD_ID").write_text("test-build-id\n", encoding="utf-8")

    return app, fake_bin, logs


def _base_env(tmp_path: Path, fake_bin: Path, extra: dict[str, str] | None = None) -> dict[str, str]:
    home = tmp_path / "home"
    home.mkdir(exist_ok=True)
    python_dir = str(Path(os.sys.executable).parent)
    env = {
        "HOME": str(home),
        "PATH": f"{fake_bin}:{python_dir}:/usr/bin:/bin",
        "CLOUD_SHELL": "true",
        "NEXT_PUBLIC_BASE_PATH": "",
    }
    if extra:
        env.update(extra)
    return env


def test_ask_dev_sh_launches_python_m_uvicorn_and_next_without_wrappers(tmp_path: Path) -> None:
    app, fake_bin, logs = _prepare_ask_launcher_fixture(tmp_path)
    res = subprocess.run(
        [str(app / "dev.sh")],
        env=_base_env(tmp_path, fake_bin),
        capture_output=True,
        text=True,
        timeout=10,
    )
    assert res.returncode == 0, f"stdout={res.stdout}\nstderr={res.stderr}"
    assert not (logs / "forbidden_wrappers.log").exists()

    py_calls = [
        json.loads(line)
        for line in (logs / "python_calls.jsonl").read_text(encoding="utf-8").splitlines()
    ]
    assert py_calls[0]["argv"] == [
        "-m",
        "uvicorn",
        "ask_workbench.main:app",
        "--host",
        "127.0.0.1",
        "--port",
        "8000",
        "--reload",
        "--reload-dir",
        "src",
    ]
    assert py_calls[0]["UV_PYTHON_INSTALL_DIR"] == ""
    assert str(app / "agent-service" / "src") in py_calls[0]["PYTHONPATH"]
    assert str(app / "vendor" / "antigravity-workbench" / "backend" / "src") in py_calls[0]["PYTHONPATH"]

    next_calls = [
        json.loads(line)
        for line in (logs / "next_calls.jsonl").read_text(encoding="utf-8").splitlines()
    ]
    assert next_calls[0]["argv"] == ["dev", "--hostname", "0.0.0.0", "--port", "3000"]
    assert "--max-old-space-size=768" in next_calls[0]["NODE_OPTIONS"]


def test_ask_dev_sh_preserves_existing_node_max_old_space_size(tmp_path: Path) -> None:
    app, fake_bin, logs = _prepare_ask_launcher_fixture(tmp_path)
    res = subprocess.run(
        [str(app / "dev.sh")],
        env=_base_env(
            tmp_path,
            fake_bin,
            {"NODE_OPTIONS": "--max-old-space-size=2048"},
        ),
        capture_output=True,
        text=True,
        timeout=10,
    )
    assert res.returncode == 0, f"stdout={res.stdout}\nstderr={res.stderr}"
    next_calls = [
        json.loads(line)
        for line in (logs / "next_calls.jsonl").read_text(encoding="utf-8").splitlines()
    ]
    assert next_calls[0]["NODE_OPTIONS"] == "--max-old-space-size=2048"


def test_ask_prod_sh_no_build_launches_python_m_uvicorn_and_next_start_without_wrappers(
    tmp_path: Path,
) -> None:
    app, fake_bin, logs = _prepare_ask_launcher_fixture(tmp_path)
    res = subprocess.run(
        [str(app / "prod.sh"), "--no-build"],
        env=_base_env(tmp_path, fake_bin),
        capture_output=True,
        text=True,
        timeout=10,
    )
    assert res.returncode == 0, f"stdout={res.stdout}\nstderr={res.stderr}"
    assert not (logs / "forbidden_wrappers.log").exists()

    py_calls = [
        json.loads(line)
        for line in (logs / "python_calls.jsonl").read_text(encoding="utf-8").splitlines()
    ]
    assert py_calls[0]["argv"] == [
        "-m",
        "uvicorn",
        "ask_workbench.main:app",
        "--host",
        "127.0.0.1",
        "--port",
        "8000",
    ]
    assert py_calls[0]["UV_PYTHON_INSTALL_DIR"] == ""

    next_calls = [
        json.loads(line)
        for line in (logs / "next_calls.jsonl").read_text(encoding="utf-8").splitlines()
    ]
    assert next_calls[0]["argv"] == ["start", "--hostname", "0.0.0.0", "--port", "3000"]
    assert next_calls[0]["NODE_OPTIONS"] == ""
