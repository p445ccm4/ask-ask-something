#!/usr/bin/env python3
"""
eval_runner.py - Generic multi-turn concurrent Eval batch runner with LLM-as-a-Judge.

Executes single-turn or multi-turn test cases across arbitrary N runs (1x, 5x, 10x, ...)
against any HTTP/SSE AI agent endpoint concurrently, evaluates each turn with Gemini
LLM-as-a-Judge (core rubric + optional suite domain rubric), and persists every
(job_id, run_index, case_id) iteration directly into AskWorkbenchDB (or legacy JSON).
"""

from __future__ import annotations

import argparse
import asyncio
import base64
from collections.abc import AsyncIterator, Awaitable, Callable, Sequence
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
import importlib.util
import json
import os
from pathlib import Path
import random
import re
import socket
import statistics
import subprocess
import sys
import time
from typing import Any, TypeVar
from urllib.parse import quote, unquote, urlparse

import httpx

from .ask_workbench_db import (
    AskWorkbenchDB,
    DEFAULT_EVAL_CONCURRENCY,
    _EVALUATED_STATUSES,
    infer_mime_type,
    merge_env_endpoint_into_config,
    merge_expected_fields,
    normalize_attachments,
    resolve_case_ids_filter,
    score_from_status,
    serialize_case_ids_filter,
    slugify_id,
    strip_suite_concurrency,
)
from .config import get_settings
from .endpoint_resolver import detect_endpoint_target, resolve_endpoint_target_async
from .pptx_inspector import (
    extract_html_embedded_images,
    extract_html_preview_metadata,
    inspect_pptx_file,
)

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(line_buffering=True)

_orig_getaddrinfo = socket.getaddrinfo
_dns_cache: dict[tuple[Any, ...], Any] = {}


def _cached_getaddrinfo(*args: Any, **kwargs: Any) -> Any:
    """Cache DNS resolutions with brief retry to avoid transient lookup failures under concurrency."""
    key = (args, tuple(sorted(kwargs.items())))
    if key in _dns_cache:
        return _dns_cache[key]
    last_exc: Exception | None = None
    for attempt in range(4):
        try:
            res = _orig_getaddrinfo(*args, **kwargs)
            if res:
                _dns_cache[key] = res
            return res
        except socket.gaierror as exc:
            last_exc = exc
            time.sleep(0.5 * (attempt + 1))
    if last_exc is not None:
        raise last_exc
    return _orig_getaddrinfo(*args, **kwargs)


socket.getaddrinfo = _cached_getaddrinfo  # type: ignore[assignment]

DEFAULT_CONCURRENCY = DEFAULT_EVAL_CONCURRENCY
DEFAULT_JUDGE_MODEL = "gemini-4-argon"
DEFAULT_JUDGE_LOCATION = "global"
DEFAULT_TIMEOUT_SECONDS = 180.0

RETRYABLE_ERROR_MARKERS = (
    "401",
    "429",
    "RESOURCE_EXHAUSTED",
    "500",
    "502",
    "503",
    "504",
    "Temporary failure in name resolution",
    "Errno -3",
    "Name or service not known",
    "ConnectError",
    "ConnectTimeout",
    "ReadTimeout",
    "RemoteProtocolError",
    "Server disconnected",
)

_cached_token: str | None = None
_token_timestamp: float = 0.0
_cached_access_token: str | None = None
_access_token_timestamp: float = 0.0
_TOKEN_TTL_SECONDS = 2700.0
_auth_env_synced: bool = False
_judge_client: Any = None
_judge_client_created_at: float = 0.0
_JUDGE_CLIENT_TTL_SECONDS = 600.0
_token_lock: asyncio.Lock | None = None
_access_token_lock: asyncio.Lock | None = None
_judge_lock: asyncio.Lock | None = None


def _get_token_lock() -> asyncio.Lock:
    global _token_lock
    if _token_lock is None:
        _token_lock = asyncio.Lock()
    return _token_lock


def _get_access_token_lock() -> asyncio.Lock:
    global _access_token_lock
    if _access_token_lock is None:
        _access_token_lock = asyncio.Lock()
    return _access_token_lock


def _get_judge_lock() -> asyncio.Lock:
    global _judge_lock
    if _judge_lock is None:
        _judge_lock = asyncio.Lock()
    return _judge_lock


_T = TypeVar("_T")


class _RetryableCallError(RuntimeError):
    """Internal marker exception carrying optional Retry-After hint for _run_with_retry."""

    def __init__(self, message: str, *, retry_after_s: float | None = None) -> None:
        super().__init__(message)
        self.retry_after_s = retry_after_s


class _RateLimiter:
    """Lightweight async RPS pacer and shared 429 cooldown gate."""

    def __init__(self, rps: float = 0.0) -> None:
        self._min_interval = 1.0 / rps if rps > 0 else 0.0
        self._lock = asyncio.Lock()
        self._next_allowed = 0.0
        self._cooldown_until = 0.0

    def notify_cooldown(self, delay_seconds: float) -> None:
        """Pause new dispatches across all callers briefly after any worker hits 429."""
        if delay_seconds <= 0:
            return
        until = time.monotonic() + min(120.0, float(delay_seconds))
        if until > self._cooldown_until:
            self._cooldown_until = until

    async def acquire(self) -> None:
        while True:
            now = time.monotonic()
            if self._cooldown_until > now:
                await asyncio.sleep(self._cooldown_until - now)
                continue
            if self._min_interval <= 0:
                return
            async with self._lock:
                now = time.monotonic()
                if self._cooldown_until > now:
                    wait_s = self._cooldown_until - now
                    need_retry = True
                else:
                    target = max(now, self._next_allowed)
                    self._next_allowed = target + self._min_interval
                    wait_s = target - now
                    need_retry = False
            if wait_s > 0:
                await asyncio.sleep(wait_s)
            if not need_retry:
                return


def _is_retryable_error(error_message: str | None) -> bool:
    if not error_message:
        return False
    return any(marker in error_message for marker in RETRYABLE_ERROR_MARKERS)


def _is_rate_limit_error(
    error_message: str | None, retry_after_s: float | None = None
) -> bool:
    if retry_after_s is not None:
        return True
    if not error_message:
        return False
    return "429" in error_message or "RESOURCE_EXHAUSTED" in error_message


def _compute_backoff_delay(
    attempt: int,
    *,
    base_seconds: float = 2.0,
    cap_seconds: float = 45.0,
    retry_after_s: float | None = None,
) -> float:
    """Compute exponential backoff with full jitter, honoring any Retry-After lower bound."""
    exp_cap = max(0.5, min(cap_seconds, base_seconds * (2**max(0, attempt))))
    floor = min(0.5, exp_cap)
    backoff = random.uniform(floor, exp_cap)
    if retry_after_s is not None:
        backoff = max(backoff, retry_after_s)
    return backoff


def _extract_retry_after_from_exception(exc: BaseException) -> float | None:
    explicit = getattr(exc, "retry_after_s", None)
    if isinstance(explicit, (int, float)):
        return float(explicit)
    resp = getattr(exc, "response", None)
    headers = getattr(resp, "headers", None) if resp is not None else None
    if headers is not None:
        return _parse_retry_after(headers)
    return None


async def _run_with_retry(
    attempt_fn: Callable[[int], Awaitable[_T]],
    *,
    max_retries: int,
    base_seconds: float = 2.0,
    cap_seconds: float = 45.0,
    rate_limiter: _RateLimiter | None = None,
    semaphore: asyncio.Semaphore | None = None,
) -> _T:
    """Execute an async operation with shared rate-limit pacing, cooldown, and exponential full-jitter retries."""
    attempts = max(1, int(max_retries))
    for attempt in range(attempts):
        if rate_limiter is not None:
            await rate_limiter.acquire()
        try:
            if semaphore is not None:
                async with semaphore:
                    return await attempt_fn(attempt)
            return await attempt_fn(attempt)
        except Exception as exc:
            err_msg = str(exc) or exc.__class__.__name__
            retry_after_s = _extract_retry_after_from_exception(exc)
            if _is_retryable_error(err_msg) and attempt < attempts - 1:
                backoff = _compute_backoff_delay(
                    attempt,
                    base_seconds=base_seconds,
                    cap_seconds=cap_seconds,
                    retry_after_s=retry_after_s,
                )
                if rate_limiter is not None and _is_rate_limit_error(
                    err_msg, retry_after_s
                ):
                    cooldown_s = (
                        retry_after_s
                        if retry_after_s is not None
                        else min(15.0, max(1.0, backoff * 0.5))
                    )
                    rate_limiter.notify_cooldown(cooldown_s)
                await asyncio.sleep(backoff)
                continue
            raise
    raise RuntimeError("Max retries exceeded")


def _extract_path(obj: Any, path: str | None) -> Any:
    """Resolve a dot-separated field path (supporting list indices) from a nested dict/list."""
    if not path or obj is None:
        return None
    cur = obj
    for part in path.split("."):
        if isinstance(cur, dict) and part in cur:
            cur = cur[part]
        elif isinstance(cur, list) and part.isdigit():
            idx = int(part)
            if 0 <= idx < len(cur):
                cur = cur[idx]
            else:
                return None
        else:
            return None
    return cur


def _sync_cloudshell_auth_env(force: bool = False) -> None:
    """Discover active Cloud Shell CLOUDSDK_CONFIG / ADC from user terminal processes or /tmp."""
    global _auth_env_synced
    if _auth_env_synced and not force:
        return
    _auth_env_synced = True

    if not Path("/proc").is_dir():
        return

    uid = os.getuid()
    candidate_configs: list[str] = []
    candidate_ports: list[str] = []
    candidate_adcs: list[str] = []

    proc_dirs: list[tuple[float, Path]] = []
    for p in Path("/proc").iterdir():
        if p.name.isdigit():
            try:
                st = p.stat()
                if st.st_uid == uid:
                    proc_dirs.append((st.st_mtime, p))
            except Exception:
                pass
    proc_dirs.sort(key=lambda x: x[0], reverse=True)

    for _, p in proc_dirs:
        try:
            raw_env = (p / "environ").read_bytes().split(b"\x00")
            env_map: dict[str, str] = {}
            for entry in raw_env:
                if b"=" in entry:
                    k, v = entry.split(b"=", 1)
                    env_map[k.decode("utf-8", errors="ignore")] = v.decode(
                        "utf-8", errors="ignore"
                    )
            cfg = env_map.get("CLOUDSDK_CONFIG")
            if cfg and Path(cfg).is_dir() and cfg not in candidate_configs:
                candidate_configs.append(cfg)
            port = env_map.get("DEVSHELL_CLIENT_PORT")
            if port and port not in candidate_ports:
                candidate_ports.append(port)
            adc = env_map.get("GOOGLE_APPLICATION_CREDENTIALS")
            if adc and Path(adc).is_file() and adc not in candidate_adcs:
                candidate_adcs.append(adc)
        except Exception:
            continue

    tmp_dirs: list[tuple[float, Path]] = []
    tmp_root = Path("/tmp")
    if tmp_root.is_dir():
        for td in tmp_root.glob("tmp.*"):
            try:
                st = td.stat()
                if td.is_dir() and st.st_uid == uid and (td / "credentials.db").is_file():
                    tmp_dirs.append((st.st_mtime, td))
            except Exception:
                pass
    tmp_dirs.sort(key=lambda x: x[0], reverse=True)
    for _, td in tmp_dirs:
        s = str(td)
        if s not in candidate_configs:
            candidate_configs.append(s)

    if candidate_ports and not os.environ.get("DEVSHELL_CLIENT_PORT"):
        os.environ["DEVSHELL_CLIENT_PORT"] = candidate_ports[0]

    chosen_cfg = os.environ.get("CLOUDSDK_CONFIG")
    if not chosen_cfg or not Path(chosen_cfg).is_dir():
        if candidate_configs:
            chosen_cfg = candidate_configs[0]
            os.environ["CLOUDSDK_CONFIG"] = chosen_cfg

    if not os.environ.get("GOOGLE_APPLICATION_CREDENTIALS"):
        for cfg in candidate_configs:
            adc_path = Path(cfg) / "application_default_credentials.json"
            if adc_path.is_file():
                os.environ["GOOGLE_APPLICATION_CREDENTIALS"] = str(adc_path)
                break
        else:
            if candidate_adcs:
                os.environ["GOOGLE_APPLICATION_CREDENTIALS"] = candidate_adcs[0]


def get_gcloud_identity_token(
    explicit_token: str | None = None,
    gcloud_account: str | None = None,
    force_refresh: bool = False,
) -> str:
    """Retrieve a GCP Identity Token via explicit token, env var, gcloud CLI, or ADC."""
    global _cached_token, _token_timestamp

    if explicit_token:
        return explicit_token.strip()

    env_token = os.environ.get("ID_TOKEN") or os.environ.get("BEARER_TOKEN")
    if env_token and not force_refresh:
        return env_token.strip()

    now = time.time()
    if not force_refresh and _cached_token and (now - _token_timestamp) < _TOKEN_TTL_SECONDS:
        return _cached_token

    _sync_cloudshell_auth_env(force=force_refresh)

    uid = os.getuid()
    cfg_candidates: list[str | None] = [os.environ.get("CLOUDSDK_CONFIG")]
    tmp_root = Path("/tmp")
    if tmp_root.is_dir():
        for td in sorted(
            tmp_root.glob("tmp.*"),
            key=lambda p: p.stat().st_mtime if p.exists() else 0.0,
            reverse=True,
        ):
            try:
                if td.is_dir() and td.stat().st_uid == uid and (td / "credentials.db").is_file():
                    if str(td) not in cfg_candidates:
                        cfg_candidates.append(str(td))
            except Exception:
                pass
    home_cfg = str(Path.home() / ".config" / "gcloud")
    if home_cfg not in cfg_candidates:
        cfg_candidates.append(home_cfg)

    account = gcloud_account or os.environ.get("GCLOUD_ACCOUNT")
    cmds = [["gcloud", "auth", "print-identity-token"]]
    if account:
        cmds.append(["gcloud", "auth", "print-identity-token", f"--account={account}"])

    last_err: Exception | None = None
    for cfg_dir in cfg_candidates:
        env_copy = os.environ.copy()
        if cfg_dir:
            env_copy["CLOUDSDK_CONFIG"] = cfg_dir
        for cmd in cmds:
            try:
                result = subprocess.run(
                    cmd,
                    capture_output=True,
                    text=True,
                    check=True,
                    timeout=30,
                    env=env_copy,
                )
                token = result.stdout.strip()
                if token:
                    if cfg_dir:
                        os.environ["CLOUDSDK_CONFIG"] = cfg_dir
                        adc_path = Path(cfg_dir) / "application_default_credentials.json"
                        if adc_path.is_file():
                            os.environ["GOOGLE_APPLICATION_CREDENTIALS"] = str(adc_path)
                    _cached_token = token
                    _token_timestamp = now
                    return token
            except Exception as exc:
                last_err = exc

    try:
        import google.auth
        import google.auth.transport.requests

        creds, _ = google.auth.default()
        creds.refresh(google.auth.transport.requests.Request())
        adc_id_token = getattr(creds, "id_token", None)
        if adc_id_token and isinstance(adc_id_token, str) and adc_id_token.strip():
            _cached_token = adc_id_token.strip()
            _token_timestamp = now
            return _cached_token
    except Exception as exc:
        if last_err is None:
            last_err = exc

    raise RuntimeError(
        f"Failed to obtain GCP identity token via gcloud or ADC: {last_err}"
    ) from last_err


def get_gcloud_access_token(
    explicit_token: str | None = None,
    gcloud_account: str | None = None,
    force_refresh: bool = False,
) -> str:
    """Retrieve a GCP OAuth2 Access Token via explicit token, env var, gcloud CLI, or ADC."""
    global _cached_access_token, _access_token_timestamp

    if explicit_token:
        return explicit_token.strip()

    env_token = os.environ.get("ACCESS_TOKEN") or os.environ.get("GCP_ACCESS_TOKEN")
    if env_token and not force_refresh:
        return env_token.strip()

    now = time.time()
    if (
        not force_refresh
        and _cached_access_token
        and (now - _access_token_timestamp) < _TOKEN_TTL_SECONDS
    ):
        return _cached_access_token

    _sync_cloudshell_auth_env(force=force_refresh)

    uid = os.getuid()
    cfg_candidates: list[str | None] = [os.environ.get("CLOUDSDK_CONFIG")]
    tmp_root = Path("/tmp")
    if tmp_root.is_dir():
        for td in sorted(
            tmp_root.glob("tmp.*"),
            key=lambda p: p.stat().st_mtime if p.exists() else 0.0,
            reverse=True,
        ):
            try:
                if td.is_dir() and td.stat().st_uid == uid and (td / "credentials.db").is_file():
                    if str(td) not in cfg_candidates:
                        cfg_candidates.append(str(td))
            except Exception:
                pass
    home_cfg = str(Path.home() / ".config" / "gcloud")
    if home_cfg not in cfg_candidates:
        cfg_candidates.append(home_cfg)

    account = gcloud_account or os.environ.get("GCLOUD_ACCOUNT")
    cmds = [["gcloud", "auth", "print-access-token"]]
    if account:
        cmds.append(["gcloud", "auth", "print-access-token", f"--account={account}"])

    last_err: Exception | None = None
    for cfg_dir in cfg_candidates:
        env_copy = os.environ.copy()
        if cfg_dir:
            env_copy["CLOUDSDK_CONFIG"] = cfg_dir
        for cmd in cmds:
            try:
                result = subprocess.run(
                    cmd,
                    capture_output=True,
                    text=True,
                    check=True,
                    timeout=30,
                    env=env_copy,
                )
                token = result.stdout.strip()
                if token:
                    if cfg_dir:
                        os.environ["CLOUDSDK_CONFIG"] = cfg_dir
                        adc_path = Path(cfg_dir) / "application_default_credentials.json"
                        if adc_path.is_file():
                            os.environ["GOOGLE_APPLICATION_CREDENTIALS"] = str(adc_path)
                    _cached_access_token = token
                    _access_token_timestamp = now
                    return token
            except Exception as exc:
                last_err = exc

    try:
        import google.auth
        import google.auth.transport.requests

        creds, _ = google.auth.default(scopes=["https://www.googleapis.com/auth/cloud-platform"])
        creds.refresh(google.auth.transport.requests.Request())
        adc_access_token = getattr(creds, "token", None)
        if adc_access_token and isinstance(adc_access_token, str) and adc_access_token.strip():
            _cached_access_token = adc_access_token.strip()
            _access_token_timestamp = now
            return _cached_access_token
    except Exception as exc:
        if last_err is None:
            last_err = exc

    raise RuntimeError(
        f"Failed to obtain GCP OAuth2 access token via gcloud or ADC: {last_err}"
    ) from last_err


