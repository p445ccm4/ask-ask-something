from __future__ import annotations

import os
from pathlib import Path
from pydantic_settings import SettingsConfigDict

from ag_workbench.config import WorkbenchSettings

# app/agent-service/src/ask_workbench/config.py -> parents[4] is ask-ask-something root
AGENT_SERVICE_DIR = Path(__file__).resolve().parents[2]
APP_DIR = AGENT_SERVICE_DIR.parent
REPO_ROOT = APP_DIR.parent
SKILLS_ROOT = REPO_ROOT / "skills"


class Settings(WorkbenchSettings):
    model_config = SettingsConfigDict(
        env_file=str(AGENT_SERVICE_DIR / ".env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    agent_service_port: int = 8000
    data_dir: Path = AGENT_SERVICE_DIR / ".data"
    max_xlsx_bytes: int | None = None

    @property
    def resolved_max_xlsx_bytes(self) -> int:
        if self.max_xlsx_bytes is not None:
            return max(1, int(self.max_xlsx_bytes))
        return max(1, int(self.max_attachment_bytes))

    @property
    def workbench_db_file(self) -> Path:
        return self.data_dir / "ask_workbench.db"

    @property
    def templates_dir(self) -> Path:
        return self.data_dir / "templates"

    @property
    def exports_dir(self) -> Path:
        return self.data_dir / "exports"

    @property
    def eval_fixtures_dir(self) -> Path:
        return self.data_dir / "eval_fixtures"

    @property
    def eval_artifacts_dir(self) -> Path:
        return self.data_dir / "eval_artifacts"


def get_settings() -> Settings:
    kwargs: dict[str, object] = {}
    data_override = os.environ.get("ASK_WORKBENCH_DATA_DIR")
    if data_override:
        kwargs["data_dir"] = Path(data_override)
    if "GEMINI_DIR" in os.environ:
        gemini_override = os.environ.get("GEMINI_DIR", "").strip()
        kwargs["gemini_dir"] = Path(gemini_override).expanduser() if gemini_override else None
    else:
        kwargs["gemini_dir"] = Path.home() / ".gemini"
    return Settings(**kwargs)  # type: ignore[arg-type]