def _build_auth_headers(
    auth_cfg: dict[str, Any],
    explicit_token: str | None = None,
    force_refresh: bool = False,
) -> dict[str, str]:
    """Build HTTP authentication headers based on configured auth mode."""
    mode = str(auth_cfg.get("mode") or "none").lower()
    if mode in ("none", "auto"):
        return {}

    if mode == "gcloud-id-token":
        token = get_gcloud_identity_token(
            explicit_token=explicit_token,
            gcloud_account=auth_cfg.get("gcloud_account"),
            force_refresh=force_refresh,
        )
        return {"Authorization": f"bearer {token}"}

    if mode == "gcloud-access-token":
        token = get_gcloud_access_token(
            explicit_token=explicit_token,
            gcloud_account=auth_cfg.get("gcloud_account"),
            force_refresh=force_refresh,
        )
        headers: dict[str, str] = {"Authorization": f"Bearer {token}"}
        user_project = auth_cfg.get("user_project")
        if isinstance(user_project, str) and user_project.strip():
            headers["X-Goog-User-Project"] = user_project.strip()
        return headers

    if mode == "bearer-env":
        token_env = str(auth_cfg.get("token_env") or "BEARER_TOKEN")
        token = explicit_token or os.environ.get(token_env)
        if not token:
            raise RuntimeError(
                f"Auth mode 'bearer-env' requires --token or env var ${token_env}."
            )
        return {"Authorization": f"Bearer {token.strip()}"}

    if mode == "header-env":
        header_name = str(auth_cfg.get("header_name") or "X-API-Key")
        token_env = str(auth_cfg.get("token_env") or "API_KEY")
        val = explicit_token or os.environ.get(token_env)
        if not val:
            raise RuntimeError(
                f"Auth mode 'header-env' requires --token or env var ${token_env}."
            )
        return {header_name: val.strip()}

    raise ValueError(f"Unsupported auth mode: {mode}")


async def _build_auth_headers_async(
    auth_cfg: dict[str, Any],
    explicit_token: str | None = None,
    force_refresh: bool = False,
) -> dict[str, str]:
    """Non-blocking, stampede-safe wrapper around `_build_auth_headers`."""
    mode = str(auth_cfg.get("mode") or "none").lower()
    if mode == "gcloud-id-token":
        now = time.time()
        if not force_refresh and not explicit_token and _cached_token and (now - _token_timestamp) < _TOKEN_TTL_SECONDS:
            return {"Authorization": f"bearer {_cached_token}"}
        async with _get_token_lock():
            return await asyncio.to_thread(
                _build_auth_headers,
                auth_cfg,
                explicit_token,
                force_refresh,
            )

    if mode == "gcloud-access-token":
        now = time.time()
        if (
            not force_refresh
            and not explicit_token
            and _cached_access_token
            and (now - _access_token_timestamp) < _TOKEN_TTL_SECONDS
        ):
            headers: dict[str, str] = {"Authorization": f"Bearer {_cached_access_token}"}
            user_project = auth_cfg.get("user_project")
            if isinstance(user_project, str) and user_project.strip():
                headers["X-Goog-User-Project"] = user_project.strip()
            return headers
        async with _get_access_token_lock():
            return await asyncio.to_thread(
                _build_auth_headers,
                auth_cfg,
                explicit_token,
                force_refresh,
            )

    return _build_auth_headers(auth_cfg, explicit_token=explicit_token, force_refresh=force_refresh)


def _detect_gcp_project() -> str | None:
    """Detect default GCP project ID from environment or gcloud config."""
    for env_key in ("GOOGLE_CLOUD_PROJECT", "GCLOUD_PROJECT", "GCP_PROJECT"):
        val = os.environ.get(env_key)
        if val and val.strip():
            return val.strip()
    try:
        res = subprocess.run(
            ["gcloud", "config", "get-value", "project"],
            capture_output=True,
            text=True,
            check=True,
            timeout=15,
        )
        proj = res.stdout.strip()
        if proj and proj != "(unset)":
            return proj
    except Exception:
        pass
    return None


def _get_judge_client(judge_cfg: dict[str, Any]) -> Any:
    """Create or refresh a standalone google.genai.Client for LLM-as-a-Judge."""
    global _judge_client, _judge_client_created_at
    now = time.time()
    if _judge_client is not None and (now - _judge_client_created_at) <= _JUDGE_CLIENT_TTL_SECONDS:
        return _judge_client

    from google import genai  # type: ignore

    backend = str(judge_cfg.get("backend") or "auto").lower()
    api_key = os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY")

    if backend == "api-key" or (backend == "auto" and api_key and not judge_cfg.get("project_id")):
        if not api_key:
            raise RuntimeError(
                "Judge backend 'api-key' requires GEMINI_API_KEY or GOOGLE_API_KEY."
            )
        _judge_client = genai.Client(api_key=api_key)
    else:
        _sync_cloudshell_auth_env()
        project_id = judge_cfg.get("project_id") or _detect_gcp_project()
        location = judge_cfg.get("location") or DEFAULT_JUDGE_LOCATION
        if not project_id:
            raise RuntimeError(
                "Vertex AI judge requires --project-id, judge.project_id in config, "
                "or GOOGLE_CLOUD_PROJECT / gcloud default project."
            )
        _judge_client = genai.Client(
            vertexai=True,
            project=project_id,
            location=location,
        )

    _judge_client_created_at = now
    return _judge_client


async def _get_judge_client_async(judge_cfg: dict[str, Any]) -> Any:
    """Non-blocking, lock-protected judge client acquisition."""
    now = time.time()
    if _judge_client is not None and (now - _judge_client_created_at) <= _JUDGE_CLIENT_TTL_SECONDS:
        return _judge_client
    async with _get_judge_lock():
        return await asyncio.to_thread(_get_judge_client, judge_cfg)


def _load_adapter(adapter_path: Path | None) -> Any:
    """Dynamically load an optional Python adapter module for bespoke agent APIs."""
    if not adapter_path:
        return None
    if not adapter_path.is_file():
        raise FileNotFoundError(f"Adapter file not found: {adapter_path}")
    spec = importlib.util.spec_from_file_location("eval_custom_adapter", str(adapter_path))
    if spec is None or spec.loader is None:
        raise RuntimeError(f"Failed to load adapter module from {adapter_path}")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _truncate_nested(val: Any, *, max_str: int = 2400, max_items: int = 25, depth: int = 0) -> Any:
    """Compact nested tool payloads/state values while keeping URLs and key diagnostics intact."""
    if depth >= 5:
        return "..." if isinstance(val, (dict, list)) else str(val)[:max_str]
    if isinstance(val, str):
        if len(val) <= max_str:
            return val
        return val[:max_str] + f"... [truncated {len(val) - max_str} chars]"
    if isinstance(val, list):
        out = [_truncate_nested(item, max_str=max_str, max_items=max_items, depth=depth + 1) for item in val[:max_items]]
        if len(val) > max_items:
            out.append(f"... [{len(val) - max_items} more items]")
        return out
    if isinstance(val, dict):
        compacted: dict[str, Any] = {}
        for idx, (k, v) in enumerate(val.items()):
            if idx >= max_items:
                compacted["_truncated_keys"] = len(val) - max_items
                break
            compacted[str(k)] = _truncate_nested(v, max_str=max_str, max_items=max_items, depth=depth + 1)
        return compacted
    return val


def _attachment_to_genai_part(att: dict[str, Any]) -> dict[str, Any] | None:
    mime = str(att.get("mime_type") or infer_mime_type(att.get("name"))).strip()
    name = str(att.get("name") or att.get("display_name") or "attachment").strip()
    data_b64 = att.get("data_b64")
    if isinstance(data_b64, str) and data_b64.strip():
        return {
            "inline_data": {
                "mime_type": mime,
                "data": data_b64.strip(),
                "display_name": name,
            }
        }
    gcs_uri = att.get("gcs_uri")
    if isinstance(gcs_uri, str) and gcs_uri.strip():
        return {
            "file_data": {
                "mime_type": mime,
                "file_uri": gcs_uri.strip(),
            }
        }
    return None


def _build_request_body(
    history_turns: list[dict[str, str]],
    question: str,
    req_cfg: dict[str, Any],
    adapter: Any = None,
    *,
    session_id: str | None = None,
    user_id: str | None = None,
    attachments: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Construct the JSON request payload for the target AI agent endpoint."""
    if adapter is not None and hasattr(adapter, "build_request"):
        try:
            return adapter.build_request(history_turns, question, req_cfg, attachments=attachments)
        except TypeError:
            return adapter.build_request(history_turns, question, req_cfg)

    fmt = str(req_cfg.get("format") or "gemini-contents").lower()
    extra_body = req_cfg.get("extra_body") or {}
    att_parts = [
        p
        for p in (_attachment_to_genai_part(a) for a in (attachments or []) if isinstance(a, dict))
        if p is not None
    ]

    if fmt == "gemini-contents":
        contents: list[dict[str, Any]] = []
        for turn in history_turns:
            contents.append({"role": "user", "parts": [{"text": turn["question"]}]})
            contents.append({"role": "model", "parts": [{"text": turn["answer"]}]})
        user_parts: list[dict[str, Any]] = [{"text": question}, *att_parts]
        contents.append({"role": "user", "parts": user_parts})
        body: dict[str, Any] = {"contents": contents}
    elif fmt == "openai-messages":
        messages: list[dict[str, Any]] = []
        for turn in history_turns:
            messages.append({"role": "user", "content": turn["question"]})
            messages.append({"role": "assistant", "content": turn["answer"]})
        if att_parts:
            oai_content: list[dict[str, Any]] = [{"type": "text", "text": question}]
            for a in attachments or []:
                if str(a.get("mime_type", "")).startswith("image/") and a.get("data_b64"):
                    oai_content.append(
                        {
                            "type": "image_url",
                            "image_url": {"url": f"data:{a['mime_type']};base64,{a['data_b64']}"},
                        }
                    )
            messages.append({"role": "user", "content": oai_content})
        else:
            messages.append({"role": "user", "content": question})
        body = {"messages": messages}
    elif fmt == "simple-chat":
        body = {
            "question": question,
            "history": [
                {"user": t["question"], "assistant": t["answer"]} for t in history_turns
            ],
        }
        if attachments:
            body["attachments"] = attachments
    elif fmt == "adk-reasoning-engine":
        class_method = str(req_cfg.get("class_method") or "async_stream_query")
        eff_user_id = str(user_id or req_cfg.get("user_id") or "ask-eval-user")
        adk_message: str | dict[str, Any]
        if att_parts:
            adk_message = {
                "role": "user",
                "parts": [{"text": question}, *att_parts],
            }
        else:
            adk_message = question
        adk_input: dict[str, Any] = {
            "user_id": eff_user_id,
            "message": adk_message,
        }
        if session_id:
            adk_input["session_id"] = session_id
        body = {
            "class_method": class_method,
            "input": adk_input,
        }
    else:
        raise ValueError(
            f"Unsupported request.format '{fmt}'. "
            "Use 'gemini-contents', 'openai-messages', 'simple-chat', 'adk-reasoning-engine', or --adapter."
        )

    if isinstance(extra_body, dict) and extra_body:
        if fmt == "adk-reasoning-engine" and isinstance(extra_body.get("input"), dict):
            body["input"].update(extra_body["input"])
            for k, v in extra_body.items():
                if k != "input":
                    body[k] = v
        else:
            body.update(extra_body)
    return body


def _coerce_tool_args(raw_args: Any) -> dict[str, Any]:
    if isinstance(raw_args, dict):
        return raw_args
    if isinstance(raw_args, str):
        try:
            parsed = json.loads(raw_args)
            if isinstance(parsed, dict):
                return parsed
        except json.JSONDecodeError:
            pass
        return {"raw": raw_args} if raw_args else {}
    return {} if raw_args is None else {"value": raw_args}


def _parse_json_payload(
    payload: Any,
    resp_cfg: dict[str, Any],
    answer_parts: list[str],
    sources: list[Any],
    tool_events: list[dict[str, Any]] | None = None,
) -> str | None:
    """Extract text, sources, tool events, and error from a single decoded JSON payload."""
    text_field = str(resp_cfg.get("text_field") or "text")
    sources_field = str(resp_cfg.get("sources_field") or "sources")
    error_field = str(resp_cfg.get("error_field") or "error")

    stream_error: str | None = None
    if isinstance(payload, dict):
        err_val = _extract_path(payload, error_field)
        if err_val:
            stream_error = str(err_val)

        txt_val = _extract_path(payload, text_field)
        if txt_val is not None and txt_val != "":
            answer_parts.append(str(txt_val))

        src_val = _extract_path(payload, sources_field)
        if isinstance(src_val, list):
            for src in src_val:
                if src and src not in sources:
                    sources.append(src)

        if tool_events is not None:
            explicit_tools = payload.get("tool_events")
            if isinstance(explicit_tools, list):
                for tev in explicit_tools:
                    if isinstance(tev, dict) and tev.get("name"):
                        tool_events.append(tev)
            choices = payload.get("choices")
            if isinstance(choices, list):
                for ch in choices:
                    if not isinstance(ch, dict):
                        continue
                    msg_obj = ch.get("message") or ch.get("delta")
                    if not isinstance(msg_obj, dict):
                        continue
                    tcs = msg_obj.get("tool_calls")
                    if isinstance(tcs, list):
                        for tc in tcs:
                            if not isinstance(tc, dict):
                                continue
                            fn = tc.get("function") or {}
                            name = fn.get("name") or tc.get("name")
                            if not name:
                                continue
                            call_id = tc.get("id")
                            tool_events.append(
                                {
                                    "type": "tool_call",
                                    "id": str(call_id) if call_id else None,
                                    "call_id": str(call_id) if call_id else None,
                                    "name": str(name),
                                    "args": _coerce_tool_args(fn.get("arguments") or tc.get("args")),
                                }
                            )
    else:
        answer_parts.append(str(payload))
    return stream_error


def _parse_adk_event(
    payload: Any,
    partial_parts: list[str],
    final_parts: list[str],
    sources: list[Any],
    grounding_chunks: list[dict[str, Any]],
    *,
    tool_events: list[dict[str, Any]] | None = None,
    tool_calls: list[dict[str, Any]] | None = None,
    state_deltas: list[dict[str, Any]] | None = None,
    artifact_deltas: list[dict[str, Any]] | None = None,
    authors: list[str] | None = None,
) -> str | None:
    """Extract non-thought assistant text, tool events/calls, state deltas, sources, and errors from an ADK Event payload."""
    if isinstance(payload, list):
        last_err: str | None = None
        for item in payload:
            err = _parse_adk_event(
                item,
                partial_parts,
                final_parts,
                sources,
                grounding_chunks,
                tool_events=tool_events,
                tool_calls=tool_calls,
                state_deltas=state_deltas,
                artifact_deltas=artifact_deltas,
                authors=authors,
            )
            if err:
                last_err = err
        return last_err

    if not isinstance(payload, dict):
        if payload is not None and str(payload).strip():
            final_parts.append(str(payload))
        return None

    if "output" in payload and "content" not in payload and "actions" not in payload:
        out = payload["output"]
        if isinstance(out, str):
            if out.strip():
                final_parts.append(out)
            return None
        return _parse_adk_event(
            out,
            partial_parts,
            final_parts,
            sources,
            grounding_chunks,
            tool_events=tool_events,
            tool_calls=tool_calls,
            state_deltas=state_deltas,
            artifact_deltas=artifact_deltas,
            authors=authors,
        )

    author = str(payload.get("author") or "").strip()
    if author and authors is not None and author not in authors:
        authors.append(author)

    err_val = payload.get("error") or payload.get("error_message") or payload.get("errorMessage")
    stream_error: str | None = None
    if err_val:
        if isinstance(err_val, dict):
            stream_error = str(err_val.get("message") or json.dumps(err_val))
        else:
            stream_error = str(err_val)

    gm = payload.get("grounding_metadata") or payload.get("groundingMetadata")
    if isinstance(gm, dict):
        chunks = gm.get("grounding_chunks") or gm.get("groundingChunks") or []
        if isinstance(chunks, list):
            for ch in chunks:
                if isinstance(ch, dict):
                    grounding_chunks.append(ch)
                    rc = (
                        ch.get("retrieved_context")
                        or ch.get("retrievedContext")
                        or ch.get("web")
                        or {}
                    )
                    if isinstance(rc, dict):
                        title = rc.get("title") or rc.get("uri")
                        if title and title not in sources:
                            sources.append(title)

    actions = payload.get("actions")
    if isinstance(actions, dict):
        sd = actions.get("state_delta") or actions.get("stateDelta")
        if isinstance(sd, dict) and sd and state_deltas is not None:
            state_deltas.append(_truncate_nested(sd))
        ad = actions.get("artifact_delta") or actions.get("artifactDelta")
        if isinstance(ad, dict) and ad and artifact_deltas is not None:
            artifact_deltas.append(dict(ad))

    content = payload.get("content")
    if isinstance(content, dict):
        role = str(content.get("role") or "").lower()
        if role != "user":
            parts = content.get("parts") or []
            event_texts: list[str] = []
            if isinstance(parts, list):
                for part in parts:
                    if not isinstance(part, dict):
                        continue
                    if tool_events is not None:
                        fc = part.get("functionCall") or part.get("function_call")
                        if isinstance(fc, dict) and fc.get("name"):
                            call_id = fc.get("id") or fc.get("call_id")
                            ev_call: dict[str, Any] = {
                                "type": "tool_call",
                                "name": str(fc.get("name")),
                                "args": _coerce_tool_args(fc.get("args")),
                            }
                            if call_id:
                                ev_call["id"] = str(call_id)
                                ev_call["call_id"] = str(call_id)
                            tool_events.append(ev_call)
                        fr = part.get("functionResponse") or part.get("function_response")
                        if isinstance(fr, dict) and fr.get("name"):
                            call_id = fr.get("id") or fr.get("call_id")
                            resp_val = fr.get("response")
                            resp_err = (
                                str(resp_val.get("error"))
                                if isinstance(resp_val, dict) and resp_val.get("error")
                                else None
                            )
                            res_str = (
                                resp_val
                                if isinstance(resp_val, str)
                                else (json.dumps(resp_val, ensure_ascii=False, indent=2) if resp_val is not None else "")
                            )
                            ev_res: dict[str, Any] = {
                                "type": "tool_result",
                                "name": str(fr.get("name")),
                                "result": res_str,
                            }
                            if call_id:
                                ev_res["id"] = str(call_id)
                                ev_res["call_id"] = str(call_id)
                            if resp_err:
                                ev_res["error"] = resp_err
                            tool_events.append(ev_res)
                    if part.get("thought") is True:
                        continue
                    fc = part.get("function_call") or part.get("functionCall")
                    if isinstance(fc, dict) and tool_calls is not None:
                        tool_calls.append(
                            {
                                "id": str(fc.get("id") or ""),
                                "name": str(fc.get("name") or ""),
                                "args": _truncate_nested(fc.get("args") or {}),
                                "author": author,
                                "status": "called",
                            }
                        )
                    fr = part.get("function_response") or part.get("functionResponse")
                    if isinstance(fr, dict) and tool_calls is not None:
                        fr_id = str(fr.get("id") or "")
                        fr_name = str(fr.get("name") or "")
                        fr_resp = _truncate_nested(fr.get("response"))
                        matched = False
                        for tc in reversed(tool_calls):
                            if "response" in tc:
                                continue
                            if (fr_id and tc.get("id") == fr_id) or (
                                not fr_id and fr_name and tc.get("name") == fr_name
                            ) or (fr_name and tc.get("name") == fr_name):
                                tc["response"] = fr_resp
                                tc["status"] = "responded"
                                matched = True
                                break
                        if not matched:
                            tool_calls.append(
                                {
                                    "id": fr_id,
                                    "name": fr_name,
                                    "author": author,
                                    "response": fr_resp,
                                    "status": "responded",
                                }
                            )
                    txt = part.get("text")
                    if isinstance(txt, str) and txt:
                        event_texts.append(txt)
            joined = "".join(event_texts)
            if joined:
                if payload.get("partial") is True:
                    partial_parts.append(joined)
                else:
                    final_parts.append(joined)
    elif isinstance(payload.get("text"), str) and payload.get("text"):
        final_parts.append(str(payload["text"]))

    return stream_error


def _reasoning_engine_query_url(endpoint_url: str) -> str:
    """Convert any Vertex AI Reasoning Engine URL to its synchronous :query endpoint."""
    base = endpoint_url.split("?", 1)[0]
    for suffix in (":streamQuery", ":query"):
        if base.endswith(suffix):
            base = base[: -len(suffix)]
            break
    return f"{base}:query"


def _extract_adk_session_id(payload: Any) -> str | None:
    if isinstance(payload, dict):
        out = payload.get("output")
        if isinstance(out, dict):
            for key in ("id", "session_id", "sessionId"):
                val = out.get(key)
                if isinstance(val, str) and val.strip():
                    return val.strip()
        for key in ("id", "session_id", "sessionId"):
            val = payload.get(key)
            if isinstance(val, str) and val.strip():
                return val.strip()
    return None


async def _create_adk_session(
    client: httpx.AsyncClient,
    *,
    endpoint_url: str,
    auth_cfg: dict[str, Any],
    user_id: str,
    explicit_token: str | None = None,
    extra_headers: dict[str, Any] | None = None,
    max_retries: int = 6,
    rate_limiter: _RateLimiter | None = None,
) -> str | None:
    query_url = _reasoning_engine_query_url(endpoint_url)
    auth_mode = str(auth_cfg.get("mode") or "none").lower()

    async def _attempt(attempt: int) -> str:
        headers = {"Content-Type": "application/json"}
        headers.update(
            await _build_auth_headers_async(auth_cfg, explicit_token=explicit_token)
        )
        if isinstance(extra_headers, dict):
            headers.update({str(k): str(v) for k, v in extra_headers.items()})

        resp = await client.post(
            query_url,
            headers=headers,
            json={"class_method": "create_session", "input": {"user_id": user_id}},
        )
        if (
            resp.status_code == 401
            and auth_mode in ("gcloud-id-token", "gcloud-access-token")
            and not explicit_token
        ):
            await _build_auth_headers_async(
                auth_cfg, explicit_token=None, force_refresh=True
            )
            msg = f"HTTP 401: {resp.text.strip()}"
            if attempt < max_retries - 1:
                raise _RetryableCallError(msg)
            raise RuntimeError(msg)
        if resp.status_code != 200:
            retry_after_s = (
                _parse_retry_after(resp.headers)
                if resp.status_code in (429, 503)
                else None
            )
            msg = f"HTTP {resp.status_code}: {resp.text.strip()}"
            if _is_retryable_error(msg):
                raise _RetryableCallError(msg, retry_after_s=retry_after_s)
            raise RuntimeError(msg)
        session_id = _extract_adk_session_id(resp.json())
        if session_id:
            return session_id
        raise RuntimeError(
            f"create_session returned no session id: {resp.text.strip()[:300]}"
        )

    try:
        return await _run_with_retry(
            _attempt,
            max_retries=max_retries,
            base_seconds=1.5,
            cap_seconds=30.0,
            rate_limiter=rate_limiter,
        )
    except Exception as exc:
        if isinstance(exc, RuntimeError) and not isinstance(exc, _RetryableCallError):
            raise
        raise RuntimeError(str(exc) or "Failed to create ADK session") from exc


async def _get_adk_session(
    client: httpx.AsyncClient,
    *,
    endpoint_url: str,
    auth_cfg: dict[str, Any],
    user_id: str,
    session_id: str,
    explicit_token: str | None = None,
    extra_headers: dict[str, Any] | None = None,
    max_retries: int = 3,
    rate_limiter: _RateLimiter | None = None,
) -> dict[str, Any] | None:
    """Best-effort fetch of ADK session state before session deletion."""
    query_url = _reasoning_engine_query_url(endpoint_url)
    auth_mode = str(auth_cfg.get("mode") or "none").lower()

    async def _attempt(attempt: int) -> dict[str, Any] | None:
        headers = {"Content-Type": "application/json"}
        headers.update(
            await _build_auth_headers_async(auth_cfg, explicit_token=explicit_token)
        )
        if isinstance(extra_headers, dict):
            headers.update({str(k): str(v) for k, v in extra_headers.items()})
        resp = await client.post(
            query_url,
            headers=headers,
            json={
                "class_method": "get_session",
                "input": {"user_id": user_id, "session_id": session_id},
            },
        )
        if (
            resp.status_code == 401
            and auth_mode in ("gcloud-id-token", "gcloud-access-token")
            and not explicit_token
            and attempt < max_retries - 1
        ):
            await _build_auth_headers_async(
                auth_cfg, explicit_token=None, force_refresh=True
            )
            raise _RetryableCallError(f"HTTP 401: {resp.text.strip()}")
        if resp.status_code != 200:
            retry_after_s = (
                _parse_retry_after(resp.headers)
                if resp.status_code in (429, 503)
                else None
            )
            msg = f"HTTP {resp.status_code}: {resp.text.strip()}"
            if _is_retryable_error(msg):
                raise _RetryableCallError(msg, retry_after_s=retry_after_s)
            return None
        data = resp.json()
        if isinstance(data, dict):
            out = data.get("output")
            return out if isinstance(out, dict) else data
        return None

    try:
        return await _run_with_retry(
            _attempt,
            max_retries=max_retries,
            base_seconds=1.0,
            cap_seconds=15.0,
            rate_limiter=rate_limiter,
        )
    except Exception:
        return None


def _summarize_session_state(session_obj: dict[str, Any] | None) -> dict[str, Any]:
    """Extract structured diagnostic fields from ADK session state without bloating DB rows."""
    if not isinstance(session_obj, dict):
        return {}
    state = session_obj.get("state")
    if not isinstance(state, dict):
        state = session_obj
    if not isinstance(state, dict) or not state:
        return {}

    summary: dict[str, Any] = {
        "state_keys": sorted(str(k) for k in state.keys()),
    }
    for key in (
        "uploaded_files",
        "image_generation_logs",
        "slide_mutation_logs",
        "visual_critique_history",
        "visual_critic_loops",
        "latest_html_preview",
        "exported_presentations",
        "storyline_options",
    ):
        if key in state and state[key] not in (None, {}, []):
            summary[key] = _truncate_nested(state[key], max_str=1200, max_items=20)

    if isinstance(state.get("design_candidates"), dict):
        summary["design_candidates"] = {
            str(k): {
                sub_k: v
                for sub_k, v in val.items()
                if sub_k not in ("html", "raw_html", "data_b64")
            }
            if isinstance(val, dict)
            else str(val)[:200]
            for k, val in list(state["design_candidates"].items())[:8]
        }
    elif isinstance(state.get("design_candidates"), list):
        summary["design_candidates"] = _truncate_nested(state["design_candidates"], max_str=600, max_items=8)

    if isinstance(state.get("rendered_slides"), (dict, list)):
        summary["rendered_slides_count"] = len(state["rendered_slides"])
    return summary


async def _delete_adk_session(
    client: httpx.AsyncClient,
    *,
    endpoint_url: str,
    auth_cfg: dict[str, Any],
    user_id: str,
    session_id: str,
    explicit_token: str | None = None,
    extra_headers: dict[str, Any] | None = None,
) -> None:
    query_url = _reasoning_engine_query_url(endpoint_url)
    try:
        headers = {"Content-Type": "application/json"}
        headers.update(
            await _build_auth_headers_async(auth_cfg, explicit_token=explicit_token)
        )
        if isinstance(extra_headers, dict):
            headers.update({str(k): str(v) for k, v in extra_headers.items()})
        await client.post(
            query_url,
            headers=headers,
            json={
                "class_method": "delete_session",
                "input": {"user_id": user_id, "session_id": session_id},
            },
        )
    except Exception:
        pass


def _apply_endpoint_autodetect(config: dict[str, Any]) -> dict[str, Any]:
    """Resolve 'auto' or missing auth/request/response modes from the endpoint target."""
    cfg = dict(config)
    auth_cfg = dict(cfg.get("auth") or {})
    req_cfg = dict(cfg.get("request") or {})
    resp_cfg = dict(cfg.get("response") or {})

    raw_endpoint = str(cfg.get("endpoint") or "").strip()
    if raw_endpoint:
        detected = detect_endpoint_target(raw_endpoint)
        if not detected.needs_remote_resolution and detected.normalized_endpoint:
            cfg["endpoint"] = detected.normalized_endpoint
        if str(auth_cfg.get("mode") or "auto").lower() == "auto":
            auth_cfg["mode"] = detected.auth_mode
        if str(req_cfg.get("format") or "auto").lower() == "auto":
            req_cfg["format"] = detected.request_format
        if str(resp_cfg.get("mode") or "auto").lower() == "auto":
            resp_cfg["mode"] = detected.response_mode
        if detected.user_project and not auth_cfg.get("user_project"):
            auth_cfg["user_project"] = detected.user_project

    cfg["auth"] = auth_cfg
    cfg["request"] = req_cfg
    cfg["response"] = resp_cfg
    return cfg


def _parse_retry_after(headers: httpx.Headers | None) -> float | None:
    if not headers:
        return None
    raw = headers.get("Retry-After")
    if not raw:
        return None
    text = raw.strip()
    if not text:
        return None
    try:
        return max(0.5, min(60.0, float(text)))
    except ValueError:
        pass
    try:
        dt = parsedate_to_datetime(text)
    except (TypeError, ValueError):
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    delta_s = (dt - datetime.now(timezone.utc)).total_seconds()
    if delta_s <= 0:
        return None
    return max(0.5, min(60.0, delta_s))


def _safe_path_segment(value: str, fallback: str = "item") -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9._-]+", "_", (value or "").strip()).strip("._-")
    return cleaned or fallback


def _resolve_turn_attachments(
    raw_attachments: Any,
    fixtures_dir: Path | None,
    *,
    max_bytes: int | None = None,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Return (persisted_descriptors_without_b64, runtime_descriptors_with_b64)."""
    normalized = normalize_attachments(raw_attachments)
    persisted: list[dict[str, Any]] = []
    runtime: list[dict[str, Any]] = []

    for att in normalized:
        p_entry = {k: v for k, v in att.items() if k != "data_b64"}
        r_entry = dict(att)

        if not r_entry.get("data_b64"):
            raw_bytes: bytes | None = None
            fid = str(att.get("fixture_id") or "").strip()
            if fid and fixtures_dir is not None and fixtures_dir.is_dir():
                if "/" not in fid and "\\" not in fid and ".." not in fid:
                    cands = [
                        p
                        for p in sorted(fixtures_dir.glob(f"{fid}__*"))
                        if p.is_file() and not p.name.endswith(".meta.json")
                    ]
                    if not cands:
                        exact = fixtures_dir / fid
                        if exact.is_file():
                            cands = [exact]
                    if cands:
                        raw_bytes = cands[0].read_bytes()
            elif att.get("path"):
                lp = Path(str(att["path"])).expanduser()
                if lp.is_file():
                    raw_bytes = lp.read_bytes()

            if raw_bytes is not None:
                if max_bytes is not None and len(raw_bytes) > max_bytes:
                    raise ValueError(
                        f"Attachment '{att.get('name')}' ({len(raw_bytes)} bytes) exceeds max limit ({max_bytes} bytes)."
                    )
                r_entry["data_b64"] = base64.b64encode(raw_bytes).decode("ascii")
                r_entry.setdefault("size_bytes", len(raw_bytes))
                p_entry.setdefault("size_bytes", len(raw_bytes))

        persisted.append(p_entry)
        runtime.append(r_entry)

    return persisted, runtime


_ARTIFACT_URL_RE = re.compile(r"(?:https?|gs)://[^\s<>\"')\]]+")
_ARTIFACT_EXT_KIND: dict[str, str] = {
    ".pptx": "pptx",
    ".html": "html",
    ".htm": "html",
    ".png": "image",
    ".jpg": "image",
    ".jpeg": "image",
    ".webp": "image",
    ".gif": "image",
    ".pdf": "pdf",
    ".docx": "docx",
    ".xlsx": "xlsx",
}


def _infer_artifact_kind(url: str, key_hint: str = "") -> str | None:
    parsed = urlparse(url)
    ext = Path(unquote(parsed.path)).suffix.lower()
    if ext in _ARTIFACT_EXT_KIND:
        return _ARTIFACT_EXT_KIND[ext]
    kh = key_hint.lower()
    if any(tok in kh for tok in ("html_preview", "latest_html_preview")):
        return "html"
    if any(tok in kh for tok in ("exported_presentations", "pptx")):
        return "pptx"
    if any(tok in kh for tok in ("generated_images", "rendered_slides")):
        return "image"
    return None


def _canonical_artifact_key(url: str) -> str:
    """Normalize equivalent GCS URLs (gs://, storage.cloud.google.com, storage.googleapis.com) for deduplication."""
    raw = (url or "").strip()
    if not raw:
        return ""
    if raw.startswith("gs://"):
        bkt, _, obj = raw[5:].partition("/")
        if bkt and obj:
            return f"gcs://{bkt}/{unquote(obj)}"
        return raw
    parsed = urlparse(raw)
    if parsed.netloc == "storage.cloud.google.com":
        parts = parsed.path.lstrip("/").split("/", 1)
        if len(parts) == 2 and parts[0] and parts[1]:
            return f"gcs://{parts[0]}/{unquote(parts[1])}"
    elif parsed.netloc == "storage.googleapis.com":
        path = parsed.path.lstrip("/")
        if path.startswith("storage/v1/b/"):
            rest = path[len("storage/v1/b/"):]
            bkt, sep, tail = rest.partition("/o/")
            if bkt and sep and tail:
                return f"gcs://{bkt}/{unquote(tail)}"
        else:
            parts = path.split("/", 1)
            if len(parts) == 2 and parts[0] and parts[1]:
                return f"gcs://{parts[0]}/{unquote(parts[1])}"
    return raw


def _extract_artifact_candidates(obj: Any, key_hint: str = "") -> list[dict[str, str]]:
    """Recursively collect downloadable artifact URLs (HTML previews, PPTX, images, docs)."""
    found: list[dict[str, str]] = []
    seen_keys: set[str] = set()

    def _walk(val: Any, hint: str) -> None:
        if isinstance(val, str):
            for match in _ARTIFACT_URL_RE.findall(val):
                cleaned = match.rstrip(".,;:!?")
                canon = _canonical_artifact_key(cleaned)
                if not cleaned or canon in seen_keys:
                    continue
                kind = _infer_artifact_kind(cleaned, hint)
                if kind:
                    seen_keys.add(canon)
                    found.append({"url": cleaned, "kind": kind, "source_key": hint})
        elif isinstance(val, list):
            for item in val:
                _walk(item, hint)
        elif isinstance(val, dict):
            for k, v in val.items():
                k_str = str(k)
                child_hint = k_str if k_str not in ("url", "download_url", "uri", "href", "path") else (hint or k_str)
                _walk(v, child_hint)

    _walk(obj, key_hint)
    return found


async def _download_artifact_bytes(
    client: httpx.AsyncClient,
    url: str,
    *,
    explicit_token: str | None = None,
    gcloud_account: str | None = None,
    max_retries: int = 4,
) -> tuple[bytes, str]:
    """Download artifact bytes from local HTTP, signed GCS, gs://, or storage.cloud.google.com."""
    parsed = urlparse(url)
    download_url = url
    need_gcloud_bearer = False

    if url.startswith("gs://"):
        bkt, _, obj = url[5:].partition("/")
        if not bkt or not obj:
            raise ValueError(f"Invalid gs:// URI: {url}")
        download_url = f"https://storage.googleapis.com/storage/v1/b/{bkt}/o/{quote(obj, safe='')}?alt=media"
        need_gcloud_bearer = True
    elif parsed.netloc == "storage.cloud.google.com":
        parts = parsed.path.lstrip("/").split("/", 1)
        if len(parts) != 2 or not parts[0] or not parts[1]:
            raise ValueError(f"Invalid storage.cloud.google.com URL: {url}")
        bkt = parts[0]
        obj = unquote(parts[1])
        download_url = f"https://storage.googleapis.com/storage/v1/b/{bkt}/o/{quote(obj, safe='')}?alt=media"
        need_gcloud_bearer = True

    async def _attempt(_attempt_idx: int) -> tuple[bytes, str]:
        headers: dict[str, str] = {}
        if need_gcloud_bearer:
            tok = await asyncio.to_thread(
                get_gcloud_access_token,
                explicit_token=explicit_token,
                gcloud_account=gcloud_account,
            )
            headers["Authorization"] = f"Bearer {tok}"

        resp = await client.get(download_url, headers=headers, follow_redirects=True)
        if (
            not need_gcloud_bearer
            and parsed.netloc == "storage.googleapis.com"
            and resp.status_code in (401, 403)
            and "Signature=" not in parsed.query
            and "X-Goog-Signature=" not in parsed.query
        ):
            tok = await asyncio.to_thread(
                get_gcloud_access_token,
                explicit_token=explicit_token,
                gcloud_account=gcloud_account,
            )
            resp = await client.get(
                download_url,
                headers={"Authorization": f"Bearer {tok}"},
                follow_redirects=True,
            )

        if resp.status_code != 200:
            retry_after_s = (
                _parse_retry_after(resp.headers)
                if resp.status_code in (429, 503)
                else None
            )
            msg = f"HTTP {resp.status_code} downloading {url}"
            if _is_retryable_error(msg):
                raise _RetryableCallError(msg, retry_after_s=retry_after_s)
            raise RuntimeError(msg)

        ctype = (resp.headers.get("content-type") or "").split(";", 1)[0].strip()
        return resp.content, ctype

    return await _run_with_retry(
        _attempt,
        max_retries=max_retries,
        base_seconds=1.5,
        cap_seconds=20.0,
    )


async def _download_and_inspect_artifacts(
    client: httpx.AsyncClient,
    candidates: list[dict[str, str]],
    *,
    artifacts_dir: Path,
    suite_id: str,
    run_tag: str,
    turn_num: int,
    explicit_token: str | None = None,
    gcloud_account: str | None = None,
) -> list[dict[str, Any]]:
    """Download candidate artifacts into artifacts_dir and inspect .pptx / .html outputs."""
    safe_suite = _safe_path_segment(suite_id, fallback="default")
    safe_run = _safe_path_segment(run_tag, fallback="run")
    run_dir = artifacts_dir / safe_suite / safe_run
    run_dir.mkdir(parents=True, exist_ok=True)
    web_prefix = f"/api/eval/artifacts/{safe_suite}/{safe_run}"

    artifacts_out: list[dict[str, Any]] = []
    for idx, cand in enumerate(candidates, 1):
        url = cand["url"]
        kind = cand["kind"]
        parsed = urlparse(url)
        raw_name = Path(unquote(parsed.path)).name
        default_ext = {"pptx": ".pptx", "html": ".html", "image": ".png", "pdf": ".pdf", "docx": ".docx", "xlsx": ".xlsx"}.get(kind, ".bin")
        base_name = _safe_path_segment(raw_name, fallback=f"turn{turn_num}_artifact_{idx}{default_ext}")
        if not Path(base_name).suffix:
            base_name = f"{base_name}{default_ext}"
        target_path = run_dir / base_name
        if target_path.exists():
            target_path = run_dir / f"t{turn_num}_{idx}_{base_name}"
        filename = target_path.name

        try:
            raw_bytes, ctype = await _download_artifact_bytes(
                client,
                url,
                explicit_token=explicit_token,
                gcloud_account=gcloud_account,
            )
            await asyncio.to_thread(target_path.write_bytes, raw_bytes)
        except Exception as exc:
            artifacts_out.append(
                {
                    "kind": kind,
                    "filename": filename,
                    "source_url": url,
                    "error": str(exc),
                }
            )
            continue

        mime_type = ctype or infer_mime_type(filename)
        entry: dict[str, Any] = {
            "kind": kind,
            "filename": filename,
            "mime_type": mime_type,
            "size_bytes": len(raw_bytes),
            "source_url": url,
            "local_path": str(target_path),
            "url": f"{web_prefix}/{filename}",
        }

        if kind == "pptx":
            slides_subdir_name = f"{target_path.stem}_slides"
            slides_dir = run_dir / slides_subdir_name
            try:
                pptx_info = await asyncio.to_thread(
                    inspect_pptx_file,
                    target_path,
                    output_images_dir=slides_dir,
                    file_prefix=f"{target_path.stem}_slide",
                    allow_wireframe_fallback=False,
                )
                for img_meta in pptx_info.get("rendered_images") or []:
                    if isinstance(img_meta, dict) and img_meta.get("filename"):
                        img_meta["url"] = f"{web_prefix}/{slides_subdir_name}/{img_meta['filename']}"
                entry["pptx_inspection"] = pptx_info
            except Exception as exc:
                entry["inspection_error"] = str(exc)
        elif kind == "html":
            imgs_subdir_name = f"{target_path.stem}_html_imgs"
            imgs_dir = run_dir / imgs_subdir_name
            try:
                slide_imgs = await asyncio.to_thread(
                    extract_html_embedded_images,
                    raw_bytes,
                    imgs_dir,
                    max_images=64,
                )
                for img_meta in slide_imgs:
                    if isinstance(img_meta, dict) and img_meta.get("filename"):
                        img_meta["url"] = f"{web_prefix}/{imgs_subdir_name}/{img_meta['filename']}"
                if slide_imgs:
                    entry["slide_images"] = slide_imgs
                html_meta = await asyncio.to_thread(
                    extract_html_preview_metadata,
                    raw_bytes,
                )
                if isinstance(html_meta, dict) and html_meta.get("options"):
                    entry["html_inspection"] = html_meta
            except Exception as exc:
                entry["inspection_error"] = str(exc)

        artifacts_out.append(entry)

    return artifacts_out


async def _invoke_hook(hook: Callable[..., Any] | None, *args: Any, **kwargs: Any) -> None:
    if hook is None:
        return
    res = hook(*args, **kwargs)
    if asyncio.iscoroutine(res):
        await res



async def execute_turn(
    history_turns: list[dict[str, str]],
    question: str,
    client: httpx.AsyncClient,
    config: dict[str, Any],
    explicit_token: str | None = None,
    adapter: Any = None,
    max_retries: int = 8,
    rate_limiter: _RateLimiter | None = None,
    *,
    session_id: str | None = None,
    user_id: str | None = None,
    attachments: list[dict[str, Any]] | None = None,
    on_stream_event: Callable[[dict[str, Any]], Awaitable[None] | None] | None = None,
) -> dict[str, Any]:
    """Execute one conversation turn against the configured agent endpoint with retries."""
    resolved_cfg = _apply_endpoint_autodetect(config)
    endpoint_url = str(resolved_cfg["endpoint"])
    auth_cfg = resolved_cfg.get("auth") or {}
    auth_mode = str(auth_cfg.get("mode") or "none").lower()
    req_cfg = resolved_cfg.get("request") or {}
    resp_cfg = resolved_cfg.get("response") or {}
    resp_mode = str(resp_cfg.get("mode") or "sse").lower()
    extra_headers = req_cfg.get("extra_headers") or {}

    request_body = _build_request_body(
        history_turns,
        question,
        req_cfg,
        adapter=adapter,
        session_id=session_id,
        user_id=user_id,
        attachments=attachments,
    )

    async def _attempt(attempt: int) -> dict[str, Any]:
        if attempt > 0 and on_stream_event is not None:
            await _invoke_hook(on_stream_event, {"type": "reset"})
        answer_parts: list[str] = []
        adk_partial_parts: list[str] = []
        adk_final_parts: list[str] = []
        sources: list[Any] = []
        grounding_chunks: list[dict[str, Any]] = []
        tool_events: list[dict[str, Any]] = []
        tool_calls: list[dict[str, Any]] = []
        state_deltas: list[dict[str, Any]] = []
        artifact_deltas: list[dict[str, Any]] = []
        authors: list[str] = []
        stream_error: str | None = None
        retry_after_s: float | None = None
        saw_partial = False

        try:
            headers = {"Content-Type": "application/json"}
            headers.update(
                await _build_auth_headers_async(auth_cfg, explicit_token=explicit_token)
            )
            if isinstance(extra_headers, dict):
                headers.update({str(k): str(v) for k, v in extra_headers.items()})

            if resp_mode in ("json", "adk-json"):
                response = await client.post(endpoint_url, headers=headers, json=request_body)
                if (
                    response.status_code == 401
                    and auth_mode in ("gcloud-id-token", "gcloud-access-token")
                    and not explicit_token
                ):
                    await _build_auth_headers_async(auth_cfg, explicit_token=None, force_refresh=True)
                    if attempt < max_retries - 1:
                        raise _RetryableCallError(f"HTTP 401: {response.text.strip()}")
                if response.status_code in (429, 503):
                    retry_after_s = _parse_retry_after(response.headers)
                if response.status_code != 200:
                    stream_error = f"HTTP {response.status_code}: {response.text.strip()}"
                else:
                    raw_json = response.json()
                    if adapter is not None and hasattr(adapter, "parse_response"):
                        parsed = adapter.parse_response(raw_json)
                        if on_stream_event is not None:
                            for tev in parsed.get("tool_events") or []:
                                await _invoke_hook(on_stream_event, {"type": "tool_event", "event": tev})
                            if parsed.get("sources"):
                                await _invoke_hook(on_stream_event, {"type": "sources", "sources": list(parsed["sources"])})
                            if parsed.get("text"):
                                await _invoke_hook(on_stream_event, {"type": "delta", "text": str(parsed["text"])})
                        return {"raw_response": parsed, "error": parsed.get("error")}
                    if resp_mode == "adk-json":
                        stream_error = _parse_adk_event(
                            raw_json,
                            adk_partial_parts,
                            adk_final_parts,
                            sources,
                            grounding_chunks,
                            tool_events=tool_events,
                            tool_calls=tool_calls,
                            state_deltas=state_deltas,
                            artifact_deltas=artifact_deltas,
                            authors=authors,
                        )
                    else:
                        stream_error = _parse_json_payload(
                            raw_json, resp_cfg, answer_parts, sources, tool_events=tool_events
                        )
                    if on_stream_event is not None:
                        for tev in tool_events:
                            await _invoke_hook(on_stream_event, {"type": "tool_event", "event": tev})
                        if sources:
                            await _invoke_hook(on_stream_event, {"type": "sources", "sources": list(sources)})
                        if resp_mode == "adk-json":
                            txt = (
                                "\n\n".join(p.strip() for p in adk_final_parts if p.strip()).strip()
                                if adk_final_parts
                                else "".join(adk_partial_parts).strip()
                            )
                        else:
                            txt = "".join(answer_parts).strip()
                        if txt:
                            await _invoke_hook(on_stream_event, {"type": "delta", "text": txt})
            else:
                async with client.stream(
                    "POST", endpoint_url, headers=headers, json=request_body
                ) as response:
                    if (
                        response.status_code == 401
                        and auth_mode in ("gcloud-id-token", "gcloud-access-token")
                        and not explicit_token
                    ):
                        await _build_auth_headers_async(auth_cfg, explicit_token=None, force_refresh=True)
                        if attempt < max_retries - 1:
                            err_body = (await response.aread()).decode("utf-8", errors="replace")
                            raise _RetryableCallError(f"HTTP 401: {err_body.strip()}")
                    if response.status_code in (429, 503):
                        retry_after_s = _parse_retry_after(response.headers)
                    if response.status_code != 200:
                        err_body = (await response.aread()).decode("utf-8", errors="replace")
                        stream_error = f"HTTP {response.status_code}: {err_body.strip()}"
                    else:
                        raw_lines: list[str] = []
                        async for raw_line in response.aiter_lines():
                            line = raw_line.strip()
                            if not line or line.startswith(":"):
                                continue
                            if line.startswith("data:"):
                                line = line[len("data:") :].strip()
                                if not line or line == "[DONE]":
                                    continue
                            if adapter is not None and hasattr(adapter, "parse_response"):
                                raw_lines.append(line)
                                continue

                            prev_ans_len = len(answer_parts)
                            prev_partial_len = len(adk_partial_parts)
                            prev_final_len = len(adk_final_parts)
                            prev_src_len = len(sources)
                            prev_tool_len = len(tool_events)

                            try:
                                payload = json.loads(line)
                                if resp_mode == "adk-stream":
                                    err = _parse_adk_event(
                                        payload,
                                        adk_partial_parts,
                                        adk_final_parts,
                                        sources,
                                        grounding_chunks,
                                        tool_events=tool_events,
                                        tool_calls=tool_calls,
                                        state_deltas=state_deltas,
                                        artifact_deltas=artifact_deltas,
                                        authors=authors,
                                    )
                                else:
                                    err = _parse_json_payload(
                                        payload,
                                        resp_cfg,
                                        answer_parts,
                                        sources,
                                        tool_events=tool_events,
                                    )
                                if err:
                                    stream_error = err
                            except json.JSONDecodeError:
                                if resp_mode == "adk-stream":
                                    adk_final_parts.append(line)
                                else:
                                    answer_parts.append(line)

                            if on_stream_event is not None:
                                if len(tool_events) > prev_tool_len:
                                    for tev in tool_events[prev_tool_len:]:
                                        await _invoke_hook(
                                            on_stream_event,
                                            {"type": "tool_event", "event": tev},
                                        )
                                if len(sources) > prev_src_len:
                                    await _invoke_hook(
                                        on_stream_event,
                                        {"type": "sources", "sources": list(sources)},
                                    )
                                if resp_mode == "adk-stream":
                                    if len(adk_partial_parts) > prev_partial_len:
                                        saw_partial = True
                                        delta = "".join(adk_partial_parts[prev_partial_len:])
                                        if delta:
                                            await _invoke_hook(
                                                on_stream_event,
                                                {"type": "delta", "text": delta},
                                            )
                                    elif len(adk_final_parts) > prev_final_len and not saw_partial:
                                        chunk = "\n\n".join(
                                            p.strip()
                                            for p in adk_final_parts[prev_final_len:]
                                            if p.strip()
                                        )
                                        if chunk:
                                            prefix = "\n\n" if prev_final_len > 0 else ""
                                            await _invoke_hook(
                                                on_stream_event,
                                                {"type": "delta", "text": prefix + chunk},
                                            )
                                elif len(answer_parts) > prev_ans_len:
                                    delta = "".join(answer_parts[prev_ans_len:])
                                    if delta:
                                        await _invoke_hook(
                                            on_stream_event,
                                            {"type": "delta", "text": delta},
                                        )

                        if adapter is not None and hasattr(adapter, "parse_response"):
                            parsed = adapter.parse_response(raw_lines)
                            if on_stream_event is not None:
                                for tev in parsed.get("tool_events") or []:
                                    await _invoke_hook(on_stream_event, {"type": "tool_event", "event": tev})
                                if parsed.get("sources"):
                                    await _invoke_hook(on_stream_event, {"type": "sources", "sources": list(parsed["sources"])})
                                if parsed.get("text"):
                                    await _invoke_hook(on_stream_event, {"type": "delta", "text": str(parsed["text"])})
                            return {"raw_response": parsed, "error": parsed.get("error")}
        except _RetryableCallError:
            raise
        except Exception as exc:
            stream_error = str(exc) or exc.__class__.__name__

        if (
            stream_error
            and _is_retryable_error(stream_error)
            and attempt < max_retries - 1
        ):
            raise _RetryableCallError(stream_error, retry_after_s=retry_after_s)

        if resp_mode in ("adk-stream", "adk-json"):
            if adk_final_parts:
                final_text = "\n\n".join(p.strip() for p in adk_final_parts if p.strip()).strip()
            else:
                final_text = "".join(adk_partial_parts).strip()
        else:
            final_text = "".join(answer_parts).strip()

        raw_response: dict[str, Any] = {
            "text": final_text,
            "sources": sources,
        }
        if tool_events:
            raw_response["tool_events"] = tool_events
        if grounding_chunks:
            raw_response["grounding_metadata"] = {"grounding_chunks": grounding_chunks}
        if tool_calls:
            raw_response["tool_calls"] = tool_calls
        if state_deltas:
            raw_response["state_deltas"] = state_deltas
        if artifact_deltas:
            raw_response["artifact_deltas"] = artifact_deltas
        if authors:
            raw_response["authors"] = authors
        if stream_error:
            raw_response["error"] = stream_error
        return {"raw_response": raw_response, "error": stream_error}

    return await _run_with_retry(
        _attempt,
        max_retries=max_retries,
        base_seconds=2.0,
        cap_seconds=45.0,
        rate_limiter=rate_limiter,
    )


def _normalize_item_turns(item: dict[str, Any]) -> list[dict[str, Any]]:
    """Normalize a multi-turn ('turns' list) or single-turn ('question') test item."""
    raw_turns = item.get("turns")
    normalized: list[dict[str, Any]] = []
    if isinstance(raw_turns, list):
        for t in raw_turns:
            if not isinstance(t, dict):
                continue
            q = str(t.get("question") or "").strip()
            atts = normalize_attachments(t.get("attachments"))
            if not q and not atts:
                continue
            if not q and atts:
                q = f"[Attached {', '.join(a['name'] for a in atts)}]"
            exp = merge_expected_fields(t)
            turn_obj: dict[str, Any] = {
                "question": q,
                "expected": exp,
                "expected_answer": str(t.get("expected_answer") or ""),
                "expected_behavior": str(t.get("expected_behavior") or ""),
            }
            if atts:
                turn_obj["attachments"] = atts
            normalized.append(turn_obj)
        return normalized

    q = str(item.get("question") or "").strip()
    atts = normalize_attachments(item.get("attachments"))
    if q or atts:
        if not q and atts:
            q = f"[Attached {', '.join(a['name'] for a in atts)}]"
        exp = merge_expected_fields(item)
        turn_obj = {
            "question": q,
            "expected": exp,
            "expected_answer": str(item.get("expected_answer") or ""),
            "expected_behavior": str(item.get("expected_behavior") or ""),
        }
        if atts:
            turn_obj["attachments"] = atts
        normalized.append(turn_obj)
    return normalized


def _get_turn_review(turn_rec: dict[str, Any]) -> dict[str, Any]:
    return turn_rec.get("eval_review") or turn_rec.get("uat_review") or {}


def _aggregate_conversation_review(
    turn_records: list[dict[str, Any]],
    evaluate: bool = True,
) -> dict[str, Any]:
    """Aggregate per-turn eval_review objects into a conversation-level summary."""
    if not evaluate or not turn_records:
        return {"status": "PENDING_REVIEW", "score": 0.0, "notes": ""}

    evaluated_turns = [
        t
        for t in turn_records
        if str(_get_turn_review(t).get("status", "")).upper() in _EVALUATED_STATUSES
    ]
    if not evaluated_turns:
        return {"status": "PENDING_REVIEW", "score": 0.0, "notes": ""}

    statuses = [
        str(_get_turn_review(t).get("status", "PENDING_REVIEW")).upper()
        for t in evaluated_turns
    ]
    scores = [
        float(
            _get_turn_review(t).get(
                "score",
                score_from_status(str(_get_turn_review(t).get("status", ""))),
            )
        )
        for t in evaluated_turns
    ]
    avg_score = round(sum(scores) / len(scores), 2) if scores else 0.0
    total_evaluated = len(evaluated_turns)
    pass_turns = sum(1 for s in statuses if s == "PASS")

    if all(s == "PASS" for s in statuses):
        return {
            "status": "PASS",
            "score": avg_score,
            "notes": "",
        }

    for target_status in ("FAIL", "PARTIAL"):
        if any(s == target_status for s in statuses):
            notes = [
                f"Turn {t.get('turn', idx)}: {_get_turn_review(t).get('notes') or target_status}"
                for idx, t in enumerate(evaluated_turns, 1)
                if str(_get_turn_review(t).get("status", "")).upper() == target_status
            ]
            return {
                "status": target_status,
                "score": avg_score,
                "notes": f"Passed {pass_turns}/{total_evaluated} turns. " + " | ".join(notes),
            }

    return {"status": "PENDING_REVIEW", "score": avg_score, "notes": ""}


async def evaluate_turn_result(
    record: dict[str, Any],
    history: list[dict[str, Any]] | None,
    agent_name: str,
    judge_cfg: dict[str, Any],
    domain_rubric: str = "",
    max_retries: int = 8,
    judge_semaphore: asyncio.Semaphore | None = None,
    judge_rate_limiter: _RateLimiter | None = None,
) -> dict[str, Any]:
    """Evaluate a single Eval turn using Gemini LLM-as-a-Judge with structured JSON output."""
    raw_resp = record.get("raw_response") or {}
    exec_err = record.get("error") or raw_resp.get("error")
    if exec_err:
        return {
            "status": "FAIL",
            "score": score_from_status("FAIL"),
            "notes": f"Execution error: {exec_err}",
        }

    from google.genai import types  # type: ignore

    client = await _get_judge_client_async(judge_cfg)
    judge_model = str(judge_cfg.get("model") or DEFAULT_JUDGE_MODEL)

    sources = raw_resp.get("sources") or []
    gm = raw_resp.get("grounding_metadata") or {}
    g_chunks = gm.get("grounding_chunks") or []
    rag_summary = []
    for gc in g_chunks:
        rc = (gc.get("retrieved_context") if isinstance(gc, dict) else None) or {}
        if rc:
            rag_summary.append(
                {
                    "title": rc.get("title", ""),
                    "text_snippet": (rc.get("text") or "")[:1200],
                }
            )

    history_block = ""
    if history:
        lines = []
        for h in history:
            t_num = h.get("turn", "?")
            h_raw = h.get("raw_response") or {}
            lines.append(f"- **Turn {t_num} User**: {h.get('question', '')}")
            lines.append(f"- **Turn {t_num} Assistant**: {h_raw.get('text', '')}")
        history_block = "### Prior Conversation History\n" + "\n".join(lines) + "\n\n"

    domain_block = ""
    if domain_rubric.strip():
        domain_block = f"\n### Domain-Specific Evaluation Rules\n{domain_rubric.strip()}\n"

    actual_answer = raw_resp.get("text", "")
    grounding_info = (
        json.dumps(rag_summary, ensure_ascii=False)
        if rag_summary
        else json.dumps({"streamed_sources": sources}, ensure_ascii=False)
    )
    unified_expected = merge_expected_fields(record)

    extra_sections: list[str] = []

    input_atts = record.get("attachments") or []
    if input_atts:
        att_lines = [
            f"- `{a.get('name', 'attachment')}` ({a.get('mime_type', 'application/octet-stream')})"
            for a in input_atts
            if isinstance(a, dict)
        ]
        if att_lines:
            extra_sections.append("### Input Attachments\n" + "\n".join(att_lines))

    tool_calls = raw_resp.get("tool_calls") or []
    authors = raw_resp.get("authors") or []
    if tool_calls or authors:
        tc_payload = {
            "authors": authors,
            "tool_calls": _truncate_nested(tool_calls, max_str=8000, max_items=40),
        }
        extra_sections.append(
            "### Tool Calls\n```json\n"
            + json.dumps(tc_payload, ensure_ascii=False, indent=2)
            + "\n```"
        )

    sess_summary = raw_resp.get("session_state_summary") or {}
    if sess_summary:
        extra_sections.append(
            "### Session State Logs\n```json\n"
            + json.dumps(_truncate_nested(sess_summary, max_str=4000, max_items=30), ensure_ascii=False, indent=2)
            + "\n```"
        )

    artifacts = raw_resp.get("artifacts") or []
    ver_receipt = raw_resp.get("verification_receipt")
    if artifacts or ver_receipt:
        art_lines: list[str] = []
        if ver_receipt:
            art_lines.append(
                f"- **Verification Receipt**: `{json.dumps(ver_receipt, ensure_ascii=False)}`"
            )
        for art in artifacts:
            if not isinstance(art, dict):
                continue
            if art.get("error"):
                art_lines.append(f"- `{art.get('filename', 'artifact')}` ({art.get('kind')}): DOWNLOAD ERROR: {art['error']}")
                continue
            line = f"- `{art.get('filename', 'artifact')}` (`{art.get('kind')}`, {art.get('size_bytes', 0)} bytes)"
            if art.get("slide_images"):
                line += f" — extracted {len(art['slide_images'])} visual slide image(s)"
            art_lines.append(line)

            hinsp = art.get("html_inspection")
            if isinstance(hinsp, dict) and hinsp.get("options"):
                art_lines.append("  - **HTML Preview Design Options**:")
                for opt in hinsp["options"]:
                    if not isinstance(opt, dict):
                        continue
                    opt_id = str(opt.get("option_id") or "")
                    opt_label = str(opt.get("label") or opt_id)
                    opt_summary = str(opt.get("summary") or "").strip()
                    art_lines.append(
                        f"    - `{opt_id}` ({opt_label})"
                        + (f": {opt_summary}" if opt_summary else "")
                    )
                    for sl in opt.get("slides") or []:
                        if not isinstance(sl, dict):
                            continue
                        badges_str = ", ".join(str(b) for b in (sl.get("badges") or []) if b)
                        detail_str = str(sl.get("layout_detail") or "").strip()
                        meta_parts = [p for p in (badges_str, detail_str) if p]
                        meta_suffix = f" [{' | '.join(meta_parts)}]" if meta_parts else ""
                        art_lines.append(
                            f"      - Slide {sl.get('slide')}: {sl.get('title') or '(untitled)'}{meta_suffix}"
                        )
                        custom_code = sl.get("custom_code")
                        if isinstance(custom_code, str) and custom_code.strip():
                            code_body = custom_code.strip()
                            if len(code_body) > 24000:
                                code_body = code_body[:24000] + "\n# ... [truncated]"
                            art_lines.append(f"```python\n{code_body}\n```")

            pinsp = art.get("pptx_inspection")
            if isinstance(pinsp, dict):
                if pinsp.get("qa_warnings"):
                    art_lines.append(
                        "  - **PPTX QA Warnings**: " + "; ".join(str(w) for w in pinsp["qa_warnings"][:50])
                    )
                if pinsp.get("python_repr"):
                    art_lines.append(f"```python\n{pinsp['python_repr'][:60000]}\n```")
        if art_lines:
            extra_sections.append(
                "### Output Artifacts & Programmatic Inspection\n" + "\n".join(art_lines)
            )

    extra_context_block = ("\n\n" + "\n\n".join(extra_sections)) if extra_sections else ""

    # Collect visual image Parts with interleaved descriptive labels (input images, HTML slide WebPs, real PPTX slide PNGs, direct image outputs)
    visual_items: list[tuple[str, Any]] = []
    max_judge_images = int(judge_cfg.get("max_images") or 64)
    max_single_image_bytes = 8 * 1024 * 1024

    def _append_image_bytes(raw_bytes: bytes | None, mime: str, label: str) -> None:
        if len(visual_items) >= max_judge_images or not raw_bytes:
            return
        if len(raw_bytes) > max_single_image_bytes:
            return
        norm_mime = mime.split(";", 1)[0].strip().lower()
        if not norm_mime.startswith("image/"):
            return
        idx_label = f"Image {len(visual_items) + 1} — {label}"
        visual_items.append((idx_label, types.Part.from_bytes(data=raw_bytes, mime_type=norm_mime)))

    def _append_image_path(path_str: Any, mime: str, label: str) -> None:
        if len(visual_items) >= max_judge_images or not path_str:
            return
        p = Path(str(path_str))
        if p.is_file():
            try:
                _append_image_bytes(p.read_bytes(), mime, label)
            except Exception:
                pass

    for att in (record.get("_runtime_attachments") or input_atts):
        if not isinstance(att, dict):
            continue
        mime = str(att.get("mime_type") or "")
        if mime.startswith("image/") and isinstance(att.get("data_b64"), str) and att["data_b64"]:
            try:
                _append_image_bytes(
                    base64.b64decode(att["data_b64"]),
                    mime,
                    f"Input attachment: {att.get('name') or 'image'}",
                )
            except Exception:
                pass

    for art in artifacts:
        if not isinstance(art, dict) or art.get("error"):
            continue
        if art.get("kind") == "image":
            _append_image_path(
                art.get("local_path"),
                str(art.get("mime_type") or "image/png"),
                f"Output image: {art.get('filename') or 'image'}",
            )
        for simg in art.get("slide_images") or []:
            if isinstance(simg, dict):
                opt_lbl = simg.get("option") or "preview"
                sl_num = simg.get("slide")
                sl_part = f", Slide {sl_num}" if sl_num is not None else ""
                _append_image_path(
                    simg.get("path"),
                    str(simg.get("mime_type") or "image/webp"),
                    f"HTML Preview ({opt_lbl}{sl_part}): {simg.get('filename') or ''}".rstrip(": "),
                )
        pinsp = art.get("pptx_inspection")
        if isinstance(pinsp, dict):
            for rimg in pinsp.get("rendered_images") or []:
                if not isinstance(rimg, dict):
                    continue
                if str(rimg.get("renderer") or "").lower() == "pillow":
                    continue
                sl_num = rimg.get("slide")
                sl_part = f", Slide {sl_num}" if sl_num is not None else ""
                _append_image_path(
                    rimg.get("path"),
                    str(rimg.get("mime_type") or "image/png"),
                    f"Exported PPTX ({art.get('filename') or 'deck.pptx'}{sl_part})",
                )

    multimodal_note = ""
    if visual_items:
        manifest = "; ".join(lbl for lbl, _ in visual_items)
        multimodal_note = (
            f"\n- **Visual Attachments Included**: {len(visual_items)} labeled image(s) attached in this request "
            f"({manifest}). Inspect visual layout, typography, colors, overlap, contrast, and alignment carefully."
        )

    eval_prompt = f"""You are a strict Eval QA Evaluator for {agent_name}.
Evaluate the following Eval conversation turn by comparing `actual_answer` (and its citations/grounding, tool calls, session logs, and inspected visual/file artifacts) against the unified `expectation`, taking into account any prior conversation history.

{history_block}### Current Eval Turn to Evaluate
- **ID**: {record.get("id")}
- **Turn**: {record.get("turn", 1)}
- **Question**: {record.get("question")}
- **Expectation (Expected Answer & Behavior)**:
{unified_expected or "(None specified)"}
- **Actual Answer**:
{actual_answer}
- **Retrieved Sources / Grounding Info**: {grounding_info}{multimodal_note}{extra_context_block}

### Core Evaluation Guidelines
Evaluate **every individual requirement point** in `expectation` (including point-form items) and any `Domain-Specific Evaluation Rules`:
1. **Behavioral Compliance**:
   - Verify `actual_answer` obeys all positive behavioral requirements and negative constraints stated in `expectation` (language/tone, multi-turn context retention, citation formatting, tool invocation, refusal/scope rules, and no hallucinated or fabricated facts).
2. **Answer & Artifact Quality**:
   - Verify `actual_answer` (and any generated HTML/PPTX/image artifacts and inspected OOXML/Python code) satisfies each factual, structural, and visual requirement in `expectation`.
3. **Status (`status`)**:
   - `"PASS"`: Every requirement point in `expectation` passes AND behavioral compliance passes.
   - `"PARTIAL"`: Behavioral compliance passes AND only minor/non-hallucinatory requirement points are partially met or omitted.
   - `"FAIL"`: Behavioral compliance fails, hallucinated/fabricated content occurs, OR major requirement points fail.
4. **Exception-Only Notes (`notes`)**:
   - When `status` is `"PASS"`: return an **empty string** `""` for `notes` (zero remarks, summaries, or praise for passing expectations).
   - When `status` is `"PARTIAL"` or `"FAIL"`: output **ONLY** the failed or incomplete requirement points as concise Markdown bullet points (`- <Requirement>: <concrete failure/gap observed>`). Omit every passing point. Keep each bullet crisp, specific, and factual.
{domain_block}
Return a JSON object with keys: `status` ("PASS", "PARTIAL", or "FAIL") and `notes` (`""` when `"PASS"`; otherwise concise Markdown bullet points listing only failed/incomplete items).
"""

    response_schema = {
        "type": "OBJECT",
        "properties": {
            "status": {"type": "STRING", "enum": ["PASS", "PARTIAL", "FAIL"]},
            "notes": {"type": "STRING"},
        },
        "required": ["status", "notes"],
    }

    contents_payload: Any
    if visual_items:
        contents_payload = [eval_prompt]
        for img_label, img_part in visual_items:
            contents_payload.append(img_label)
            contents_payload.append(img_part)
    else:
        contents_payload = eval_prompt
    async def _call_judge(_attempt: int) -> dict[str, Any]:
        resp = await client.aio.models.generate_content(
            model=judge_model,
            contents=contents_payload,
            config=types.GenerateContentConfig(
                response_mime_type="application/json",
                response_schema=response_schema,
                temperature=0.0,
            ),
        )
        parsed = json.loads(resp.text or "{}")
        raw_status = str(parsed.get("status", "FAIL")).strip().upper()
        status = raw_status if raw_status in _EVALUATED_STATUSES else "FAIL"
        notes = "" if status == "PASS" else str(parsed.get("notes", "")).strip()
        return {
            "status": status,
            "score": score_from_status(status),
            "notes": notes,
        }

    try:
        return await _run_with_retry(
            _call_judge,
            max_retries=max_retries,
            base_seconds=2.0,
            cap_seconds=45.0,
            rate_limiter=judge_rate_limiter,
            semaphore=judge_semaphore,
        )
    except Exception as exc:
        last_err = str(exc) or exc.__class__.__name__

    return {
        "status": "FAIL",
        "score": score_from_status("FAIL"),
        "notes": f"LLM-as-a-Judge error: {last_err}",
    }


async def synthesize_conversation_review_notes(
    *,
    case_id: str,
    turn_records: list[dict[str, Any]],
    conv_review: dict[str, Any],
    agent_name: str,
    judge_cfg: dict[str, Any],
    domain_rubric: str = "",
    max_retries: int = 4,
    judge_semaphore: asyncio.Semaphore | None = None,
    judge_rate_limiter: _RateLimiter | None = None,
) -> str | None:
    """Synthesize a concise, black-box cross-turn Case-level AI Review for multi-turn PARTIAL/FAIL cases."""
    status_upper = str(conv_review.get("status") or "").upper()
    if status_upper not in ("PARTIAL", "FAIL"):
        return None

    evaluated_turns = [
        t
        for t in turn_records
        if str(_get_turn_review(t).get("status", "")).upper() in _EVALUATED_STATUSES
    ]
    if len(evaluated_turns) < 2:
        return None

    try:
        client = await _get_judge_client_async(judge_cfg)
    except Exception:
        return None
    if client is None or not hasattr(client, "aio"):
        return None

    from google.genai import types  # type: ignore

    judge_model = str(judge_cfg.get("model") or DEFAULT_JUDGE_MODEL)
    pass_turns = sum(
        1
        for t in evaluated_turns
        if str(_get_turn_review(t).get("status", "")).upper() == "PASS"
    )
    total_evaluated = len(evaluated_turns)

    turn_blocks: list[str] = []
    for idx, t in enumerate(turn_records, 1):
        t_num = t.get("turn", idx)
        raw_resp = t.get("raw_response") or {}
        t_rev = _get_turn_review(t)
        t_status = str(t_rev.get("status") or "NOT_EVALUATED").upper()
        t_score = t_rev.get("score")
        t_notes = str(t_rev.get("notes") or "").strip()
        q_text = str(t.get("question") or "").strip()[:1500]
        exp_text = merge_expected_fields(t)[:1500]
        ans_text = str(raw_resp.get("text") or raw_resp.get("error") or "").strip()[:2500]

        tool_names = [
            str(tc.get("name") or "")
            for tc in (raw_resp.get("tool_calls") or [])
            if isinstance(tc, dict) and tc.get("name")
        ]
        art_summaries: list[str] = []
        for art in raw_resp.get("artifacts") or []:
            if not isinstance(art, dict):
                continue
            fname = str(art.get("filename") or "artifact")
            kind = str(art.get("kind") or "")
            pinsp = art.get("pptx_inspection")
            qa_warns = (
                [str(w) for w in (pinsp.get("qa_warnings") or [])[:10]]
                if isinstance(pinsp, dict)
                else []
            )
            item = f"{fname} ({kind})" if kind else fname
            if qa_warns:
                item += f" [QA warnings: {'; '.join(qa_warns)}]"
            art_summaries.append(item)

        lines = [
            f"### Turn {t_num} ({t_status}{f', score={t_score}' if t_score is not None else ''})",
            f"- **User Question**: {q_text or '(none)'}",
            f"- **Expectation**: {exp_text or '(none specified)'}",
            f"- **Agent Answer**: {ans_text or '(empty)'}",
        ]
        if tool_names:
            lines.append(f"- **Tool Calls**: {', '.join(tool_names[:20])}")
        if art_summaries:
            lines.append(f"- **Artifacts**: {'; '.join(art_summaries[:10])}")
        if t_notes:
            lines.append(f"- **Turn AI Review Notes**: {t_notes[:1500]}")
        turn_blocks.append("\n".join(lines))

    domain_block = (
        f"\n### Domain-Specific Evaluation Rules\n{domain_rubric.strip()}\n"
        if domain_rubric.strip()
        else ""
    )

    synth_prompt = f"""You are writing the Case-level AI Review summary for a multi-turn evaluation of {agent_name}.

### Case Overview
- **Case ID**: {case_id}
- **Overall Status**: {status_upper} ({pass_turns}/{total_evaluated} evaluated turns passed, mean score={conv_review.get('score')})
{domain_block}
### Full Conversation & Per-Turn Reviews
{chr(10).join(turn_blocks)}

### Instructions
Write a concise, high-signal Case-level AI Review for the whole conversation:
1. **Do NOT repeat per-turn lists**: The UI already shows each turn's detailed AI Review next to that turn. Do NOT copy-paste or mechanically list `Turn 1: ... | Turn 2: ...` one by one.
2. **Synthesize across turns naturally**: Decide yourself what is most important to highlight based on the conversation—for example, recurring gaps appearing across multiple turns, how an earlier turn's output carried over into later turns, cross-turn consistency/coherence, or separating core failures from minor localized issues. Do NOT use rigid headings or forced template sections.
3. **Strictly Black-Box / Observable Evidence Only**: You do NOT have access to the agent's source code, system prompt, or internal implementation. Never speculate about internal code/prompt root causes and never suggest code or prompt fixes. Describe only observable conversation behaviors, outputs, tool calls, artifacts, and gaps against expectations.
4. **Concise Formatting**: Keep it tight and scannable in plain Markdown (1 short paragraph or up to 3 concise bullets; no top-level headings; no redundant status prefix like "Passed X/Y turns"). Match the primary language of the turn review notes and user questions (e.g., Traditional Chinese if those are in Traditional Chinese, otherwise English).

Return JSON with key `notes`."""

    response_schema = {
        "type": "OBJECT",
        "properties": {
            "notes": {"type": "STRING"},
        },
        "required": ["notes"],
    }

    async def _call_synth(_attempt: int) -> str | None:
        resp = await client.aio.models.generate_content(
            model=judge_model,
            contents=synth_prompt,
            config=types.GenerateContentConfig(
                response_mime_type="application/json",
                response_schema=response_schema,
                temperature=0.0,
            ),
        )
        parsed = json.loads(resp.text or "{}")
        text = str(parsed.get("notes") or "").strip()
        return text or None

    try:
        return await _run_with_retry(
            _call_synth,
            max_retries=max_retries,
            base_seconds=1.5,
            cap_seconds=30.0,
            rate_limiter=judge_rate_limiter,
            semaphore=judge_semaphore,
        )
    except Exception:
        return None


def _load_cached_turns(
    target_turn: int | None,
    from_results: Path | None,
    default_output: Path | None,
) -> dict[str, dict[int, dict[str, Any]]]:
    """Load prior turns from an existing results JSON when --turn replay is active."""
    cached: dict[str, dict[int, dict[str, Any]]] = {}
    if target_turn is None or target_turn <= 1:
        return cached
    cache_path = from_results or (default_output if (default_output and default_output.is_file()) else None)
    if not cache_path or not cache_path.is_file():
        return cached
    try:
        cached_list = json.loads(cache_path.read_text(encoding="utf-8"))
        if isinstance(cached_list, list):
            for rec in cached_list:
                cid = str(rec.get("id", ""))
                t_map = {
                    tr["turn"]: tr
                    for tr in (rec.get("turns") or [])
                    if isinstance(tr, dict) and isinstance(tr.get("turn"), int)
                }
                if cid and t_map:
                    cached[cid] = t_map
    except Exception as exc:
        print(f"Warning: could not load cached turns from {cache_path}: {exc}")
    return cached


def load_suite_eval_config(
    db: AskWorkbenchDB | None = None,
    *,
    db_path: Path | None = None,
    suite_id: str | None = None,
    env: EnvName | str | None = None,
    config_path: Path | None = None,
    rubric_path: Path | None = None,
    overrides: dict[str, Any] | None = None,
) -> tuple[dict[str, Any], str]:
    """Build normalized runner config and domain rubric from AskWorkbenchDB or JSON file."""
    cfg: dict[str, Any] = {
        "agent_name": "AI Agent",
        "endpoint": "",
        "auth": {"mode": "auto"},
        "request": {"format": "auto"},
        "response": {"mode": "auto", "text_field": "text", "sources_field": "sources", "error_field": "error"},
        "judge": {"backend": "auto", "model": DEFAULT_JUDGE_MODEL, "location": DEFAULT_JUDGE_LOCATION},
        "concurrency": DEFAULT_CONCURRENCY,
        "timeout_seconds": DEFAULT_TIMEOUT_SECONDS,
    }
    config_dir = Path.cwd()
    domain_rubric = ""

    resolved_db = db or (AskWorkbenchDB(db_path) if (db_path and suite_id) else None)
    if resolved_db and suite_id:
        suite = resolved_db.get_suite(suite_id)
        target_env = str(env or suite["env"]).strip().lower() or "dev"
        env_ep_cfg = resolved_db.get_env_endpoint_config(suite["project_id"], target_env)
        user_cfg = merge_env_endpoint_into_config(
            env_ep_cfg,
            strip_suite_concurrency(suite.get("config") or {}),
        )
        if isinstance(user_cfg, dict):
            user_cfg = strip_suite_concurrency(user_cfg)
            for key, val in user_cfg.items():
                if isinstance(val, dict) and isinstance(cfg.get(key), dict):
                    cfg[key].update(val)
                else:
                    cfg[key] = val
        cfg["concurrency"] = resolved_db.get_eval_concurrency()
        if not cfg.get("agent_name") or cfg["agent_name"] == "AI Agent":
            cfg["agent_name"] = suite.get("name") or "AI Agent"
        domain_rubric = str(suite.get("rubric_md") or "")
    elif config_path:
        if not config_path.is_file():
            raise FileNotFoundError(f"Config file not found: {config_path}")
        config_dir = config_path.resolve().parent
        user_cfg = json.loads(config_path.read_text(encoding="utf-8"))
        for key, val in user_cfg.items():
            if isinstance(val, dict) and isinstance(cfg.get(key), dict):
                cfg[key].update(val)
            else:
                cfg[key] = val

    if overrides:
        for k, v in overrides.items():
            if v is None:
                continue
            if k in ("auth_mode",):
                cfg["auth"]["mode"] = v
            elif k in ("gcloud_account",):
                cfg["auth"]["gcloud_account"] = v
            elif k in ("request_format",):
                cfg["request"]["format"] = v
            elif k in ("response_mode",):
                cfg["response"]["mode"] = v
            elif k in ("project_id",):
                cfg["judge"]["project_id"] = v
            elif k in ("judge_location",):
                cfg["judge"]["location"] = v
            elif k in ("judge_model",):
                cfg["judge"]["model"] = v
            else:
                cfg[k] = v

    if not cfg.get("endpoint"):
        raise ValueError(
            "Missing endpoint URL. Configure Endpoint in Project Settings -> Environments or pass --endpoint."
        )

    cfg = _apply_endpoint_autodetect(cfg)

    eff_rubric = rubric_path
    if not eff_rubric and cfg["judge"].get("rubric_file"):
        rp = Path(cfg["judge"]["rubric_file"])
        cand = rp if rp.is_absolute() else (config_dir / rp)
        if cand.is_file():
            eff_rubric = cand

    if eff_rubric:
        if not eff_rubric.is_file():
            raise FileNotFoundError(f"Rubric file not found: {eff_rubric}")
        domain_rubric = eff_rubric.read_text(encoding="utf-8")

    return cfg, domain_rubric


async def _resolve_config_async(
    config: dict[str, Any],
    *,
    explicit_token: str | None = None,
    log_callback: Callable[[str], None] | None = None,
) -> dict[str, Any]:
    """Auto-detect and optionally resolve remote Gemini Enterprise / Agent Engine endpoints."""
    resolved_cfg = _apply_endpoint_autodetect(config)
    raw_endpoint = str(resolved_cfg.get("endpoint") or "").strip()
    detected_target = detect_endpoint_target(raw_endpoint) if raw_endpoint else None
    if detected_target and detected_target.needs_remote_resolution:
        async def _fetch_access_token() -> str:
            return await asyncio.to_thread(
                get_gcloud_access_token,
                explicit_token=explicit_token,
                gcloud_account=(resolved_cfg.get("auth") or {}).get("gcloud_account"),
            )

        resolved_target = await resolve_endpoint_target_async(
            raw_endpoint,
            fetch_remote=True,
            async_token_provider=_fetch_access_token,
        )
        resolved_cfg = dict(resolved_cfg)
        resolved_cfg["endpoint"] = resolved_target.normalized_endpoint
        auth_cfg_mut = dict(resolved_cfg.get("auth") or {})
        req_cfg_mut = dict(resolved_cfg.get("request") or {})
        resp_cfg_mut = dict(resolved_cfg.get("response") or {})
        if str(auth_cfg_mut.get("mode") or "auto").lower() in ("auto", "none"):
            auth_cfg_mut["mode"] = resolved_target.auth_mode
        if str(req_cfg_mut.get("format") or "auto").lower() in ("auto", "gemini-contents"):
            req_cfg_mut["format"] = resolved_target.request_format
        if str(resp_cfg_mut.get("mode") or "auto").lower() in ("auto", "sse"):
            resp_cfg_mut["mode"] = resolved_target.response_mode
        if resolved_target.user_project and not auth_cfg_mut.get("user_project"):
            auth_cfg_mut["user_project"] = resolved_target.user_project
        resolved_cfg["auth"] = auth_cfg_mut
        resolved_cfg["request"] = req_cfg_mut
        resolved_cfg["response"] = resp_cfg_mut
        if log_callback is not None:
            log_callback(
                f"Resolved Target: {resolved_target.label} -> {resolved_target.normalized_endpoint}"
            )
    return resolved_cfg


async def stream_playground_turn(
    *,
    history_turns: list[dict[str, str]],
    question: str,
    config: dict[str, Any],
    explicit_token: str | None = None,
    session_id: str | None = None,
    user_id: str | None = None,
    attachments: list[dict[str, Any]] | None = None,
) -> AsyncIterator[dict[str, Any]]:
    """Stream a single interactive Playground turn against the active suite's target agent."""
    resolved_cfg = await _resolve_config_async(config, explicit_token=explicit_token)
    endpoint_url = str(resolved_cfg["endpoint"])
    auth_cfg = resolved_cfg.get("auth") or {}
    auth_mode = str(auth_cfg.get("mode") or "none").lower()
    req_cfg = resolved_cfg.get("request") or {}
    req_format = str(req_cfg.get("format") or "gemini-contents").lower()
    resp_cfg = resolved_cfg.get("response") or {}
    resp_mode = str(resp_cfg.get("mode") or "sse").lower()
    extra_headers = req_cfg.get("extra_headers") or {}
    timeout_s = float(resolved_cfg.get("timeout_seconds") or DEFAULT_TIMEOUT_SECONDS)

    use_adk_session = req_format == "adk-reasoning-engine" and bool(
        req_cfg.get("create_session", True)
    )
    eff_user_id = str(
        user_id or req_cfg.get("user_id") or f"ask-playground-{int(time.time())}"
    )

    timeout_cfg = httpx.Timeout(connect=30.0, read=timeout_s, write=30.0, pool=30.0)
    async with httpx.AsyncClient(timeout=timeout_cfg) as http_client:
        active_session_id = session_id.strip() if session_id and session_id.strip() else None
        if use_adk_session and not active_session_id:
            try:
                active_session_id = await _create_adk_session(
                    http_client,
                    endpoint_url=endpoint_url,
                    auth_cfg=auth_cfg,
                    user_id=eff_user_id,
                    explicit_token=explicit_token,
                    extra_headers=extra_headers,
                )
            except Exception as exc:
                err_msg = f"ADK create_session failed: {exc}"
                yield {
                    "type": "done",
                    "session_id": None,
                    "user_id": eff_user_id,
                    "raw_response": {"text": "", "sources": [], "error": err_msg},
                    "error": err_msg,
                }
                return

        if active_session_id:
            yield {
                "type": "session",
                "session_id": active_session_id,
                "user_id": eff_user_id,
            }

        if resp_mode in ("json", "adk-json"):
            exec_data = await execute_turn(
                history_turns=history_turns,
                question=question,
                client=http_client,
                config=resolved_cfg,
                explicit_token=explicit_token,
                max_retries=2,
                session_id=active_session_id,
                user_id=eff_user_id if req_format == "adk-reasoning-engine" else None,
                attachments=attachments,
            )
            raw_response = exec_data["raw_response"]
            for tev in raw_response.get("tool_events") or []:
                yield {"type": "tool_event", "event": tev}
            if raw_response.get("sources"):
                yield {"type": "sources", "sources": raw_response["sources"]}
            if raw_response.get("text"):
                yield {"type": "delta", "text": raw_response["text"]}
            yield {
                "type": "done",
                "session_id": active_session_id,
                "user_id": eff_user_id,
                "raw_response": raw_response,
                "error": exec_data.get("error"),
            }
            return

        request_body = _build_request_body(
            history_turns,
            question,
            req_cfg,
            session_id=active_session_id,
            user_id=eff_user_id if req_format == "adk-reasoning-engine" else None,
            attachments=attachments,
        )

        answer_parts: list[str] = []
        adk_partial_parts: list[str] = []
        adk_final_parts: list[str] = []
        sources: list[Any] = []
        grounding_chunks: list[dict[str, Any]] = []
        tool_events: list[dict[str, Any]] = []
        stream_error: str | None = None
        saw_partial = False

        for attempt in range(2):
            answer_parts.clear()
            adk_partial_parts.clear()
            adk_final_parts.clear()
            sources.clear()
            grounding_chunks.clear()
            tool_events.clear()
            stream_error = None
            saw_partial = False

            try:
                headers = {"Content-Type": "application/json"}
                headers.update(
                    await _build_auth_headers_async(auth_cfg, explicit_token=explicit_token)
                )
                if isinstance(extra_headers, dict):
                    headers.update({str(k): str(v) for k, v in extra_headers.items()})

                async with http_client.stream(
                    "POST", endpoint_url, headers=headers, json=request_body
                ) as response:
                    if (
                        response.status_code == 401
                        and auth_mode in ("gcloud-id-token", "gcloud-access-token")
                        and not explicit_token
                        and attempt == 0
                    ):
                        await _build_auth_headers_async(
                            auth_cfg, explicit_token=None, force_refresh=True
                        )
                        continue

                    if response.status_code != 200:
                        err_body = (await response.aread()).decode("utf-8", errors="replace")
                        stream_error = f"HTTP {response.status_code}: {err_body.strip()}"
                        break

                    async for raw_line in response.aiter_lines():
                        line = raw_line.strip()
                        if not line or line.startswith(":"):
                            continue
                        if line.startswith("data:"):
                            line = line[len("data:") :].strip()
                            if not line or line == "[DONE]":
                                continue

                        prev_ans_len = len(answer_parts)
                        prev_partial_len = len(adk_partial_parts)
                        prev_final_len = len(adk_final_parts)
                        prev_src_len = len(sources)
                        prev_tool_len = len(tool_events)

                        try:
                            payload = json.loads(line)
                            if resp_mode == "adk-stream":
                                err = _parse_adk_event(
                                    payload,
                                    adk_partial_parts,
                                    adk_final_parts,
                                    sources,
                                    grounding_chunks,
                                    tool_events=tool_events,
                                )
                            else:
                                err = _parse_json_payload(
                                    payload,
                                    resp_cfg,
                                    answer_parts,
                                    sources,
                                    tool_events=tool_events,
                                )
                            if err:
                                stream_error = err
                        except json.JSONDecodeError:
                            if resp_mode == "adk-stream":
                                adk_final_parts.append(line)
                            else:
                                answer_parts.append(line)

                        if len(tool_events) > prev_tool_len:
                            for tev in tool_events[prev_tool_len:]:
                                yield {"type": "tool_event", "event": tev}
                        if len(sources) > prev_src_len:
                            yield {"type": "sources", "sources": list(sources)}

                        if resp_mode == "adk-stream":
                            if len(adk_partial_parts) > prev_partial_len:
                                saw_partial = True
                                delta = "".join(adk_partial_parts[prev_partial_len:])
                                if delta:
                                    yield {"type": "delta", "text": delta}
                            elif len(adk_final_parts) > prev_final_len and not saw_partial:
                                chunk = "\n\n".join(
                                    p.strip() for p in adk_final_parts[prev_final_len:] if p.strip()
                                )
                                if chunk:
                                    prefix = "\n\n" if prev_final_len > 0 else ""
                                    yield {"type": "delta", "text": prefix + chunk}
                        elif len(answer_parts) > prev_ans_len:
                            delta = "".join(answer_parts[prev_ans_len:])
                            if delta:
                                yield {"type": "delta", "text": delta}
                    break
            except Exception as exc:
                stream_error = str(exc) or exc.__class__.__name__
                break

        if resp_mode == "adk-stream":
            if adk_final_parts:
                final_text = "\n\n".join(p.strip() for p in adk_final_parts if p.strip()).strip()
            else:
                final_text = "".join(adk_partial_parts).strip()
        else:
            final_text = "".join(answer_parts).strip()

        raw_response: dict[str, Any] = {
            "text": final_text,
            "sources": sources,
        }
        if tool_events:
            raw_response["tool_events"] = tool_events
        if grounding_chunks:
            raw_response["grounding_metadata"] = {"grounding_chunks": grounding_chunks}
        if stream_error:
            raw_response["error"] = stream_error

        yield {
            "type": "done",
            "session_id": active_session_id,
            "user_id": eff_user_id,
            "raw_response": raw_response,
            "error": stream_error,
        }


async def close_playground_session(
    *,
    config: dict[str, Any],
    session_id: str,
    user_id: str | None = None,
    explicit_token: str | None = None,
) -> None:
    """Best-effort cleanup of an interactive ADK session created by Playground."""
    clean_sid = (session_id or "").strip()
    if not clean_sid:
        return
    resolved_cfg = await _resolve_config_async(config, explicit_token=explicit_token)
    req_cfg = resolved_cfg.get("request") or {}
    if str(req_cfg.get("format") or "").lower() != "adk-reasoning-engine":
        return
    eff_user_id = str(user_id or req_cfg.get("user_id") or "ask-eval-user")
    async with httpx.AsyncClient(timeout=httpx.Timeout(15.0)) as http_client:
        await _delete_adk_session(
            http_client,
            endpoint_url=str(resolved_cfg["endpoint"]),
            auth_cfg=resolved_cfg.get("auth") or {},
            user_id=eff_user_id,
            session_id=clean_sid,
            explicit_token=explicit_token,
            extra_headers=req_cfg.get("extra_headers"),
        )


async def judge_conversation_turns(
    *,
    turns: list[dict[str, Any]],
    agent_name: str,
    judge_cfg: dict[str, Any],
    domain_rubric: str = "",
    case_id: str = "PLAYGROUND",
    fixtures_dir: Path | None = None,
) -> dict[str, Any]:
    """Run LLM-as-a-Judge across pre-captured turns without re-calling the target agent."""
    if not turns:
        raise ValueError("At least one conversation turn is required for evaluation.")

    normalized_records: list[dict[str, Any]] = []
    has_any_expected = any(
        isinstance(t, dict) and bool(merge_expected_fields(t)) for t in turns
    )
    for idx, t in enumerate(turns, 1):
        if not isinstance(t, dict):
            raise ValueError(f"Turn {idx} must be an object.")
        question = str(t.get("question") or "").strip()
        if not question:
            raise ValueError(f"Turn {idx} is missing a question.")
        expected = merge_expected_fields(t)
        raw_resp = t.get("raw_response")
        if not isinstance(raw_resp, dict):
            raise ValueError(f"Turn {idx} does not have an assistant response to judge yet.")
        rec: dict[str, Any] = {
            "turn": int(t.get("turn") or idx),
            "question": question,
            "expected": expected,
            "expected_answer": str(t.get("expected_answer") or ""),
            "expected_behavior": str(t.get("expected_behavior") or ""),
            "raw_response": raw_resp,
        }
        persisted_atts, runtime_atts = await asyncio.to_thread(
            _resolve_turn_attachments,
            t.get("attachments"),
            fixtures_dir,
        )
        if persisted_atts:
            rec["attachments"] = persisted_atts
        if runtime_atts:
            rec["_runtime_attachments"] = runtime_atts
        normalized_records.append(rec)

    await _get_judge_client_async(judge_cfg)
    judge_rps = float(judge_cfg.get("rps") or 0.0)
    judge_conc = int(judge_cfg.get("concurrency") or 0)
    judge_limiter = _RateLimiter(judge_rps)
    judge_semaphore = asyncio.Semaphore(max(1, judge_conc)) if judge_conc > 0 else None

    async def _eval_one(idx: int, rec: dict[str, Any]) -> dict[str, Any]:
        out = {k: v for k, v in rec.items() if k != "_runtime_attachments"}
        if has_any_expected and not str(rec.get("expected") or "").strip():
            out["eval_review"] = None
            return out
        eval_input = dict(rec)
        eval_input["id"] = f"{case_id} (Turn {rec['turn']})"
        review = await evaluate_turn_result(
            record=eval_input,
            history=normalized_records[:idx],
            agent_name=agent_name,
            judge_cfg=judge_cfg,
            domain_rubric=domain_rubric,
            judge_semaphore=judge_semaphore,
            judge_rate_limiter=judge_limiter,
        )
        out["eval_review"] = review
        return out

    judged_turns = await asyncio.gather(
        *(_eval_one(i, rec) for i, rec in enumerate(normalized_records))
    )
    conv_review = _aggregate_conversation_review(list(judged_turns), evaluate=True)
    synth_notes = await synthesize_conversation_review_notes(
        case_id=case_id,
        turn_records=list(judged_turns),
        conv_review=conv_review,
        agent_name=agent_name,
        judge_cfg=judge_cfg,
        domain_rubric=domain_rubric,
        judge_semaphore=judge_semaphore,
        judge_rate_limiter=judge_limiter,
    )
    if synth_notes:
        conv_review["notes"] = synth_notes
    return {
        "eval_review": conv_review,
        "turns": list(judged_turns),
    }


async def run_eval_batch(
    *,
    input_path: Path | None = None,
    output_path: Path | None = None,
    config: dict[str, Any],
    explicit_token: str | None = None,
    filter_id: str | Sequence[str] | None = None,
    limit: int | None = None,
    evaluate: bool = True,
    domain_rubric: str = "",
    target_turn: int | None = None,
    from_results: Path | None = None,
    source_job_id: str | None = None,
    adapter: Any = None,
    runs: int = 1,
    db: AskWorkbenchDB | None = None,
    db_path: Path | None = None,
    suite_id: str | None = None,
    env: EnvName | str | None = None,
    job_id: str | None = None,
    fixtures_dir: Path | None = None,
    artifacts_dir: Path | None = None,
    log_callback: Callable[[str], None] | None = None,
    on_case_complete: Callable[[int, dict[str, Any]], Awaitable[None] | None] | None = None,
    on_progress: Callable[[dict[str, Any]], Awaitable[None] | None] | None = None,
    on_turn_event: Callable[[dict[str, Any]], Awaitable[None] | None] | None = None,
) -> list[dict[str, Any]]:
    """Run all filtered eval conversations across arbitrary N runs concurrently and persist results."""

    def _emit(msg: str) -> None:
        if log_callback is not None:
            log_callback(msg)
        else:
            print(msg)

    default_settings = get_settings()
    eff_fixtures_dir = Path(fixtures_dir) if fixtures_dir is not None else default_settings.eval_fixtures_dir
    eff_artifacts_dir = Path(artifacts_dir) if artifacts_dir is not None else default_settings.eval_artifacts_dir
    max_att_bytes = int(getattr(default_settings, "max_attachment_bytes", 20 * 1024 * 1024))

    total_runs = max(1, int(runs))
    resolved_db = db or (AskWorkbenchDB(db_path) if (db_path and suite_id) else None)
    resolved_env: str | None = str(env).strip().lower() if env and str(env).strip() else None

    auto_created_run = False
    if resolved_db and suite_id:
        def _resolve_suite_env() -> str:
            if resolved_env:
                return resolved_env
            if job_id:
                try:
                    return str(resolved_db.get_run(job_id)["env"]).lower()
                except KeyError:
                    pass
            return str(resolved_db.get_suite(suite_id)["env"]).lower()

        resolved_env = await asyncio.to_thread(_resolve_suite_env)
        _, _, _, questions_data, db_cached = await asyncio.to_thread(
            resolved_db.load_runner_inputs,
            suite_id,
            env=resolved_env,
            source_job_id=source_job_id,
        )
        # Only snapshot pre-run turns for explicit --turn N replay
        cached_turns_by_id = db_cached if (target_turn is not None and target_turn > 1) else {}
        if job_id:
            known_ids = [str(q.get("id")) for q in questions_data if q.get("id")]
            resolved_for_run = resolve_case_ids_filter(filter_id, known_case_ids=known_ids)
            canonical_filter = serialize_case_ids_filter(resolved_for_run)

            def _ensure_run_row() -> bool:
                try:
                    resolved_db.get_run(job_id)
                    return False
                except KeyError:
                    s = resolved_db.get_suite(suite_id)
                    resolved_db.create_run(
                        job_id=job_id,
                        project_id=s["project_id"],
                        env=resolved_env or s["env"],
                        suite_id=suite_id,
                        endpoint=str(config.get("endpoint") or ""),
                        runs_requested=total_runs,
                        case_ids_filter=canonical_filter,
                    )
                    return True

            auto_created_run = await asyncio.to_thread(_ensure_run_row)
    else:
        if not input_path or not input_path.is_file():
            raise FileNotFoundError(f"Input file not found: {input_path}")
        questions_data = json.loads(input_path.read_text(encoding="utf-8"))
        if not isinstance(questions_data, list):
            raise ValueError("Input JSON must be a list of question objects.")
        cached_turns_by_id = _load_cached_turns(target_turn, from_results, output_path)

    has_raw_filter = (
        any(str(x or "").strip() for x in filter_id)
        if isinstance(filter_id, Sequence) and not isinstance(filter_id, str)
        else bool(str(filter_id or "").strip())
    )
    if has_raw_filter:
        known_ids = [str(q.get("id")) for q in questions_data if q.get("id")]
        allowed_ids = set(resolve_case_ids_filter(filter_id, known_case_ids=known_ids))
        questions_data = [q for q in questions_data if str(q.get("id")) in allowed_ids]

    if limit is not None and limit > 0:
        questions_data = questions_data[:limit]

    # Resolve auto-detected or Gemini Enterprise targets before launching concurrent workers
    config = await _resolve_config_async(
        config, explicit_token=explicit_token, log_callback=_emit
    )

    # Validate auth and judge client upfront before launching concurrent workers
    await _build_auth_headers_async(config.get("auth") or {}, explicit_token=explicit_token)
    judge_cfg = config.get("judge") or {}
    if evaluate:
        await _get_judge_client_async(judge_cfg)

    agent_name = str(config.get("agent_name") or "AI Agent")
    endpoint_url = str(config["endpoint"])
    req_cfg = config.get("request") or {}
    req_format = str(req_cfg.get("format") or "gemini-contents").lower()
    use_adk_session = req_format == "adk-reasoning-engine" and bool(req_cfg.get("create_session", True))
    should_download_artifacts = True
    concurrency = max(1, int(config.get("concurrency") or DEFAULT_CONCURRENCY))
    timeout_s = float(config.get("timeout_seconds") or DEFAULT_TIMEOUT_SECONDS)
    judge_model = str(judge_cfg.get("model") or DEFAULT_JUDGE_MODEL)

    agent_rps = float(config.get("agent_rps") or 0.0)
    judge_rps = float(judge_cfg.get("rps") or config.get("judge_rps") or 0.0)
    judge_conc = int(judge_cfg.get("concurrency") or 0)

    agent_limiter = _RateLimiter(agent_rps)
    judge_limiter = _RateLimiter(judge_rps)
    eff_judge_conc = judge_conc if judge_conc > 0 else concurrency
    judge_semaphore = asyncio.Semaphore(max(1, eff_judge_conc))

    total_cases = len(questions_data)
    total_iterations = total_cases * total_runs

    _emit("=" * 80)
    _emit(f"{agent_name} - Concurrent Eval Batch Runner")
    _emit(f"Endpoint URL: {endpoint_url}")
    if req_format == "adk-reasoning-engine":
        _emit("Protocol    : Vertex AI ADK Reasoning Engine (session-per-conversation)")
    if resolved_db and suite_id:
        _emit(f"SQLite Suite: {suite_id} ({total_cases} cases x {total_runs} run(s) = {total_iterations} iterations)")
    else:
        _emit(f"Input File  : {input_path} ({total_cases} cases x {total_runs} run(s))")
        _emit(f"Output File : {output_path}")
    _emit(f"Concurrency : {concurrency} parallel worker(s)")
    _emit(
        f"LLM Eval    : {f'ENABLED (judge={judge_model})' if evaluate else 'DISABLED (--no-eval)'}"
    )
    if domain_rubric.strip():
        _emit("Domain Rules: LOADED")
    if target_turn is not None:
        _emit(f"Target Turn : Turn {target_turn} (replaying earlier turns from pre-run snapshot)")
    _emit("=" * 80)

    semaphore = asyncio.Semaphore(concurrency)
    write_lock = asyncio.Lock()
    results_by_key: dict[tuple[int, int], dict[str, Any]] = {}

    timeout_cfg = httpx.Timeout(connect=30.0, read=timeout_s, write=30.0, pool=30.0)
    limits_cfg = httpx.Limits(
        max_connections=max(120, concurrency + 20),
        max_keepalive_connections=max(40, min(concurrency, 120)),
    )

    batch_t0 = time.perf_counter()
    async with httpx.AsyncClient(timeout=timeout_cfg, limits=limits_cfg) as http_client:

        async def _process_item(run_idx: int, case_idx: int, item: dict[str, Any]) -> None:
            q_id = str(item.get("id") or f"Q-{case_idx:03d}")
            turns = _normalize_item_turns(item)
            prefix = (
                f"[R{run_idx}/{total_runs} {case_idx}/{total_cases}]"
                if total_runs > 1
                else f"[{case_idx}/{total_cases}]"
            )
            if not turns:
                _emit(f"{prefix} Skipping {q_id}: no valid turns found.")
                return

            async with semaphore:
                _emit(f"{prefix} Starting {q_id} ({len(turns)} turn(s))")
                t0 = time.perf_counter()
                planned_turns = (
                    min(len(turns), target_turn)
                    if target_turn is not None
                    else len(turns)
                )

                async def _emit_progress(
                    stage: str,
                    current_turn: int,
                    *,
                    started_at: float | None = None,
                ) -> None:
                    if on_progress is None:
                        return
                    ev: dict[str, Any] = {
                        "case_id": q_id,
                        "run_index": run_idx,
                        "total_runs": total_runs,
                        "case_index": case_idx,
                        "total_cases": total_cases,
                        "stage": stage,
                        "current_turn": current_turn,
                        "total_turns": planned_turns,
                    }
                    if started_at is not None:
                        ev["started_at"] = started_at
                    await _invoke_hook(on_progress, ev)

                await _emit_progress("started", 0, started_at=time.time())

                history_turns: list[dict[str, str]] = []
                turn_records: list[dict[str, Any]] = []
                runtime_atts_by_turn: list[list[dict[str, Any]]] = []
                replayed_turn_indices: set[int] = set()
                cached_map = cached_turns_by_id.get(q_id, {})

                has_any_expected = any(
                    bool(
                        merge_expected_fields(
                            cached_map[t_i]
                            if (target_turn is not None and t_i < target_turn and t_i in cached_map)
                            else t_item
                        )
                    )
                    for t_i, t_item in enumerate(turns[:planned_turns], 1)
                )

                default_adk_user = (
                    f"ask-eval-{job_id}-{q_id}-r{run_idx}"
                    if job_id
                    else f"ask-eval-{q_id}-r{run_idx}"
                )
                adk_user_id = str(req_cfg.get("user_id") or default_adk_user)
                adk_session_id: str | None = None
                session_error: str | None = None
                sess_summary: dict[str, Any] = {}
                downloaded_urls_in_conv: set[str] = set()
                saw_tools_or_deltas = False
                saw_artifact_urls = False

                if use_adk_session:
                    await _emit_progress("creating_session", 0)
                    try:
                        adk_session_id = await _create_adk_session(
                            http_client,
                            endpoint_url=endpoint_url,
                            auth_cfg=config.get("auth") or {},
                            user_id=adk_user_id,
                            explicit_token=explicit_token,
                            extra_headers=req_cfg.get("extra_headers"),
                            rate_limiter=agent_limiter,
                        )
                    except Exception as exc:
                        session_error = f"ADK create_session failed: {exc}"

                eff_suite_id = suite_id or "adhoc"
                run_tag = f"{job_id or 'batch'}_r{run_idx}_{_safe_path_segment(q_id)}"
                gcloud_acct = (config.get("auth") or {}).get("gcloud_account")

                judge_tasks: dict[int, asyncio.Task[dict[str, Any] | None]] = {}

                async def _judge_single_turn(
                    idx_tr: int,
                    tr_ref: dict[str, Any],
                    history_snapshot: list[dict[str, Any]],
                    runtime_atts_snap: list[dict[str, Any]],
                    *,
                    emit_start: bool,
                ) -> dict[str, Any] | None:
                    t_num = int(tr_ref["turn"])
                    if emit_start and on_turn_event is not None:
                        await _invoke_hook(
                            on_turn_event,
                            {
                                "type": "turn_review_started",
                                "case_id": q_id,
                                "run_index": run_idx,
                                "turn": t_num,
                                "total_turns": planned_turns,
                            },
                        )
                    eval_input = dict(tr_ref)
                    eval_input["id"] = f"{q_id} (Turn {t_num})"
                    if runtime_atts_snap:
                        eval_input["_runtime_attachments"] = runtime_atts_snap
                    review = await evaluate_turn_result(
                        record=eval_input,
                        history=history_snapshot,
                        agent_name=agent_name,
                        judge_cfg=judge_cfg,
                        domain_rubric=domain_rubric,
                        judge_semaphore=judge_semaphore,
                        judge_rate_limiter=judge_limiter,
                    )
                    tr_ref["eval_review"] = review
                    if on_turn_event is not None:
                        await _invoke_hook(
                            on_turn_event,
                            {
                                "type": "turn_reviewed",
                                "case_id": q_id,
                                "run_index": run_idx,
                                "turn": t_num,
                                "total_turns": planned_turns,
                                "eval_review": review,
                            },
                        )
                    return review

                judge_finished = False
                try:
                    try:
                        for t_idx, turn in enumerate(turns, 1):
                            if target_turn is not None and t_idx > target_turn:
                                break

                            question = turn["question"]
                            if target_turn is not None and t_idx < target_turn and t_idx in cached_map:
                                cached_tr = cached_map[t_idx]
                                cached_text = (cached_tr.get("raw_response") or {}).get("text", "")
                                history_turns.append({"question": question, "answer": cached_text})
                                turn_records.append(cached_tr)
                                runtime_atts_by_turn.append([])
                                replayed_turn_indices.add(len(turn_records) - 1)
                                if on_turn_event is not None:
                                    await _invoke_hook(
                                        on_turn_event,
                                        {
                                            "type": "turn_completed",
                                            "case_id": q_id,
                                            "run_index": run_idx,
                                            "turn": t_idx,
                                            "total_turns": planned_turns,
                                            "turn_record": cached_tr,
                                            "reviewing": False,
                                        },
                                    )
                                continue

                            persisted_atts, runtime_atts = await asyncio.to_thread(
                                _resolve_turn_attachments,
                                turn.get("attachments"),
                                eff_fixtures_dir,
                                max_bytes=max_att_bytes,
                            )

                            await _emit_progress("running_turn", t_idx)
                            if on_turn_event is not None:
                                await _invoke_hook(
                                    on_turn_event,
                                    {
                                        "type": "turn_started",
                                        "case_id": q_id,
                                        "run_index": run_idx,
                                        "turn": t_idx,
                                        "total_turns": planned_turns,
                                        "question": question,
                                        "expected": turn["expected"],
                                        "expected_answer": turn["expected_answer"],
                                        "expected_behavior": turn["expected_behavior"],
                                        "attachments": persisted_atts,
                                    },
                                )

                            if session_error:
                                raw_response: dict[str, Any] = {
                                    "text": "",
                                    "sources": [],
                                    "error": session_error,
                                }
                            else:
                                async def _handle_stream_event(ev: dict[str, Any]) -> None:
                                    if on_turn_event is None:
                                        return
                                    ev_type = str(ev.get("type") or "")
                                    mapped_type = {
                                        "delta": "turn_delta",
                                        "tool_event": "turn_tool_event",
                                        "sources": "turn_sources",
                                        "reset": "turn_reset",
                                    }.get(ev_type)
                                    if not mapped_type:
                                        return
                                    payload_ev = {
                                        **ev,
                                        "type": mapped_type,
                                        "case_id": q_id,
                                        "run_index": run_idx,
                                        "turn": t_idx,
                                        "total_turns": planned_turns,
                                    }
                                    await _invoke_hook(on_turn_event, payload_ev)

                                exec_data = await execute_turn(
                                    history_turns=list(history_turns),
                                    question=question,
                                    client=http_client,
                                    config=config,
                                    explicit_token=explicit_token,
                                    adapter=adapter,
                                    rate_limiter=agent_limiter,
                                    session_id=adk_session_id,
                                    user_id=adk_user_id if req_format == "adk-reasoning-engine" else None,
                                    attachments=runtime_atts or None,
                                    on_stream_event=_handle_stream_event if on_turn_event is not None else None,
                                )
                                raw_response = exec_data["raw_response"]

                            if (
                                raw_response.get("tool_calls")
                                or raw_response.get("state_deltas")
                                or raw_response.get("artifact_deltas")
                            ):
                                saw_tools_or_deltas = True

                            turn_candidates = _extract_artifact_candidates(
                                {
                                    "text": raw_response.get("text", ""),
                                    "tool_calls": raw_response.get("tool_calls") or [],
                                    "state_deltas": raw_response.get("state_deltas") or [],
                                }
                            )
                            new_candidates = [
                                c
                                for c in turn_candidates
                                if _canonical_artifact_key(c["url"]) not in downloaded_urls_in_conv
                            ]
                            if new_candidates:
                                saw_artifact_urls = True
                                if should_download_artifacts:
                                    downloaded = await _download_and_inspect_artifacts(
                                        http_client,
                                        new_candidates,
                                        artifacts_dir=eff_artifacts_dir,
                                        suite_id=eff_suite_id,
                                        run_tag=run_tag,
                                        turn_num=t_idx,
                                        explicit_token=explicit_token,
                                        gcloud_account=gcloud_acct,
                                    )
                                    for c in new_candidates:
                                        downloaded_urls_in_conv.add(_canonical_artifact_key(c["url"]))
                                    if downloaded:
                                        raw_response["artifacts"] = downloaded

                            history_turns.append(
                                {"question": question, "answer": raw_response.get("text", "")}
                            )

                            default_rev = {
                                "status": "PENDING_REVIEW",
                                "score": 0.0,
                                "notes": "",
                            }
                            turn_record: dict[str, Any] = {
                                "turn": t_idx,
                                "question": question,
                                "raw_response": raw_response,
                                "expected": turn["expected"],
                                "expected_answer": turn["expected_answer"],
                                "expected_behavior": turn["expected_behavior"],
                                "eval_review": dict(default_rev),
                            }
                            if persisted_atts:
                                turn_record["attachments"] = persisted_atts

                            turn_records.append(turn_record)
                            runtime_atts_by_turn.append(runtime_atts)
                            idx_tr = len(turn_records) - 1

                            should_skip_turn_eval = evaluate and (
                                has_any_expected and not merge_expected_fields(turn_record)
                            )
                            if should_skip_turn_eval:
                                turn_record["eval_review"] = None

                            needs_final_session_fetch = (
                                use_adk_session and bool(adk_session_id) and not session_error
                            )
                            can_review_immediately = (
                                evaluate
                                and not should_skip_turn_eval
                                and (t_idx < planned_turns or not needs_final_session_fetch)
                            )

                            if on_turn_event is not None:
                                await _invoke_hook(
                                    on_turn_event,
                                    {
                                        "type": "turn_completed",
                                        "case_id": q_id,
                                        "run_index": run_idx,
                                        "turn": t_idx,
                                        "total_turns": planned_turns,
                                        "turn_record": turn_record,
                                        "reviewing": can_review_immediately,
                                    },
                                )

                            if can_review_immediately:
                                judge_tasks[idx_tr] = asyncio.create_task(
                                    _judge_single_turn(
                                        idx_tr,
                                        turn_record,
                                        list(turn_records[:idx_tr]),
                                        runtime_atts,
                                        emit_start=False,
                                    )
                                )

                        should_fetch_session = (
                            use_adk_session
                            and bool(adk_session_id)
                            and not session_error
                            and bool(turn_records)
                        )
                        if should_fetch_session and adk_session_id:
                            await _emit_progress("inspecting_artifacts", len(turn_records))
                            sess_obj = await _get_adk_session(
                                http_client,
                                endpoint_url=endpoint_url,
                                auth_cfg=config.get("auth") or {},
                                user_id=adk_user_id,
                                session_id=adk_session_id,
                                explicit_token=explicit_token,
                                extra_headers=req_cfg.get("extra_headers"),
                                rate_limiter=agent_limiter,
                            )
                            sess_summary = _summarize_session_state(sess_obj)
                            if sess_summary:
                                last_raw = turn_records[-1]["raw_response"]
                                last_raw["session_state_summary"] = sess_summary

                                exp_pres = sess_summary.get("exported_presentations")
                                if isinstance(exp_pres, list):
                                    for ep in reversed(exp_pres):
                                        if isinstance(ep, dict) and isinstance(ep.get("verification_receipt"), dict):
                                            last_raw["verification_receipt"] = ep["verification_receipt"]
                                            break

                                if should_download_artifacts and isinstance(sess_obj, dict):
                                    sess_state = sess_obj.get("state") if isinstance(sess_obj.get("state"), dict) else sess_obj
                                    sess_cands = _extract_artifact_candidates(
                                        {
                                            k: sess_state.get(k)
                                            for k in (
                                                "latest_html_preview",
                                                "exported_presentations",
                                                "generated_images",
                                                "rendered_slides",
                                            )
                                            if k in sess_state
                                        }
                                    )
                                    extra_cands = [
                                        c
                                        for c in sess_cands
                                        if _canonical_artifact_key(c["url"]) not in downloaded_urls_in_conv
                                    ]
                                    if extra_cands:
                                        extra_arts = await _download_and_inspect_artifacts(
                                            http_client,
                                            extra_cands,
                                            artifacts_dir=eff_artifacts_dir,
                                            suite_id=eff_suite_id,
                                            run_tag=run_tag,
                                            turn_num=turn_records[-1]["turn"],
                                            explicit_token=explicit_token,
                                            gcloud_account=gcloud_acct,
                                        )
                                        for c in extra_cands:
                                            downloaded_urls_in_conv.add(_canonical_artifact_key(c["url"]))
                                        if extra_arts:
                                            last_raw.setdefault("artifacts", []).extend(extra_arts)
                    finally:
                        if use_adk_session and adk_session_id:
                            await _delete_adk_session(
                                http_client,
                                endpoint_url=endpoint_url,
                                auth_cfg=config.get("auth") or {},
                                user_id=adk_user_id,
                                session_id=adk_session_id,
                                explicit_token=explicit_token,
                                extra_headers=req_cfg.get("extra_headers"),
                            )

                    if evaluate:
                        pending_to_judge = [
                            (idx_tr, turn_record)
                            for idx_tr, turn_record in enumerate(turn_records)
                            if idx_tr not in replayed_turn_indices
                            and idx_tr not in judge_tasks
                            and not (has_any_expected and not merge_expected_fields(turn_record))
                        ]
                        for idx_tr, turn_record in enumerate(turn_records):
                            if (
                                idx_tr not in replayed_turn_indices
                                and idx_tr not in judge_tasks
                                and has_any_expected
                                and not merge_expected_fields(turn_record)
                            ):
                                turn_record["eval_review"] = None

                        if pending_to_judge or any(not jt.done() for jt in judge_tasks.values()):
                            await _emit_progress("judging", len(turn_records))

                        for idx_tr, turn_record in pending_to_judge:
                            atts = (
                                runtime_atts_by_turn[idx_tr]
                                if idx_tr < len(runtime_atts_by_turn)
                                else []
                            )
                            judge_tasks[idx_tr] = asyncio.create_task(
                                _judge_single_turn(
                                    idx_tr,
                                    turn_record,
                                    list(turn_records[:idx_tr]),
                                    atts,
                                    emit_start=True,
                                )
                            )

                        if judge_tasks:
                            await asyncio.gather(*judge_tasks.values())
                    judge_finished = True
                finally:
                    if not judge_finished:
                        for jt in judge_tasks.values():
                            if not jt.done():
                                jt.cancel()
                        if judge_tasks:
                            await asyncio.gather(*judge_tasks.values(), return_exceptions=True)

                elapsed = round(time.perf_counter() - t0, 2)
                conv_review = _aggregate_conversation_review(turn_records, evaluate=evaluate)
                if evaluate:
                    synth_notes = await synthesize_conversation_review_notes(
                        case_id=q_id,
                        turn_records=turn_records,
                        conv_review=conv_review,
                        agent_name=agent_name,
                        judge_cfg=judge_cfg,
                        domain_rubric=domain_rubric,
                        judge_semaphore=judge_semaphore,
                        judge_rate_limiter=judge_limiter,
                    )
                    if synth_notes:
                        conv_review["notes"] = synth_notes
                record: dict[str, Any] = {
                    "id": q_id,
                    "eval_review": conv_review,
                    "turns": turn_records,
                }
                if total_runs > 1:
                    record["run_index"] = run_idx

                async with write_lock:
                    results_by_key[(run_idx, case_idx)] = record
                    if resolved_db and suite_id:
                        await asyncio.to_thread(
                            resolved_db.record_case_result,
                            suite_id=suite_id,
                            case_id=q_id,
                            record=record,
                            env=resolved_env,
                            job_id=job_id,
                            run_index=run_idx,
                            preserve_evaluated_latest=not evaluate,
                        )
                    elif output_path:
                        run_ordered = [
                            results_by_key[(run_idx, k)]
                            for k in sorted(c for r, c in results_by_key if r == run_idx)
                        ]
                        target_out = (
                            output_path.with_name(f"{output_path.stem}_run{run_idx}{output_path.suffix}")
                            if total_runs > 1
                            else output_path
                        )
                        target_out.parent.mkdir(parents=True, exist_ok=True)
                        target_out.write_text(
                            json.dumps(run_ordered, ensure_ascii=False, indent=2),
                            encoding="utf-8",
                        )

                if on_case_complete is not None:
                    hook_res = on_case_complete(run_idx, record)
                    if asyncio.iscoroutine(hook_res):
                        await hook_res

                _emit(
                    f"{prefix} Finished {q_id} ({len(turn_records)} turn(s)) in {elapsed}s | "
                    f"Eval: {conv_review.get('status')} (score={conv_review.get('score')})"
                )
                for tr in turn_records:
                    t_num = tr["turn"]
                    t_rev = _get_turn_review(tr)
                    tr_raw = tr.get("raw_response") or {}
                    ans_preview = (tr_raw.get("text") or "").replace("\n", " ")[:90]
                    if tr_raw.get("error"):
                        _emit(f"  -> [{q_id} R{run_idx} T{t_num}] ERROR: {tr_raw['error']}")
                    else:
                        _emit(
                            f"  -> [{q_id} R{run_idx} T{t_num}] ({t_rev.get('status')}) "
                            f"Q: {tr['question'][:50]} | A: {ans_preview}..."
                        )
                        if evaluate and t_rev.get("notes"):
                            _emit(f"     Review: {t_rev.get('notes')}")

        tasks = [
            asyncio.create_task(_process_item(run_idx, case_idx, item))
            for run_idx in range(1, total_runs + 1)
            for case_idx, item in enumerate(questions_data, 1)
        ]
        if tasks:
            try:
                await asyncio.gather(*tasks)
            except asyncio.CancelledError:
                for t in tasks:
                    if not t.done():
                        t.cancel()
                await asyncio.gather(*tasks, return_exceptions=True)
                raise

    batch_elapsed = round(time.perf_counter() - batch_t0, 2)
    ordered_keys = sorted(results_by_key.keys())
    all_records = [results_by_key[k] for k in ordered_keys]

    if auto_created_run and resolved_db and suite_id and job_id:
        def _finish_auto_run() -> None:
            summary = resolved_db.compute_run_summary(job_id, suite_id=suite_id)
            resolved_db.finish_run(job_id, status="completed", exit_code=0, summary=summary)

        await asyncio.to_thread(_finish_auto_run)

    if output_path and not resolved_db and total_runs > 1:
        output_path.parent.mkdir(parents=True, exist_ok=True)
        output_path.write_text(
            json.dumps(all_records, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )

    dest_label = f"SQLite suite '{suite_id}'" if (resolved_db and suite_id) else str(output_path)
    _emit("\n" + "=" * 80)
    _emit(
        f"Completed {len(all_records)}/{total_iterations} iteration(s) "
        f"({total_cases} cases x {total_runs} runs) in {batch_elapsed}s "
        f"(concurrency={concurrency}). Saved to: {dest_label}"
    )
    if evaluate and all_records:
        if total_runs == 1:
            pass_cnt = sum(1 for r in all_records if _get_turn_review({"eval_review": r.get("eval_review")}).get("status") == "PASS")
            partial_cnt = sum(1 for r in all_records if (r.get("eval_review") or {}).get("status") == "PARTIAL")
            fail_cnt = sum(1 for r in all_records if (r.get("eval_review") or {}).get("status") == "FAIL")
            total_score = sum(float((r.get("eval_review") or {}).get("score", 0.0)) for r in all_records)
            pct = round((total_score / len(all_records)) * 100, 1)
            _emit(
                f"Evaluation Summary: PASS={pass_cnt}, PARTIAL={partial_cnt}, FAIL={fail_cnt} | "
                f"Total Score: {total_score}/{len(all_records)} ({pct}%)"
            )
        else:
            run_pcts: list[float] = []
            by_case: dict[str, list[dict[str, Any]]] = {}
            for r in all_records:
                by_case.setdefault(str(r["id"]), []).append(r)
            for run_idx in range(1, total_runs + 1):
                r_recs = [results_by_key[k] for k in ordered_keys if k[0] == run_idx]
                r_score = sum(float((r.get("eval_review") or {}).get("score", 0.0)) for r in r_recs)
                r_pct = round((r_score / len(r_recs)) * 100.0, 1) if r_recs else 0.0
                if r_recs:
                    run_pcts.append(r_pct)
                r_pass = sum(1 for r in r_recs if (r.get("eval_review") or {}).get("status") == "PASS")
                r_part = sum(1 for r in r_recs if (r.get("eval_review") or {}).get("status") == "PARTIAL")
                r_fail = sum(1 for r in r_recs if (r.get("eval_review") or {}).get("status") == "FAIL")
                _emit(
                    f"  Run {run_idx}/{total_runs}: {r_score}/{len(r_recs)} ({r_pct}%) "
                    f"[PASS={r_pass}, PARTIAL={r_part}, FAIL={r_fail}]"
                )
            pass_at_n = 0
            pass_all_n = 0
            flaky_ids: list[str] = []
            for cid, c_recs in by_case.items():
                eval_recs = [
                    r for r in c_recs
                    if str((r.get("eval_review") or {}).get("status", "")).upper() in _EVALUATED_STATUSES
                ]
                p_cnt = sum(1 for r in eval_recs if str((r.get("eval_review") or {}).get("status", "")).upper() == "PASS")
                if p_cnt >= 1:
                    pass_at_n += 1
                if eval_recs and p_cnt == len(eval_recs):
                    pass_all_n += 1
                if eval_recs and 0 < p_cnt < len(eval_recs):
                    flaky_ids.append(f"{cid} ({p_cnt}/{len(eval_recs)})")
            mean_pct = round(sum(run_pcts) / len(run_pcts), 1) if run_pcts else 0.0
            stddev_pct = round(statistics.pstdev(run_pcts), 2) if len(run_pcts) > 1 else 0.0
            case_den = max(1, len(by_case))
            _emit(
                f"Multi-Run Summary ({total_runs}x): Mean={mean_pct}% (±{stddev_pct}%) | "
                f"Pass@{total_runs}={pass_at_n}/{len(by_case)} ({round(pass_at_n / case_den * 100, 1)}%) | "
                f"Pass^{total_runs}={pass_all_n}/{len(by_case)} ({round(pass_all_n / case_den * 100, 1)}%)"
            )
            if flaky_ids:
                _emit(f"Flaky cases ({len(flaky_ids)}): {', '.join(flaky_ids)}")
    _emit("=" * 80)
    return all_records


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Generic multi-turn concurrent Eval batch runner with Gemini LLM-as-a-Judge."
    )
    parser.add_argument("--db", type=Path, default=None, help="Path to ask_workbench.db SQLite store")
    parser.add_argument("--suite-id", type=str, default=None, help="Eval suite ID inside --db")
    parser.add_argument(
        "--env",
        type=str,
        choices=["sbx", "dev", "uat", "prod"],
        default=None,
        help="Target project environment (sbx, dev, uat, prod)",
    )
    parser.add_argument("--job-id", type=str, default=None, help="Optional eval_runs job_id for run history")
    parser.add_argument("--config", type=Path, default=None, help="Path to eval config JSON")
    parser.add_argument("--input", "-i", type=Path, default=None, help="Input eval questions JSON")
    parser.add_argument("--output", "-o", type=Path, default=None, help="Output results JSON")
    parser.add_argument("--endpoint", "--url", dest="endpoint", type=str, default=None, help="Agent chat endpoint URL or resource ID")
    parser.add_argument("--agent-name", type=str, default=None, help="Display name of the agent under test")
    parser.add_argument(
        "--auth-mode",
        choices=["auto", "none", "gcloud-id-token", "gcloud-access-token", "bearer-env", "header-env"],
        default=None,
        help="Endpoint auth mode",
    )
    parser.add_argument("--gcloud-account", type=str, default=None, help="Optional gcloud account for identity/access token")
    parser.add_argument("--token", type=str, default=None, help="Explicit Bearer/API token override")
    parser.add_argument(
        "--request-format",
        choices=["auto", "gemini-contents", "openai-messages", "simple-chat", "adk-reasoning-engine"],
        default=None,
        help="Request payload preset",
    )
    parser.add_argument(
        "--response-mode",
        choices=["auto", "sse", "json", "adk-stream", "adk-json"],
        default=None,
        help="Response parsing mode",
    )
    parser.add_argument("--adapter", type=Path, default=None, help="Optional Python adapter with build_request()/parse_response()")
    parser.add_argument("--rubric", type=Path, default=None, help="Optional markdown file with domain-specific judge rules")
    parser.add_argument(
        "--id",
        action="append",
        default=None,
        help="Case ID to run (repeatable, or comma-separated e.g. Q1,E003)",
    )
    parser.add_argument("--turn", type=int, default=None, help="Run only up to turn N, replaying earlier turns from DB or --from-results")
    parser.add_argument("--from-results", type=Path, default=None, help="Prior results JSON for --turn replay")
    parser.add_argument("--source-job-id", type=str, default=None, help="Prior job_id in DB to replay earlier turns from")
    parser.add_argument("--limit", type=int, default=None, help="Run only the first N test cases")
    parser.add_argument("--concurrency", "-c", type=int, default=None, help=f"Parallel workers (default: {DEFAULT_CONCURRENCY})")
    parser.add_argument("--project-id", type=str, default=None, help="GCP Project ID for Vertex AI judge")
    parser.add_argument("--judge-location", type=str, default=None, help=f"Vertex AI location (default: {DEFAULT_JUDGE_LOCATION})")
    parser.add_argument("--judge-model", type=str, default=None, help=f"Judge model ID (default: {DEFAULT_JUDGE_MODEL})")
    parser.add_argument("--no-eval", action="store_true", help="Skip LLM-as-a-Judge evaluation")
    parser.add_argument("--runs", "-n", type=int, default=1, help="Number of batch iterations to run concurrently for variance testing")

    args = parser.parse_args()
    if not (args.db and args.suite_id) and not args.input:
        parser.error("Provide either (--db and --suite-id) or -i/--input JSON path.")
    if not args.db and not args.output:
        args.output = Path("eval_results.json")

    config, domain_rubric = load_suite_eval_config(
        db_path=args.db,
        suite_id=args.suite_id,
        env=args.env,
        config_path=args.config,
        rubric_path=args.rubric,
        overrides={
            "agent_name": args.agent_name,
            "endpoint": args.endpoint,
            "auth_mode": args.auth_mode,
            "gcloud_account": args.gcloud_account,
            "request_format": args.request_format,
            "response_mode": args.response_mode,
            "concurrency": args.concurrency,
            "project_id": args.project_id,
            "judge_location": args.judge_location,
            "judge_model": args.judge_model,
        },
    )
    adapter = _load_adapter(args.adapter)
    resolved_cli_id = args.id[0] if (args.id and len(args.id) == 1) else args.id

    asyncio.run(
        run_eval_batch(
            input_path=args.input,
            output_path=args.output,
            config=config,
            explicit_token=args.token,
            filter_id=resolved_cli_id,
            limit=args.limit,
            evaluate=not args.no_eval,
            domain_rubric=domain_rubric,
            target_turn=args.turn,
            from_results=args.from_results,
            source_job_id=args.source_job_id,
            adapter=adapter,
            runs=max(1, args.runs),
            db_path=args.db,
            suite_id=args.suite_id,
            env=args.env,
            job_id=args.job_id,
        )
    )


if __name__ == "__main__":
    main()
