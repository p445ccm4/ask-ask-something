from __future__ import annotations

import json
import re
import sqlite3
import statistics
import threading
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterable, Iterator, Literal, Mapping, Sequence

EnvName = Literal["sbx", "dev", "uat", "prod"]
VALID_ENVS: tuple[EnvName, ...] = ("sbx", "dev", "uat", "prod")

_SLUG_RE = re.compile(r"[^a-z0-9]+")
_EVALUATED_STATUSES = ("PASS", "PARTIAL", "FAIL")
SCORE_BY_STATUS: dict[str, float] = {
    "PASS": 1.0,
    "PARTIAL": 0.5,
    "FAIL": 0.0,
}

DEFAULT_EVAL_CONCURRENCY = 50
MIN_EVAL_CONCURRENCY = 1
MAX_EVAL_CONCURRENCY = 200
VALID_THEMES: tuple[str, ...] = ("light", "dark")
DEFAULT_THEME = "light"


def strip_suite_concurrency(config: dict[str, Any] | None) -> dict[str, Any]:
    """Return a shallow copy of suite config with any legacy per-suite concurrency removed."""
    if not isinstance(config, dict):
        return {}
    if "concurrency" not in config:
        return dict(config)
    return {k: v for k, v in config.items() if k != "concurrency"}


def score_from_status(status: str) -> float:
    """Deterministically map PASS/PARTIAL/FAIL status to numeric score."""
    return SCORE_BY_STATUS.get(str(status or "").strip().upper(), 0.0)


def status_from_score(score: float | int | None) -> str:
    """Deterministically infer PASS/PARTIAL/FAIL status from a numeric score."""
    if score is None:
        return "PENDING"
    val = float(score)
    if val >= 1.0:
        return "PASS"
    if val > 0.0:
        return "PARTIAL"
    return "FAIL"


def normalize_eval_review(
    raw_rev: Any,
    *,
    preserve_fractional_score: bool = False,
) -> dict[str, Any]:
    """Normalize an eval_review payload into canonical {status, score, notes}."""
    if not isinstance(raw_rev, dict):
        return {"status": "PENDING", "score": 0.0, "notes": ""}

    raw_status = str(raw_rev.get("status") or "").strip().upper()
    raw_score = raw_rev.get("score")
    if raw_status in _EVALUATED_STATUSES:
        status = raw_status
    elif raw_status in ("PENDING", "PENDING_REVIEW"):
        status = raw_status
    elif isinstance(raw_score, (int, float)) and not isinstance(raw_score, bool):
        status = status_from_score(float(raw_score))
    else:
        status = "PENDING"

    if status in _EVALUATED_STATUSES:
        if (
            preserve_fractional_score
            and isinstance(raw_score, (int, float))
            and not isinstance(raw_score, bool)
        ):
            score = round(float(raw_score), 4)
        else:
            score = score_from_status(status)
    else:
        score = 0.0

    raw_notes = raw_rev.get("notes")
    if raw_notes is None:
        raw_notes = raw_rev.get("comment")
    notes = str(raw_notes or "").strip()
    if not notes:
        parts = [
            str(raw_rev.get("behavior_check") or "").strip(),
            str(raw_rev.get("answer_check") or "").strip(),
        ]
        notes = " ".join(p for p in parts if p).strip()

    return {
        "status": status,
        "score": score,
        "notes": notes,
    }


def sanitize_result_record(record: dict[str, Any]) -> dict[str, Any]:
    """Strip deprecated assertion/check fields and normalize eval_review to {status, score, notes}."""
    cleaned: dict[str, Any] = {
        k: v for k, v in record.items() if k not in ("uat_review", "eval_review", "turns")
    }
    raw_top_rev = record.get("eval_review") or record.get("uat_review")
    cleaned["eval_review"] = normalize_eval_review(
        raw_top_rev, preserve_fractional_score=True
    )

    cleaned_turns: list[dict[str, Any]] = []
    for t in record.get("turns") or []:
        if not isinstance(t, dict):
            continue
        t_clean = {
            k: v
            for k, v in t.items()
            if k not in ("assertions", "uat_review", "eval_review")
        }
        raw_resp = t_clean.get("raw_response")
        if isinstance(raw_resp, dict) and "assertion_results" in raw_resp:
            t_clean["raw_response"] = {
                rk: rv for rk, rv in raw_resp.items() if rk != "assertion_results"
            }
        raw_turn_rev = t.get("eval_review") or t.get("uat_review")
        t_clean["eval_review"] = normalize_eval_review(
            raw_turn_rev, preserve_fractional_score=False
        )
        cleaned_turns.append(t_clean)
    cleaned["turns"] = cleaned_turns
    return cleaned


def _dedupe_case_ids(items: Iterable[Any]) -> list[str]:
    seen: set[str] = set()
    out: list[str] = []
    for item in items:
        cid = str(item or "").strip()
        if cid and cid not in seen:
            seen.add(cid)
            out.append(cid)
    return out


def parse_case_ids_list(raw: str | Sequence[str] | None) -> list[str]:
    if raw is None:
        return []
    if not isinstance(raw, str):
        return _dedupe_case_ids(raw)
    text = raw.strip()
    if not text:
        return []
    if text.startswith("["):
        try:
            parsed = json.loads(text)
            if isinstance(parsed, list):
                return _dedupe_case_ids(parsed)
        except Exception:
            pass
    return _dedupe_case_ids(text.split(","))


def parse_case_ids_filter(raw: str | Sequence[str] | None) -> set[str]:
    return set(parse_case_ids_list(raw))


def serialize_case_ids_filter(raw: str | Sequence[str] | None) -> str:
    items = parse_case_ids_list(raw)
    if not items:
        return ""
    if any("," in cid or cid.startswith("[") for cid in items):
        return json.dumps(items, ensure_ascii=False)
    return ",".join(items)


def resolve_case_ids_filter(
    raw: str | Sequence[str] | None,
    *,
    known_case_ids: Iterable[str] | None = None,
) -> list[str]:
    if raw is None:
        return []
    if not isinstance(raw, str):
        return _dedupe_case_ids(raw)
    text = raw.strip()
    if not text:
        return []
    if known_case_ids is not None:
        known_set = {str(cid).strip() for cid in known_case_ids if str(cid).strip()}
        if text in known_set:
            return [text]
    return parse_case_ids_list(text)


def slugify_id(text: str, fallback: str = "item") -> str:
    slug = _SLUG_RE.sub("-", (text or "").lower()).strip("-")
    return slug or fallback


def merge_expected_fields(
    item_or_expected: Any = None,
    expected_answer: Any = None,
    expected_behavior: Any = None,
) -> str:
    """Resolve unified `expected` string from a turn/case dict or explicit fields.

    If a dict is passed and contains an explicit `"expected"` key, that value
    is authoritative (allowing edits/clears without resurrecting legacy fields).
    Otherwise legacy `"expected_answer"` and `"expected_behavior"` are joined.
    """
    if isinstance(item_or_expected, dict):
        if "expected" in item_or_expected and item_or_expected["expected"] is not None:
            return str(item_or_expected["expected"]).strip()
        ans = str(item_or_expected.get("expected_answer") or "").strip()
        beh = str(item_or_expected.get("expected_behavior") or "").strip()
    else:
        if item_or_expected is not None:
            return str(item_or_expected).strip()
        ans = str(expected_answer or "").strip()
        beh = str(expected_behavior or "").strip()

    if ans and beh:
        return f"{ans}\n\n{beh}"
    return ans or beh


_MIME_BY_EXT: dict[str, str] = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".svg": "image/svg+xml",
    ".pdf": "application/pdf",
    ".txt": "text/plain",
    ".md": "text/markdown",
    ".csv": "text/csv",
    ".json": "application/json",
    ".html": "text/html",
    ".htm": "text/html",
    ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
}


def infer_mime_type(filename: str | None, fallback: str = "application/octet-stream") -> str:
    if filename:
        ext = Path(filename).suffix.lower()
        if ext in _MIME_BY_EXT:
            return _MIME_BY_EXT[ext]
    return fallback


def normalize_attachments(raw_atts: Any) -> list[dict[str, Any]]:
    """Normalize per-turn multimodal attachment descriptors into canonical dicts."""
    if not isinstance(raw_atts, list):
        return []
    out: list[dict[str, Any]] = []
    for item in raw_atts:
        if isinstance(item, str):
            val = item.strip()
            if not val:
                continue
            name = Path(val.split("?", 1)[0]).name or "attachment"
            att: dict[str, Any] = {
                "name": name,
                "mime_type": infer_mime_type(name),
            }
            if val.startswith("gs://") or val.startswith("http://") or val.startswith("https://"):
                att["gcs_uri"] = val
            else:
                att["fixture_id"] = val
            out.append(att)
            continue
        if not isinstance(item, dict):
            continue
        name = str(item.get("name") or item.get("display_name") or "").strip()
        gcs_uri = str(item.get("gcs_uri") or "").strip()
        fixture_id = str(item.get("fixture_id") or "").strip()
        path_val = str(item.get("path") or "").strip()
        relpath = str(item.get("relpath") or "").strip()
        data_b64 = str(item.get("data_b64") or "").strip()
        url = str(item.get("url") or "").strip()
        if not name:
            cand = gcs_uri or path_val or relpath or fixture_id or url
            name = Path(cand.split("?", 1)[0]).name if cand else "attachment"
        mime_type = str(item.get("mime_type") or "").strip() or infer_mime_type(name)
        entry: dict[str, Any] = {
            "name": name,
            "mime_type": mime_type,
        }
        if fixture_id:
            entry["fixture_id"] = fixture_id
            if not url:
                url = f"/api/eval/fixtures/{fixture_id}"
        if url:
            entry["url"] = url
        if gcs_uri:
            entry["gcs_uri"] = gcs_uri
        if path_val:
            entry["path"] = path_val
        if relpath:
            entry["relpath"] = relpath
        if data_b64:
            entry["data_b64"] = data_b64
        if isinstance(item.get("size_bytes"), int) and item["size_bytes"] >= 0:
            entry["size_bytes"] = int(item["size_bytes"])
        if any(k in entry for k in ("fixture_id", "gcs_uri", "path", "relpath", "data_b64", "url")):
            out.append(entry)
    return out


def normalize_turns(raw_item: dict[str, Any]) -> list[dict[str, Any]]:
    """Normalize single-turn or multi-turn question payload into canonical turns list."""
    raw_turns = raw_item.get("turns")
    out: list[dict[str, Any]] = []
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
            has_explicit_exp = "expected" in t and t["expected"] is not None
            turn_obj: dict[str, Any] = {
                "question": q,
                "expected": exp,
                "expected_answer": "" if has_explicit_exp else str(t.get("expected_answer") or ""),
                "expected_behavior": "" if has_explicit_exp else str(t.get("expected_behavior") or ""),
            }
            if atts:
                turn_obj["attachments"] = atts
            out.append(turn_obj)
        return out

    q = str(raw_item.get("question") or "").strip()
    atts = normalize_attachments(raw_item.get("attachments"))
    if q or atts:
        if not q and atts:
            q = f"[Attached {', '.join(a['name'] for a in atts)}]"
        exp = merge_expected_fields(raw_item)
        has_explicit_exp = "expected" in raw_item and raw_item["expected"] is not None
        turn_obj = {
            "question": q,
            "expected": exp,
            "expected_answer": "" if has_explicit_exp else str(raw_item.get("expected_answer") or ""),
            "expected_behavior": "" if has_explicit_exp else str(raw_item.get("expected_behavior") or ""),
        }
        if atts:
            turn_obj["attachments"] = atts
        out.append(turn_obj)
    return out


def validate_cases_expectations(cases: list[dict[str, Any]]) -> None:
    """Validate that every case has a case ID and at least one question turn (expectations are optional)."""
    for idx, item in enumerate(cases, 1):
        cid = str(item.get("id") or item.get("case_id") or "").strip()
        if not cid:
            raise ValueError(f"Case #{idx} is missing a case ID.")
        turns = normalize_turns(item)
        if not turns:
            raise ValueError(f"Case '{cid}' must contain at least one question turn.")


def aggregate_case_iterations(rows: Sequence[Mapping[str, Any] | sqlite3.Row]) -> dict[str, Any]:
    """Compute per-case N-run summary statistics from iteration rows ordered by run_index."""
    eval_rows = [
        r for r in rows if str(r["status"] or "").upper() in _EVALUATED_STATUSES
    ]
    runs_count = len(rows)
    evaluated_runs = len(eval_rows)
    pass_cnt = sum(1 for r in eval_rows if str(r["status"]).upper() == "PASS")
    partial_cnt = sum(1 for r in eval_rows if str(r["status"]).upper() == "PARTIAL")
    fail_cnt = sum(1 for r in eval_rows if str(r["status"]).upper() == "FAIL")

    if evaluated_runs > 0:
        scores = [float(r["score"] or 0.0) for r in eval_rows]
        mean_score = round(sum(scores) / len(scores), 4)
        stddev_score = round(statistics.pstdev(scores), 4) if len(scores) > 1 else 0.0
        if runs_count == 1:
            agg_status = str(eval_rows[0]["status"]).upper()
        elif pass_cnt == evaluated_runs:
            agg_status = "PASS"
        elif pass_cnt == 0 and partial_cnt == 0:
            agg_status = "FAIL"
        else:
            agg_status = "PARTIAL"
    else:
        mean_score = 0.0
        stddev_score = 0.0
        agg_status = "PENDING"

    is_flaky = evaluated_runs > 1 and 0 < pass_cnt < evaluated_runs
    latest_row = rows[-1] if rows else None
    if evaluated_runs > 1:
        notes = (
            f"{pass_cnt}/{evaluated_runs} runs passed "
            f"(mean {round(mean_score * 100.0, 1)}%)"
        )
    elif latest_row is not None:
        notes = str(latest_row["notes"] or "")
    else:
        notes = ""

    return {
        "status": agg_status,
        "score": round(mean_score, 2) if evaluated_runs > 0 else None,
        "mean_score": mean_score if evaluated_runs > 0 else None,
        "stddev_score": stddev_score if evaluated_runs > 0 else 0.0,
        "runs_count": runs_count,
        "evaluated_runs": evaluated_runs,
        "run_pass_count": pass_cnt,
        "run_partial_count": partial_cnt,
        "run_fail_count": fail_cnt,
        "is_flaky": is_flaky,
        "notes": notes,
        "updated_at": max((float(r["updated_at"]) for r in rows if r["updated_at"] is not None), default=None),
    }


def compute_run_summary_from_rows(
    job_id: str,
    rows: Sequence[Mapping[str, Any] | sqlite3.Row],
    *,
    case_order: Mapping[str, int] | None = None,
    runs_requested: int = 1,
    target_ids: set[str] | None = None,
) -> dict[str, Any]:
    """Compute job-scoped summary metrics from iteration rows (DB or in-memory)."""
    order_map = case_order or {}
    by_case: dict[str, list[Any]] = {}
    by_run: dict[int, list[Any]] = {}
    for row in rows:
        by_case.setdefault(str(row["case_id"]), []).append(row)
        by_run.setdefault(int(row["run_index"]), []).append(row)

    pass_cnt = 0
    partial_cnt = 0
    fail_cnt = 0
    flaky_cnt = 0
    pass_at_k_cnt = 0
    pass_all_k_cnt = 0
    failing_ids: list[str] = []
    case_score_sum = 0.0
    evaluated_cases = 0

    ordered_cids = sorted(
        by_case.keys(),
        key=lambda cid: (order_map.get(cid, 10**9), cid),
    )
    for cid in ordered_cids:
        agg = aggregate_case_iterations(by_case[cid])
        if agg["evaluated_runs"] <= 0:
            continue
        evaluated_cases += 1
        case_score_sum += float(agg["mean_score"] or 0.0)
        st = agg["status"]
        if st == "PASS":
            pass_cnt += 1
        elif st == "PARTIAL":
            partial_cnt += 1
            failing_ids.append(cid)
        elif st == "FAIL":
            fail_cnt += 1
            failing_ids.append(cid)
        if agg["is_flaky"]:
            flaky_cnt += 1
        if agg["run_pass_count"] >= 1:
            pass_at_k_cnt += 1
        if agg["run_pass_count"] == agg["evaluated_runs"]:
            pass_all_k_cnt += 1

    per_run: list[dict[str, Any]] = []
    run_pcts: list[float] = []
    all_eval_scores: list[float] = []
    for r_idx in sorted(by_run.keys()):
        r_rows = by_run[r_idx]
        eval_r = [
            r for r in r_rows if str(r["status"] or "").upper() in _EVALUATED_STATUSES
        ]
        r_eval_cnt = len(eval_r)
        r_pass = sum(1 for r in eval_r if str(r["status"]).upper() == "PASS")
        r_partial = sum(1 for r in eval_r if str(r["status"]).upper() == "PARTIAL")
        r_fail = sum(1 for r in eval_r if str(r["status"]).upper() == "FAIL")
        r_scores = [float(r["score"] or 0.0) for r in eval_r]
        all_eval_scores.extend(r_scores)
        r_score_sum = round(sum(r_scores), 2)
        r_pct = round((r_score_sum / r_eval_cnt) * 100.0, 1) if r_eval_cnt else 0.0
        if r_eval_cnt:
            run_pcts.append(r_pct)
        per_run.append(
            {
                "run_index": r_idx,
                "evaluated_cases": r_eval_cnt,
                "pass_count": r_pass,
                "partial_count": r_partial,
                "fail_count": r_fail,
                "total_score": r_score_sum,
                "score_pct": r_pct,
            }
        )

    mean_score_pct = (
        round((sum(all_eval_scores) / len(all_eval_scores)) * 100.0, 1)
        if all_eval_scores
        else 0.0
    )
    stddev_score_pct = (
        round(statistics.pstdev(run_pcts), 2) if len(run_pcts) > 1 else 0.0
    )
    pass_at_k_pct = (
        round((pass_at_k_cnt / evaluated_cases) * 100.0, 1) if evaluated_cases else 0.0
    )
    pass_all_k_pct = (
        round((pass_all_k_cnt / evaluated_cases) * 100.0, 1) if evaluated_cases else 0.0
    )

    if target_ids:
        matched_targets = {cid for cid in order_map if cid in target_ids} | set(by_case.keys())
        total_cases = len(matched_targets) or len(target_ids)
    else:
        total_cases = len(order_map) or len(by_case)

    return {
        "job_id": job_id,
        "total_cases": total_cases,
        "evaluated_cases": evaluated_cases,
        "pass_count": pass_cnt,
        "partial_count": partial_cnt,
        "fail_count": fail_cnt,
        "flaky_count": flaky_cnt,
        "total_score": round(case_score_sum, 2),
        "score_pct": mean_score_pct,
        "mean_score_pct": mean_score_pct,
        "stddev_score_pct": stddev_score_pct,
        "pass_at_k_count": pass_at_k_cnt,
        "pass_at_k_pct": pass_at_k_pct,
        "pass_all_k_count": pass_all_k_cnt,
        "pass_all_k_pct": pass_all_k_pct,
        "runs_requested": max(1, int(runs_requested)),
        "completed_runs": len(per_run),
        "completed_iterations": len(rows),
        "per_run": per_run,
        "failing_ids": failing_ids,
        "updated_at": max((float(r["updated_at"]) for r in rows if r["updated_at"] is not None), default=None),
    }


ENDPOINT_CONFIG_KEYS = ("endpoint", "source_target", "display_name", "auth", "request", "response")


def _has_endpoint(ep_cfg: Any) -> bool:
    """Return True when an endpoint config mapping specifies a non-empty endpoint target."""
    return isinstance(ep_cfg, dict) and bool(str(ep_cfg.get("endpoint") or "").strip())


def extract_endpoint_config(config: dict[str, Any] | None) -> dict[str, Any]:
    """Normalize and extract environment-level agent endpoint settings from a config dict."""
    if not isinstance(config, dict):
        return {}
    out: dict[str, Any] = {}
    if "endpoint" in config:
        out["endpoint"] = str(config.get("endpoint") or "").strip()
    for key in ("source_target", "display_name"):
        val = config.get(key)
        if isinstance(val, str) and val.strip():
            out[key] = val.strip()
    for key in ("auth", "request", "response"):
        val = config.get(key)
        if isinstance(val, dict):
            out[key] = dict(val)
    return out


def merge_env_endpoint_into_config(
    env_endpoint_cfg: dict[str, Any] | None,
    suite_cfg: dict[str, Any] | None,
) -> dict[str, Any]:
    """Overlay environment-level endpoint config onto suite config (authoritative when present)."""
    merged = dict(suite_cfg) if isinstance(suite_cfg, dict) else {}
    if not isinstance(env_endpoint_cfg, dict) or not env_endpoint_cfg:
        return merged
    if "endpoint" in env_endpoint_cfg:
        merged["endpoint"] = str(env_endpoint_cfg.get("endpoint") or "").strip()
        for opt_key in ("source_target", "display_name"):
            val = env_endpoint_cfg.get(opt_key)
            if isinstance(val, str) and val.strip():
                merged[opt_key] = val.strip()
            else:
                merged.pop(opt_key, None)
        for dict_key in ("auth", "request", "response"):
            val = env_endpoint_cfg.get(dict_key)
            if isinstance(val, dict):
                base_d = dict(merged.get(dict_key)) if isinstance(merged.get(dict_key), dict) else {}
                base_d.update(val)
                merged[dict_key] = base_d
    return merged


class AskWorkbenchDB:
    """Thread-safe SQLite WAL single-source-of-truth store for Projects and Eval Suites."""

    def __init__(self, db_path: Path) -> None:
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._conn: sqlite3.Connection | None = None
        self._tx_depth = 0
        self._init_schema()

    def _get_conn_locked(self) -> sqlite3.Connection:
        if self._conn is None:
            conn = sqlite3.connect(
                str(self.db_path),
                timeout=30.0,
                check_same_thread=False,
            )
            conn.row_factory = sqlite3.Row
            conn.execute("PRAGMA journal_mode=WAL;")
            conn.execute("PRAGMA synchronous=NORMAL;")
            conn.execute("PRAGMA foreign_keys=ON;")
            conn.execute("PRAGMA busy_timeout=5000;")
            self._conn = conn
        return self._conn

    def close(self) -> None:
        with self._lock:
            if self._conn is not None:
                try:
                    self._conn.close()
                except Exception:
                    pass
                self._conn = None

    @contextmanager
    def _connect(self) -> Iterator[sqlite3.Connection]:
        with self._lock:
            conn = self._get_conn_locked()
            is_outer = self._tx_depth == 0
            self._tx_depth += 1
            try:
                yield conn
                if is_outer and conn.in_transaction:
                    conn.commit()
            except Exception:
                if is_outer and conn.in_transaction:
                    conn.rollback()
                raise
            finally:
                self._tx_depth -= 1

    def _init_schema(self) -> None:
        with self._connect() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS projects (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    active_env TEXT NOT NULL DEFAULT 'dev' CHECK(active_env IN ('sbx','dev','uat','prod')),
                    created_at REAL NOT NULL,
                    updated_at REAL NOT NULL
                );

                CREATE TABLE IF NOT EXISTS project_environments (
                    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                    env TEXT NOT NULL CHECK(env IN ('sbx','dev','uat','prod')),
                    repo_path TEXT NOT NULL,
                    endpoint_config_json TEXT NOT NULL DEFAULT '{}',
                    PRIMARY KEY (project_id, env)
                );

                CREATE TABLE IF NOT EXISTS eval_suites (
                    id TEXT PRIMARY KEY,
                    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                    env TEXT NOT NULL CHECK(env IN ('sbx','dev','uat','prod')),
                    slug TEXT NOT NULL,
                    name TEXT NOT NULL,
                    description TEXT NOT NULL DEFAULT '',
                    config_json TEXT NOT NULL DEFAULT '{}',
                    rubric_md TEXT NOT NULL DEFAULT '',
                    excel_mapping_json TEXT NOT NULL DEFAULT '{}',
                    source_xlsx_name TEXT NOT NULL DEFAULT '',
                    is_default INTEGER NOT NULL DEFAULT 0,
                    next_run_number INTEGER NOT NULL DEFAULT 1,
                    created_at REAL NOT NULL,
                    updated_at REAL NOT NULL,
                    UNIQUE(project_id, slug)
                );

                CREATE TABLE IF NOT EXISTS eval_cases (
                    suite_id TEXT NOT NULL REFERENCES eval_suites(id) ON DELETE CASCADE,
                    case_id TEXT NOT NULL,
                    sort_order INTEGER NOT NULL DEFAULT 0,
                    first_question TEXT NOT NULL DEFAULT '',
                    turn_count INTEGER NOT NULL DEFAULT 1,
                    turns_json TEXT NOT NULL DEFAULT '[]',
                    tags_json TEXT NOT NULL DEFAULT '[]',
                    updated_at REAL NOT NULL,
                    archived_at REAL,
                    PRIMARY KEY (suite_id, case_id)
                );
                CREATE INDEX IF NOT EXISTS idx_eval_cases_order
                    ON eval_cases(suite_id, sort_order, case_id);

                CREATE TABLE IF NOT EXISTS eval_runs (
                    job_id TEXT PRIMARY KEY,
                    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                    env TEXT NOT NULL CHECK(env IN ('sbx','dev','uat','prod')),
                    suite_id TEXT NOT NULL REFERENCES eval_suites(id) ON DELETE CASCADE,
                    name TEXT NOT NULL DEFAULT '',
                    run_number INTEGER NOT NULL DEFAULT 0,
                    status TEXT NOT NULL DEFAULT 'running',
                    exit_code INTEGER,
                    endpoint TEXT NOT NULL DEFAULT '',
                    command_json TEXT NOT NULL DEFAULT '[]',
                    summary_json TEXT NOT NULL DEFAULT '{}',
                    runs_requested INTEGER NOT NULL DEFAULT 1,
                    case_ids_filter TEXT NOT NULL DEFAULT '',
                    pinned INTEGER NOT NULL DEFAULT 0,
                    git_sha TEXT NOT NULL DEFAULT '',
                    triggered_by TEXT NOT NULL DEFAULT '',
                    config_snapshot_json TEXT NOT NULL DEFAULT '{}',
                    rubric_snapshot_md TEXT NOT NULL DEFAULT '',
                    started_at REAL NOT NULL,
                    finished_at REAL
                );
                CREATE INDEX IF NOT EXISTS idx_eval_runs_suite
                    ON eval_runs(suite_id, started_at DESC);

                CREATE TABLE IF NOT EXISTS eval_run_results (
                    job_id TEXT NOT NULL REFERENCES eval_runs(job_id) ON DELETE CASCADE,
                    run_index INTEGER NOT NULL DEFAULT 1,
                    suite_id TEXT NOT NULL REFERENCES eval_suites(id) ON DELETE CASCADE,
                    case_id TEXT NOT NULL,
                    status TEXT NOT NULL DEFAULT 'PENDING_REVIEW',
                    score REAL NOT NULL DEFAULT 0.0,
                    notes TEXT NOT NULL DEFAULT '',
                    result_json TEXT NOT NULL DEFAULT '{}',
                    updated_at REAL NOT NULL,
                    PRIMARY KEY (job_id, run_index, case_id)
                );

                CREATE TABLE IF NOT EXISTS eval_latest_results (
                    suite_id TEXT NOT NULL REFERENCES eval_suites(id) ON DELETE CASCADE,
                    env TEXT NOT NULL DEFAULT 'dev' CHECK(env IN ('sbx','dev','uat','prod')),
                    case_id TEXT NOT NULL,
                    job_id TEXT,
                    status TEXT NOT NULL DEFAULT 'PENDING_REVIEW',
                    score REAL NOT NULL DEFAULT 0.0,
                    notes TEXT NOT NULL DEFAULT '',
                    result_json TEXT NOT NULL DEFAULT '{}',
                    updated_at REAL NOT NULL,
                    PRIMARY KEY (suite_id, env, case_id)
                );

                CREATE TABLE IF NOT EXISTS eval_run_logs (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    job_id TEXT NOT NULL REFERENCES eval_runs(job_id) ON DELETE CASCADE,
                    seq INTEGER NOT NULL,
                    line TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_eval_run_logs_job_seq
                    ON eval_run_logs(job_id, seq);

                CREATE TABLE IF NOT EXISTS app_settings (
                    key TEXT PRIMARY KEY,
                    value_json TEXT NOT NULL,
                    updated_at REAL NOT NULL
                );
                """
            )
            self._seed_default_app_settings_locked(conn)
            self._migrate_existing_tables_locked(conn)

    def _migrate_existing_tables_locked(self, conn: sqlite3.Connection) -> None:
        """Idempotently migrate existing SQLite schemas for multi-run history, archiving, run naming, per-env endpoints, shared suites, and simplified eval results."""
        proj_env_cols = {
            row["name"]
            for row in conn.execute("PRAGMA table_info(project_environments)").fetchall()
        }
        if "endpoint_config_json" not in proj_env_cols:
            conn.execute(
                "ALTER TABLE project_environments ADD COLUMN endpoint_config_json TEXT NOT NULL DEFAULT '{}'"
            )
            # Backfill per-environment endpoint config from existing eval_suites
            env_rows = conn.execute(
                "SELECT project_id, env FROM project_environments"
            ).fetchall()
            for er in env_rows:
                suite_rows = conn.execute(
                    """
                    SELECT config_json FROM eval_suites
                    WHERE project_id = ? AND env = ?
                    ORDER BY is_default DESC, updated_at DESC, created_at ASC
                    """,
                    (er["project_id"], er["env"]),
                ).fetchall()
                for sr in suite_rows:
                    cfg = self._safe_json_obj(sr["config_json"])
                    if str(cfg.get("endpoint") or "").strip():
                        ep_cfg = extract_endpoint_config(cfg)
                        if ep_cfg:
                            conn.execute(
                                "UPDATE project_environments SET endpoint_config_json = ? WHERE project_id = ? AND env = ?",
                                (
                                    json.dumps(ep_cfg, ensure_ascii=False),
                                    er["project_id"],
                                    er["env"],
                                ),
                            )
                            break

        case_cols = {
            row["name"]
            for row in conn.execute("PRAGMA table_info(eval_cases)").fetchall()
        }
        if "archived_at" not in case_cols:
            conn.execute("ALTER TABLE eval_cases ADD COLUMN archived_at REAL")
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_eval_cases_archived ON eval_cases(suite_id, archived_at, sort_order, case_id)"
        )
        suite_cols = {
            row["name"]
            for row in conn.execute("PRAGMA table_info(eval_suites)").fetchall()
        }
        if "next_run_number" not in suite_cols:
            conn.execute(
                "ALTER TABLE eval_suites ADD COLUMN next_run_number INTEGER NOT NULL DEFAULT 1"
            )

        run_cols = {
            row["name"]
            for row in conn.execute("PRAGMA table_info(eval_runs)").fetchall()
        }
        alter_runs = [
            ("name", "TEXT NOT NULL DEFAULT ''"),
            ("run_number", "INTEGER NOT NULL DEFAULT 0"),
            ("runs_requested", "INTEGER NOT NULL DEFAULT 1"),
            ("case_ids_filter", "TEXT NOT NULL DEFAULT ''"),
            ("pinned", "INTEGER NOT NULL DEFAULT 0"),
            ("git_sha", "TEXT NOT NULL DEFAULT ''"),
            ("triggered_by", "TEXT NOT NULL DEFAULT ''"),
            ("config_snapshot_json", "TEXT NOT NULL DEFAULT '{}'"),
            ("rubric_snapshot_md", "TEXT NOT NULL DEFAULT ''"),
        ]
        for col_name, col_def in alter_runs:
            if col_name not in run_cols:
                conn.execute(f"ALTER TABLE eval_runs ADD COLUMN {col_name} {col_def}")

        # Idempotently backfill run_number and name ("Run 1", "Run 2", ...) for any legacy rows
        suites_needing_backfill = [
            str(r["suite_id"])
            for r in conn.execute(
                """
                SELECT DISTINCT suite_id FROM eval_runs
                WHERE TRIM(COALESCE(name, '')) = '' OR COALESCE(run_number, 0) <= 0
                """
            ).fetchall()
        ]
        for sid in suites_needing_backfill:
            runs = conn.execute(
                """
                SELECT job_id, name, run_number
                FROM eval_runs
                WHERE suite_id = ?
                ORDER BY started_at ASC, rowid ASC
                """,
                (sid,),
            ).fetchall()
            cursor_num = max((int(r["run_number"] or 0) for r in runs), default=0)
            for r in runs:
                r_num = int(r["run_number"] or 0)
                r_name = str(r["name"] or "").strip()
                if r_num <= 0:
                    cursor_num += 1
                    r_num = cursor_num
                if not r_name:
                    r_name = f"Run {r_num}"
                conn.execute(
                    "UPDATE eval_runs SET name = ?, run_number = ? WHERE job_id = ?",
                    (r_name, r_num, r["job_id"]),
                )

        if suites_needing_backfill or "next_run_number" not in suite_cols:
            conn.execute(
                """
                UPDATE eval_suites
                SET next_run_number = MAX(
                    COALESCE(next_run_number, 1),
                    COALESCE(
                        (SELECT MAX(run_number) + 1 FROM eval_runs WHERE eval_runs.suite_id = eval_suites.id),
                        1
                    )
                )
                """
            )

        res_cols = {
            row["name"]
            for row in conn.execute("PRAGMA table_info(eval_run_results)").fetchall()
        }
        if "run_index" not in res_cols:
            legacy_notes_col = "comment" if "comment" in res_cols else "notes"

            def _rebuild_run_results_with_run_index(c: sqlite3.Connection) -> None:
                c.execute("ALTER TABLE eval_run_results RENAME TO eval_run_results_legacy")
                c.execute(
                    """
                    CREATE TABLE eval_run_results (
                        job_id TEXT NOT NULL REFERENCES eval_runs(job_id) ON DELETE CASCADE,
                        run_index INTEGER NOT NULL DEFAULT 1,
                        suite_id TEXT NOT NULL REFERENCES eval_suites(id) ON DELETE CASCADE,
                        case_id TEXT NOT NULL,
                        status TEXT NOT NULL DEFAULT 'PENDING_REVIEW',
                        score REAL NOT NULL DEFAULT 0.0,
                        notes TEXT NOT NULL DEFAULT '',
                        result_json TEXT NOT NULL DEFAULT '{}',
                        updated_at REAL NOT NULL,
                        PRIMARY KEY (job_id, run_index, case_id)
                    )
                    """
                )
                c.execute(
                    f"""
                    INSERT INTO eval_run_results(
                        job_id, run_index, suite_id, case_id, status, score, notes, result_json, updated_at
                    )
                    SELECT job_id, 1, suite_id, case_id, status, score, {legacy_notes_col}, result_json, updated_at
                    FROM eval_run_results_legacy
                    """
                )
                c.execute("DROP TABLE eval_run_results_legacy")

            self._run_legacy_alter_rebuild_locked(conn, _rebuild_run_results_with_run_index)
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_eval_run_results_job_case ON eval_run_results(job_id, case_id, run_index)"
        )

        renamed_legacy_col = False
        for tbl in ("eval_run_results", "eval_latest_results"):
            cols = {
                row["name"]
                for row in conn.execute(f"PRAGMA table_info({tbl})").fetchall()
            }
            if "comment" in cols and "notes" not in cols:
                conn.execute(f"ALTER TABLE {tbl} RENAME COLUMN comment TO notes")
                renamed_legacy_col = True

        user_ver_row = conn.execute("PRAGMA user_version").fetchone()
        user_version = int(user_ver_row[0]) if user_ver_row else 0
        if user_version < 2 or renamed_legacy_col:
            self._migrate_simplified_eval_data_locked(conn)
            conn.execute("PRAGMA user_version = 2")

        suite_table_sql_row = conn.execute(
            "SELECT sql FROM sqlite_master WHERE type='table' AND name='eval_suites'"
        ).fetchone()
        suite_table_sql = str(suite_table_sql_row["sql"] or "") if suite_table_sql_row else ""
        latest_cols = {
            row["name"]
            for row in conn.execute("PRAGMA table_info(eval_latest_results)").fetchall()
        }
        needs_suite_rebuild = bool(
            re.search(
                r"UNIQUE\s*\(\s*project_id\s*,\s*env\s*,\s*slug\s*\)",
                suite_table_sql,
                re.IGNORECASE,
            )
        )
        needs_latest_rebuild = "env" not in latest_cols
        if needs_suite_rebuild or needs_latest_rebuild or user_version < 3:
            def _rebuild_v3_tables(c: sqlite3.Connection) -> None:
                if needs_suite_rebuild:
                    all_suites = c.execute(
                        """
                        SELECT * FROM eval_suites
                        ORDER BY project_id ASC, is_default DESC, updated_at DESC, created_at ASC, id ASC
                        """
                    ).fetchall()
                    seen_slugs: dict[str, set[str]] = {}
                    renamed_rows: list[tuple[str, str, str]] = []
                    for sr in all_suites:
                        pid = str(sr["project_id"])
                        orig_slug = str(sr["slug"])
                        orig_name = str(sr["name"])
                        env_tag = str(sr["env"] or "dev")
                        used = seen_slugs.setdefault(pid, set())
                        if orig_slug not in used:
                            used.add(orig_slug)
                        else:
                            cand_slug = f"{orig_slug}-{env_tag}"
                            idx = 2
                            while cand_slug in used:
                                cand_slug = f"{orig_slug}-{env_tag}-{idx}"
                                idx += 1
                            used.add(cand_slug)
                            new_name = (
                                orig_name
                                if orig_name.endswith(f"({env_tag.upper()})")
                                else f"{orig_name} ({env_tag.upper()})"
                            )
                            renamed_rows.append((str(sr["id"]), cand_slug, new_name))

                    c.execute("DROP INDEX IF EXISTS idx_eval_suites_proj_env")
                    c.execute("ALTER TABLE eval_suites RENAME TO eval_suites_legacy")
                    c.execute(
                        """
                        CREATE TABLE eval_suites (
                            id TEXT PRIMARY KEY,
                            project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                            env TEXT NOT NULL CHECK(env IN ('sbx','dev','uat','prod')),
                            slug TEXT NOT NULL,
                            name TEXT NOT NULL,
                            description TEXT NOT NULL DEFAULT '',
                            config_json TEXT NOT NULL DEFAULT '{}',
                            rubric_md TEXT NOT NULL DEFAULT '',
                            excel_mapping_json TEXT NOT NULL DEFAULT '{}',
                            source_xlsx_name TEXT NOT NULL DEFAULT '',
                            is_default INTEGER NOT NULL DEFAULT 0,
                            next_run_number INTEGER NOT NULL DEFAULT 1,
                            created_at REAL NOT NULL,
                            updated_at REAL NOT NULL,
                            UNIQUE(project_id, slug)
                        )
                        """
                    )
                    for sid, new_slug, new_name in renamed_rows:
                        c.execute(
                            "UPDATE eval_suites_legacy SET slug = ?, name = ? WHERE id = ?",
                            (new_slug, new_name, sid),
                        )
                    c.execute(
                        """
                        INSERT INTO eval_suites(
                            id, project_id, env, slug, name, description,
                            config_json, rubric_md, excel_mapping_json, source_xlsx_name,
                            is_default, next_run_number, created_at, updated_at
                        )
                        SELECT id, project_id, env, slug, name, description,
                               config_json, rubric_md, excel_mapping_json, source_xlsx_name,
                               is_default, COALESCE(next_run_number, 1), created_at, updated_at
                        FROM eval_suites_legacy
                        """
                    )
                    c.execute("DROP TABLE eval_suites_legacy")

                if needs_latest_rebuild:
                    c.execute("DROP INDEX IF EXISTS idx_eval_latest_status")
                    c.execute("ALTER TABLE eval_latest_results RENAME TO eval_latest_results_legacy")
                    c.execute(
                        """
                        CREATE TABLE eval_latest_results (
                            suite_id TEXT NOT NULL REFERENCES eval_suites(id) ON DELETE CASCADE,
                            env TEXT NOT NULL DEFAULT 'dev' CHECK(env IN ('sbx','dev','uat','prod')),
                            case_id TEXT NOT NULL,
                            job_id TEXT,
                            status TEXT NOT NULL DEFAULT 'PENDING_REVIEW',
                            score REAL NOT NULL DEFAULT 0.0,
                            notes TEXT NOT NULL DEFAULT '',
                            result_json TEXT NOT NULL DEFAULT '{}',
                            updated_at REAL NOT NULL,
                            PRIMARY KEY (suite_id, env, case_id)
                        )
                        """
                    )
                    c.execute(
                        """
                        INSERT INTO eval_latest_results(
                            suite_id, env, case_id, job_id, status, score, notes, result_json, updated_at
                        )
                        SELECT
                            old.suite_id,
                            COALESCE(
                                (SELECT er.env FROM eval_runs er WHERE er.job_id = old.job_id),
                                (SELECT s.env FROM eval_suites s WHERE s.id = old.suite_id),
                                'dev'
                            ),
                            old.case_id, old.job_id, old.status, old.score, old.notes, old.result_json, old.updated_at
                        FROM eval_latest_results_legacy old
                        """
                    )
                    c.execute("DROP TABLE eval_latest_results_legacy")

            self._run_legacy_alter_rebuild_locked(conn, _rebuild_v3_tables)
            conn.execute("PRAGMA user_version = 3")

        self._repair_legacy_fk_references_locked(conn)

        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_eval_suites_proj ON eval_suites(project_id, updated_at DESC)"
        )
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_eval_latest_status ON eval_latest_results(suite_id, env, status, case_id)"
        )

        suite_cfg_rows = conn.execute(
            "SELECT id, config_json FROM eval_suites WHERE config_json LIKE '%concurrency%'"
        ).fetchall()
        for sr in suite_cfg_rows:
            cfg = self._safe_json_obj(sr["config_json"])
            if "concurrency" in cfg:
                cleaned_cfg = strip_suite_concurrency(cfg)
                conn.execute(
                    "UPDATE eval_suites SET config_json = ? WHERE id = ?",
                    (json.dumps(cleaned_cfg, ensure_ascii=False), sr["id"]),
                )

        theme_row = conn.execute(
            "SELECT value_json FROM app_settings WHERE key = 'theme'"
        ).fetchone()
        if theme_row is not None:
            try:
                parsed_theme = json.loads(theme_row["value_json"])
            except Exception:
                parsed_theme = None
            if parsed_theme not in VALID_THEMES:
                conn.execute(
                    "UPDATE app_settings SET value_json = ?, updated_at = ? WHERE key = 'theme'",
                    (json.dumps(DEFAULT_THEME), time.time()),
                )

    def _run_legacy_alter_rebuild_locked(
        self,
        conn: sqlite3.Connection,
        fn: Any,
    ) -> None:
        """Atomically run a table-rename rebuild with FK checks disabled and legacy_alter_table enabled.

        SQLite ignores PRAGMA foreign_keys changes inside an active transaction, so any
        pending transaction is committed before toggling pragmas and again before restoring them.
        """
        if conn.in_transaction:
            conn.commit()
        conn.execute("PRAGMA foreign_keys=OFF;")
        conn.execute("PRAGMA legacy_alter_table=ON;")
        try:
            conn.execute("BEGIN IMMEDIATE;")
            fn(conn)
            if conn.in_transaction:
                conn.commit()
        except Exception:
            if conn.in_transaction:
                conn.rollback()
            raise
        finally:
            if conn.in_transaction:
                conn.commit()
            conn.execute("PRAGMA legacy_alter_table=OFF;")
            conn.execute("PRAGMA foreign_keys=ON;")

    def _repair_legacy_fk_references_locked(self, conn: sqlite3.Connection) -> None:
        """Idempotently repair tables whose DDL foreign keys were rewritten to *_legacy tables."""
        legacy_ref_re = re.compile(
            r'REFERENCES\s+["\']?(?:\w+_legacy|_repair_tmp_\w+)["\']?',
            re.IGNORECASE,
        )
        broken_tables: set[str] = set()
        for row in conn.execute(
            "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND sql IS NOT NULL"
        ).fetchall():
            if legacy_ref_re.search(str(row["sql"])):
                broken_tables.add(str(row["name"]))
        if not broken_tables:
            return

        def _rebuild_broken(c: sqlite3.Connection) -> None:
            if "eval_cases" in broken_tables:
                cols = (
                    "suite_id, case_id, sort_order, first_question, turn_count, "
                    "turns_json, tags_json, updated_at, archived_at"
                )
                c.execute("DROP TABLE IF EXISTS _repair_tmp_eval_cases")
                c.execute("ALTER TABLE eval_cases RENAME TO _repair_tmp_eval_cases")
                c.execute(
                    """
                    CREATE TABLE eval_cases (
                        suite_id TEXT NOT NULL REFERENCES eval_suites(id) ON DELETE CASCADE,
                        case_id TEXT NOT NULL,
                        sort_order INTEGER NOT NULL DEFAULT 0,
                        first_question TEXT NOT NULL DEFAULT '',
                        turn_count INTEGER NOT NULL DEFAULT 1,
                        turns_json TEXT NOT NULL DEFAULT '[]',
                        tags_json TEXT NOT NULL DEFAULT '[]',
                        updated_at REAL NOT NULL,
                        archived_at REAL,
                        PRIMARY KEY (suite_id, case_id)
                    )
                    """
                )
                c.execute(
                    f"INSERT INTO eval_cases({cols}) SELECT {cols} FROM _repair_tmp_eval_cases"
                )
                c.execute("DROP TABLE _repair_tmp_eval_cases")
                c.execute(
                    "CREATE INDEX IF NOT EXISTS idx_eval_cases_order ON eval_cases(suite_id, sort_order, case_id)"
                )
                c.execute(
                    "CREATE INDEX IF NOT EXISTS idx_eval_cases_archived ON eval_cases(suite_id, archived_at, sort_order, case_id)"
                )

            if "eval_runs" in broken_tables:
                cols = (
                    "job_id, project_id, env, suite_id, name, run_number, status, exit_code, "
                    "endpoint, command_json, summary_json, runs_requested, case_ids_filter, "
                    "pinned, git_sha, triggered_by, config_snapshot_json, rubric_snapshot_md, "
                    "started_at, finished_at"
                )
                c.execute("DROP TABLE IF EXISTS _repair_tmp_eval_runs")
                c.execute("ALTER TABLE eval_runs RENAME TO _repair_tmp_eval_runs")
                c.execute(
                    """
                    CREATE TABLE eval_runs (
                        job_id TEXT PRIMARY KEY,
                        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                        env TEXT NOT NULL CHECK(env IN ('sbx','dev','uat','prod')),
                        suite_id TEXT NOT NULL REFERENCES eval_suites(id) ON DELETE CASCADE,
                        name TEXT NOT NULL DEFAULT '',
                        run_number INTEGER NOT NULL DEFAULT 0,
                        status TEXT NOT NULL DEFAULT 'running',
                        exit_code INTEGER,
                        endpoint TEXT NOT NULL DEFAULT '',
                        command_json TEXT NOT NULL DEFAULT '[]',
                        summary_json TEXT NOT NULL DEFAULT '{}',
                        runs_requested INTEGER NOT NULL DEFAULT 1,
                        case_ids_filter TEXT NOT NULL DEFAULT '',
                        pinned INTEGER NOT NULL DEFAULT 0,
                        git_sha TEXT NOT NULL DEFAULT '',
                        triggered_by TEXT NOT NULL DEFAULT '',
                        config_snapshot_json TEXT NOT NULL DEFAULT '{}',
                        rubric_snapshot_md TEXT NOT NULL DEFAULT '',
                        started_at REAL NOT NULL,
                        finished_at REAL
                    )
                    """
                )
                c.execute(
                    f"INSERT INTO eval_runs({cols}) SELECT {cols} FROM _repair_tmp_eval_runs"
                )
                c.execute("DROP TABLE _repair_tmp_eval_runs")
                c.execute(
                    "CREATE INDEX IF NOT EXISTS idx_eval_runs_suite ON eval_runs(suite_id, started_at DESC)"
                )

            if "eval_run_results" in broken_tables:
                cols = "job_id, run_index, suite_id, case_id, status, score, notes, result_json, updated_at"
                c.execute("DROP TABLE IF EXISTS _repair_tmp_eval_run_results")
                c.execute("ALTER TABLE eval_run_results RENAME TO _repair_tmp_eval_run_results")
                c.execute(
                    """
                    CREATE TABLE eval_run_results (
                        job_id TEXT NOT NULL REFERENCES eval_runs(job_id) ON DELETE CASCADE,
                        run_index INTEGER NOT NULL DEFAULT 1,
                        suite_id TEXT NOT NULL REFERENCES eval_suites(id) ON DELETE CASCADE,
                        case_id TEXT NOT NULL,
                        status TEXT NOT NULL DEFAULT 'PENDING_REVIEW',
                        score REAL NOT NULL DEFAULT 0.0,
                        notes TEXT NOT NULL DEFAULT '',
                        result_json TEXT NOT NULL DEFAULT '{}',
                        updated_at REAL NOT NULL,
                        PRIMARY KEY (job_id, run_index, case_id)
                    )
                    """
                )
                c.execute(
                    f"INSERT INTO eval_run_results({cols}) SELECT {cols} FROM _repair_tmp_eval_run_results"
                )
                c.execute("DROP TABLE _repair_tmp_eval_run_results")
                c.execute(
                    "CREATE INDEX IF NOT EXISTS idx_eval_run_results_job_case ON eval_run_results(job_id, case_id, run_index)"
                )

            if "eval_latest_results" in broken_tables:
                cols = "suite_id, env, case_id, job_id, status, score, notes, result_json, updated_at"
                c.execute("DROP TABLE IF EXISTS _repair_tmp_eval_latest_results")
                c.execute("ALTER TABLE eval_latest_results RENAME TO _repair_tmp_eval_latest_results")
                c.execute(
                    """
                    CREATE TABLE eval_latest_results (
                        suite_id TEXT NOT NULL REFERENCES eval_suites(id) ON DELETE CASCADE,
                        env TEXT NOT NULL DEFAULT 'dev' CHECK(env IN ('sbx','dev','uat','prod')),
                        case_id TEXT NOT NULL,
                        job_id TEXT,
                        status TEXT NOT NULL DEFAULT 'PENDING_REVIEW',
                        score REAL NOT NULL DEFAULT 0.0,
                        notes TEXT NOT NULL DEFAULT '',
                        result_json TEXT NOT NULL DEFAULT '{}',
                        updated_at REAL NOT NULL,
                        PRIMARY KEY (suite_id, env, case_id)
                    )
                    """
                )
                c.execute(
                    f"INSERT INTO eval_latest_results({cols}) SELECT {cols} FROM _repair_tmp_eval_latest_results"
                )
                c.execute("DROP TABLE _repair_tmp_eval_latest_results")
                c.execute(
                    "CREATE INDEX IF NOT EXISTS idx_eval_latest_status ON eval_latest_results(suite_id, env, status, case_id)"
                )

            if "eval_run_logs" in broken_tables:
                cols = "id, job_id, seq, line"
                c.execute("DROP TABLE IF EXISTS _repair_tmp_eval_run_logs")
                c.execute("ALTER TABLE eval_run_logs RENAME TO _repair_tmp_eval_run_logs")
                c.execute(
                    """
                    CREATE TABLE eval_run_logs (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        job_id TEXT NOT NULL REFERENCES eval_runs(job_id) ON DELETE CASCADE,
                        seq INTEGER NOT NULL,
                        line TEXT NOT NULL
                    )
                    """
                )
                c.execute(
                    f"INSERT INTO eval_run_logs({cols}) SELECT {cols} FROM _repair_tmp_eval_run_logs"
                )
                c.execute("DROP TABLE _repair_tmp_eval_run_logs")
                c.execute(
                    "CREATE INDEX IF NOT EXISTS idx_eval_run_logs_job_seq ON eval_run_logs(job_id, seq)"
                )

        self._run_legacy_alter_rebuild_locked(conn, _rebuild_broken)

    def _seed_default_app_settings_locked(self, conn: sqlite3.Connection) -> None:
        now = time.time()
        defaults = {
            "eval_concurrency": DEFAULT_EVAL_CONCURRENCY,
            "theme": DEFAULT_THEME,
        }
        for key, val in defaults.items():
            conn.execute(
                "INSERT OR IGNORE INTO app_settings(key, value_json, updated_at) VALUES (?, ?, ?)",
                (key, json.dumps(val), now),
            )

    @staticmethod
    def _validate_eval_concurrency(value: Any) -> int:
        if isinstance(value, bool) or not isinstance(value, int):
            raise ValueError(
                f"eval_concurrency must be an integer between {MIN_EVAL_CONCURRENCY} and {MAX_EVAL_CONCURRENCY}."
            )
        if value < MIN_EVAL_CONCURRENCY or value > MAX_EVAL_CONCURRENCY:
            raise ValueError(
                f"eval_concurrency must be between {MIN_EVAL_CONCURRENCY} and {MAX_EVAL_CONCURRENCY}."
            )
        return value

    @staticmethod
    def _validate_theme(value: Any) -> str:
        if not isinstance(value, str) or value not in VALID_THEMES:
            raise ValueError(f"theme must be one of {VALID_THEMES}.")
        return value

    def get_app_settings(self) -> dict[str, Any]:
        with self._connect() as conn:
            rows = conn.execute("SELECT key, value_json FROM app_settings").fetchall()
            raw_map = {r["key"]: r["value_json"] for r in rows}

        eval_conc = DEFAULT_EVAL_CONCURRENCY
        if "eval_concurrency" in raw_map:
            try:
                parsed = json.loads(raw_map["eval_concurrency"])
                eval_conc = self._validate_eval_concurrency(int(parsed) if isinstance(parsed, (int, float)) and not isinstance(parsed, bool) else parsed)
            except Exception:
                eval_conc = DEFAULT_EVAL_CONCURRENCY

        theme = DEFAULT_THEME
        if "theme" in raw_map:
            try:
                parsed_theme = json.loads(raw_map["theme"])
                theme = self._validate_theme(parsed_theme)
            except Exception:
                theme = DEFAULT_THEME

        return {
            "eval_concurrency": eval_conc,
            "theme": theme,
        }

    def get_eval_concurrency(self) -> int:
        return int(self.get_app_settings()["eval_concurrency"])

    def update_app_settings(
        self,
        *,
        eval_concurrency: int | None = None,
        theme: str | None = None,
    ) -> dict[str, Any]:
        updates: dict[str, Any] = {}
        if eval_concurrency is not None:
            updates["eval_concurrency"] = self._validate_eval_concurrency(eval_concurrency)
        if theme is not None:
            updates["theme"] = self._validate_theme(theme)
        if updates:
            now = time.time()
            with self._connect() as conn:
                for key, val in updates.items():
                    conn.execute(
                        """
                        INSERT INTO app_settings(key, value_json, updated_at)
                        VALUES (?, ?, ?)
                        ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
                        """,
                        (key, json.dumps(val), now),
                    )
        return self.get_app_settings()

    def migrate_simplified_eval_data(self) -> dict[str, int]:
        """Publicly trigger idempotent migration stripping assertions/checks and normalizing notes."""
        with self._connect() as conn:
            stats = self._migrate_simplified_eval_data_locked(conn)
            cur_ver_row = conn.execute("PRAGMA user_version").fetchone()
            cur_ver = int(cur_ver_row[0]) if cur_ver_row else 0
            if cur_ver < 2:
                conn.execute("PRAGMA user_version = 2")
            return stats

    def _migrate_simplified_eval_data_locked(self, conn: sqlite3.Connection) -> dict[str, int]:
        """Strip assertions/behavior_check/answer_check/uat_review and normalize notes across SQLite rows."""
        cases_updated = 0
        run_results_updated = 0
        latest_results_updated = 0

        case_rows = conn.execute(
            "SELECT suite_id, case_id, turns_json FROM eval_cases"
        ).fetchall()
        for row in case_rows:
            turns = self._safe_json_list(row["turns_json"])
            changed = False
            cleaned_turns: list[Any] = []
            for t in turns:
                if isinstance(t, dict) and "assertions" in t:
                    changed = True
                    cleaned_turns.append({k: v for k, v in t.items() if k != "assertions"})
                else:
                    cleaned_turns.append(t)
            if changed:
                conn.execute(
                    "UPDATE eval_cases SET turns_json = ? WHERE suite_id = ? AND case_id = ?",
                    (json.dumps(cleaned_turns, ensure_ascii=False), row["suite_id"], row["case_id"]),
                )
                cases_updated += 1

        def _clean_result_row(
            raw_json_str: str | None,
            row_status: str | None,
            row_score: float | None,
            row_notes: str | None,
        ) -> tuple[bool, str, float, str, str]:
            rec = self._safe_json_obj(raw_json_str)
            if "eval_review" not in rec and "uat_review" not in rec:
                rec["eval_review"] = {
                    "status": row_status or "PENDING_REVIEW",
                    "score": float(row_score or 0.0),
                    "notes": row_notes or "",
                }
            cleaned = sanitize_result_record(rec)
            if not cleaned["eval_review"]["notes"] and str(row_notes or "").strip():
                cleaned["eval_review"]["notes"] = str(row_notes).strip()

            next_status = str(cleaned["eval_review"]["status"] or "PENDING_REVIEW").upper()
            next_score = float(cleaned["eval_review"]["score"] or 0.0)
            next_notes = str(cleaned["eval_review"]["notes"] or "")
            next_json = json.dumps(cleaned, ensure_ascii=False)
            changed = (
                next_json != (raw_json_str or "")
                or next_status != str(row_status or "")
                or abs(next_score - float(row_score or 0.0)) > 1e-9
                or next_notes != str(row_notes or "")
            )
            return changed, next_status, next_score, next_notes, next_json

        rr_rows = conn.execute(
            "SELECT job_id, run_index, case_id, status, score, notes, result_json FROM eval_run_results"
        ).fetchall()
        for row in rr_rows:
            changed, next_status, next_score, next_notes, next_json = _clean_result_row(
                row["result_json"], row["status"], row["score"], row["notes"]
            )
            if changed:
                conn.execute(
                    """
                    UPDATE eval_run_results
                    SET status = ?, score = ?, notes = ?, result_json = ?
                    WHERE job_id = ? AND run_index = ? AND case_id = ?
                    """,
                    (next_status, next_score, next_notes, next_json, row["job_id"], row["run_index"], row["case_id"]),
                )
                run_results_updated += 1

        lr_cols = {
            row["name"]
            for row in conn.execute("PRAGMA table_info(eval_latest_results)").fetchall()
        }
        has_lr_env = "env" in lr_cols
        lr_rows = conn.execute(
            "SELECT suite_id, env, case_id, status, score, notes, result_json FROM eval_latest_results"
            if has_lr_env
            else "SELECT suite_id, case_id, status, score, notes, result_json FROM eval_latest_results"
        ).fetchall()
        for row in lr_rows:
            changed, next_status, next_score, next_notes, next_json = _clean_result_row(
                row["result_json"], row["status"], row["score"], row["notes"]
            )
            if changed:
                if has_lr_env:
                    conn.execute(
                        """
                        UPDATE eval_latest_results
                        SET status = ?, score = ?, notes = ?, result_json = ?
                        WHERE suite_id = ? AND env = ? AND case_id = ?
                        """,
                        (next_status, next_score, next_notes, next_json, row["suite_id"], row["env"], row["case_id"]),
                    )
                else:
                    conn.execute(
                        """
                        UPDATE eval_latest_results
                        SET status = ?, score = ?, notes = ?, result_json = ?
                        WHERE suite_id = ? AND case_id = ?
                        """,
                        (next_status, next_score, next_notes, next_json, row["suite_id"], row["case_id"]),
                    )
                latest_results_updated += 1

        return {
            "cases_updated": cases_updated,
            "run_results_updated": run_results_updated,
            "latest_results_updated": latest_results_updated,
        }

    # ------------------------------------------------------------------
    # Projects & Environments
    # ------------------------------------------------------------------
    def count_projects(self) -> int:
        with self._connect() as conn:
            row = conn.execute("SELECT COUNT(*) AS cnt FROM projects").fetchone()
            return int(row["cnt"]) if row else 0

    def list_projects(self) -> list[dict[str, Any]]:
        with self._connect() as conn:
            proj_rows = conn.execute(
                "SELECT id, name, active_env, created_at, updated_at FROM projects ORDER BY created_at ASC, name ASC"
            ).fetchall()
            env_rows = conn.execute(
                "SELECT project_id, env, repo_path, endpoint_config_json FROM project_environments"
            ).fetchall()
            env_map: dict[str, dict[str, str]] = {}
            ep_map: dict[str, dict[str, dict[str, Any]]] = {}
            conf_map: dict[str, set[str]] = {}
            for er in env_rows:
                rp = str(er["repo_path"] or "").strip()
                ep = self._safe_json_obj(er["endpoint_config_json"])
                if not rp and not _has_endpoint(ep):
                    continue
                conf_map.setdefault(er["project_id"], set()).add(er["env"])
                if rp:
                    env_map.setdefault(er["project_id"], {})[er["env"]] = rp
                ep_map.setdefault(er["project_id"], {})[er["env"]] = ep

            out: list[dict[str, Any]] = []
            for pr in proj_rows:
                envs = env_map.get(pr["id"], {})
                eps = ep_map.get(pr["id"], {})
                conf_envs = conf_map.get(pr["id"], set())
                active_env = pr["active_env"]
                if active_env not in conf_envs and conf_envs:
                    active_env = next((e for e in VALID_ENVS if e in conf_envs), next(iter(conf_envs)))
                out.append(
                    {
                        "id": pr["id"],
                        "name": pr["name"],
                        "active_env": active_env,
                        "environments": {e: envs[e] for e in VALID_ENVS if e in envs},
                        "env_endpoints": {e: eps.get(e, {}) for e in VALID_ENVS if e in conf_envs},
                        "created_at": pr["created_at"],
                        "updated_at": pr["updated_at"],
                    }
                )
            return out

    def get_project(self, project_id: str) -> dict[str, Any]:
        with self._connect() as conn:
            pr = conn.execute(
                "SELECT id, name, active_env, created_at, updated_at FROM projects WHERE id = ?",
                (project_id,),
            ).fetchone()
            if not pr:
                raise KeyError(f"Project not found: {project_id}")
            env_rows = conn.execute(
                "SELECT env, repo_path, endpoint_config_json FROM project_environments WHERE project_id = ?",
                (project_id,),
            ).fetchall()
            envs: dict[str, str] = {}
            eps: dict[str, dict[str, Any]] = {}
            conf_envs: set[str] = set()
            for er in env_rows:
                rp = str(er["repo_path"] or "").strip()
                ep = self._safe_json_obj(er["endpoint_config_json"])
                if not rp and not _has_endpoint(ep):
                    continue
                conf_envs.add(er["env"])
                if rp:
                    envs[er["env"]] = rp
                eps[er["env"]] = ep
            active_env = pr["active_env"]
            if active_env not in conf_envs and conf_envs:
                active_env = next((e for e in VALID_ENVS if e in conf_envs), next(iter(conf_envs)))
            return {
                "id": pr["id"],
                "name": pr["name"],
                "active_env": active_env,
                "environments": {e: envs[e] for e in VALID_ENVS if e in envs},
                "env_endpoints": {e: eps.get(e, {}) for e in VALID_ENVS if e in conf_envs},
                "created_at": pr["created_at"],
                "updated_at": pr["updated_at"],
            }

    def get_env_endpoint_config(self, project_id: str, env: EnvName) -> dict[str, Any]:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT endpoint_config_json FROM project_environments WHERE project_id = ? AND env = ?",
                (project_id, env),
            ).fetchone()
            if not row:
                return {}
            return self._safe_json_obj(row["endpoint_config_json"])

    def set_env_endpoint_config(
        self,
        project_id: str,
        env: EnvName,
        endpoint_config: dict[str, Any] | None,
        *,
        only_if_empty: bool = False,
    ) -> dict[str, Any]:
        if env not in VALID_ENVS:
            raise ValueError(f"Invalid environment: {env}")
        norm = extract_endpoint_config(endpoint_config)
        with self._connect() as conn:
            if not conn.execute("SELECT 1 FROM projects WHERE id = ?", (project_id,)).fetchone():
                raise KeyError(f"Project not found: {project_id}")
            row = conn.execute(
                "SELECT repo_path, endpoint_config_json FROM project_environments WHERE project_id = ? AND env = ?",
                (project_id, env),
            ).fetchone()
            if not row:
                if not _has_endpoint(norm):
                    return {}
                conn.execute(
                    "INSERT INTO project_environments(project_id, env, repo_path, endpoint_config_json) VALUES (?, ?, '', ?)",
                    (project_id, env, json.dumps(norm, ensure_ascii=False)),
                )
                return norm
            if only_if_empty:
                existing = self._safe_json_obj(row["endpoint_config_json"])
                if existing and _has_endpoint(existing):
                    return existing
            if not str(row["repo_path"] or "").strip() and not _has_endpoint(norm):
                other_cnt_row = conn.execute(
                    "SELECT COUNT(*) AS cnt FROM project_environments WHERE project_id = ? AND env != ?",
                    (project_id, env),
                ).fetchone()
                if int(other_cnt_row["cnt"] or 0) > 0:
                    conn.execute(
                        "DELETE FROM project_environments WHERE project_id = ? AND env = ?",
                        (project_id, env),
                    )
                    return norm
            conn.execute(
                "UPDATE project_environments SET endpoint_config_json = ? WHERE project_id = ? AND env = ?",
                (json.dumps(norm, ensure_ascii=False), project_id, env),
            )
            return norm

    def create_project(
        self,
        name: str,
        environments: dict[str, str],
        *,
        project_id: str | None = None,
        active_env: str | None = None,
        env_endpoints: dict[str, dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        clean_repos = {
            e: str(environments[e]).strip()
            for e in VALID_ENVS
            if e in environments and str(environments[e] or "").strip()
        }
        clean_eps = {
            e: extract_endpoint_config(env_endpoints.get(e))
            for e in VALID_ENVS
            if env_endpoints and e in env_endpoints and env_endpoints.get(e) is not None
        }
        configured_envs = [
            e for e in VALID_ENVS
            if (e in clean_repos) or _has_endpoint(clean_eps.get(e))
        ]
        if not configured_envs:
            raise ValueError(
                "At least one environment (repository path or endpoint URL for sbx, dev, uat, or prod) must be provided."
            )

        chosen_env = active_env if active_env in configured_envs else None
        if not chosen_env:
            chosen_env = "dev" if "dev" in configured_envs else configured_envs[0]

        now = time.time()
        with self._connect() as conn:
            existing_ids = {
                r["id"] for r in conn.execute("SELECT id FROM projects").fetchall()
            }
            base_id = slugify_id(project_id or name, fallback="project")
            final_id = base_id
            suffix = 2
            while final_id in existing_ids:
                final_id = f"{base_id}-{suffix}"
                suffix += 1

            conn.execute(
                "INSERT INTO projects(id, name, active_env, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
                (final_id, name.strip() or final_id, chosen_env, now, now),
            )
            for env in configured_envs:
                repo_path = clean_repos.get(env, "")
                ep_cfg = clean_eps.get(env, {})
                conn.execute(
                    "INSERT INTO project_environments(project_id, env, repo_path, endpoint_config_json) VALUES (?, ?, ?, ?)",
                    (final_id, env, repo_path, json.dumps(ep_cfg, ensure_ascii=False)),
                )
        return self.get_project(final_id)

    def update_project(
        self,
        project_id: str,
        *,
        name: str | None = None,
        environments: dict[str, str | None] | None = None,
        active_env: str | None = None,
        env_endpoints: dict[str, dict[str, Any] | None] | None = None,
    ) -> dict[str, Any]:
        current = self.get_project(project_id)
        next_name = name.strip() if isinstance(name, str) and name.strip() else current["name"]

        cur_repos = dict(current["environments"])
        cur_eps = {k: dict(v) for k, v in (current.get("env_endpoints") or {}).items()}

        next_repos: dict[str, str] = {}
        next_eps: dict[str, dict[str, Any]] = {}
        kept_envs: list[EnvName] = []

        for env in VALID_ENVS:
            if environments is not None and env in environments:
                repo_val = str(environments[env] or "").strip()
            else:
                repo_val = str(cur_repos.get(env) or "").strip()

            if env_endpoints is not None and env in env_endpoints:
                ep_val = extract_endpoint_config(env_endpoints[env])
            else:
                ep_val = dict(cur_eps.get(env) or {})

            if repo_val or _has_endpoint(ep_val):
                kept_envs.append(env)
                next_repos[env] = repo_val
                next_eps[env] = ep_val

        if not kept_envs:
            raise ValueError(
                "At least one environment (repository path or endpoint URL) must remain configured."
            )

        next_active = current["active_env"]
        if active_env is not None:
            if active_env not in kept_envs:
                raise ValueError(f"Environment '{active_env}' is not configured on project '{next_name}'.")
            next_active = active_env
        elif next_active not in kept_envs:
            next_active = "dev" if "dev" in kept_envs else kept_envs[0]

        now = time.time()
        with self._connect() as conn:
            conn.execute(
                "UPDATE projects SET name = ?, active_env = ?, updated_at = ? WHERE id = ?",
                (next_name, next_active, now, project_id),
            )
            conn.execute(
                "DELETE FROM project_environments WHERE project_id = ?",
                (project_id,),
            )
            for env in kept_envs:
                conn.execute(
                    "INSERT INTO project_environments(project_id, env, repo_path, endpoint_config_json) VALUES (?, ?, ?, ?)",
                    (
                        project_id,
                        env,
                        next_repos.get(env, ""),
                        json.dumps(next_eps.get(env, {}), ensure_ascii=False),
                    ),
                )
        return self.get_project(project_id)

    def delete_project(self, project_id: str) -> bool:
        with self._connect() as conn:
            cur = conn.execute("DELETE FROM projects WHERE id = ?", (project_id,))
            return cur.rowcount > 0

    # ------------------------------------------------------------------
    # Eval Suites
    # ------------------------------------------------------------------
    def _suite_id_for(self, project_id: str, slug: str) -> str:
        return f"{project_id}__{slug}"

    def _resolve_target_env_locked(
        self,
        conn: sqlite3.Connection,
        suite_id: str,
        env: EnvName | str | None = None,
    ) -> str:
        if env and str(env).strip():
            return str(env).strip().lower()
        s_row = conn.execute(
            "SELECT env FROM eval_suites WHERE id = ?",
            (suite_id,),
        ).fetchone()
        if s_row and s_row["env"]:
            return str(s_row["env"]).lower()
        return "dev"

    def list_suites(
        self,
        project_id: str,
        env: EnvName | None = None,
        *,
        search: str = "",
        limit: int = 50,
        offset: int = 0,
    ) -> dict[str, Any]:
        q = f"%{search.strip().lower()}%" if search.strip() else ""
        with self._connect() as conn:
            target_env = env
            if not target_env:
                prow = conn.execute(
                    "SELECT active_env FROM projects WHERE id = ?", (project_id,)
                ).fetchone()
                target_env = prow["active_env"] if prow else "dev"

            where = "s.project_id = ?"
            params: list[Any] = [project_id]
            if q:
                where += " AND (LOWER(s.name) LIKE ? OR LOWER(s.slug) LIKE ? OR LOWER(s.description) LIKE ?)"
                params.extend([q, q, q])

            total_row = conn.execute(
                f"SELECT COUNT(*) AS cnt FROM eval_suites s WHERE {where}",
                tuple(params),
            ).fetchone()
            total = int(total_row["cnt"]) if total_row else 0

            rows = conn.execute(
                f"""
                SELECT
                    s.id, s.project_id, s.env, s.slug, s.name, s.description,
                    s.config_json, s.source_xlsx_name, s.is_default, s.next_run_number, s.created_at, s.updated_at,
                    pe.endpoint_config_json AS env_endpoint_config_json,
                    (SELECT COUNT(*) FROM eval_cases c WHERE c.suite_id = s.id AND c.archived_at IS NULL) AS total_cases,
                    (SELECT COUNT(*) FROM eval_cases c WHERE c.suite_id = s.id AND c.archived_at IS NOT NULL) AS archived_cases,
                    (SELECT COUNT(*) FROM eval_latest_results r JOIN eval_cases c ON c.suite_id = r.suite_id AND c.case_id = r.case_id WHERE r.suite_id = s.id AND r.env = ? AND c.archived_at IS NULL AND r.status IN ('PASS','PARTIAL','FAIL')) AS evaluated_cases,
                    (SELECT COUNT(*) FROM eval_latest_results r JOIN eval_cases c ON c.suite_id = r.suite_id AND c.case_id = r.case_id WHERE r.suite_id = s.id AND r.env = ? AND c.archived_at IS NULL AND r.status = 'PASS') AS pass_count,
                    (SELECT COUNT(*) FROM eval_latest_results r JOIN eval_cases c ON c.suite_id = r.suite_id AND c.case_id = r.case_id WHERE r.suite_id = s.id AND r.env = ? AND c.archived_at IS NULL AND r.status = 'PARTIAL') AS partial_count,
                    (SELECT COUNT(*) FROM eval_latest_results r JOIN eval_cases c ON c.suite_id = r.suite_id AND c.case_id = r.case_id WHERE r.suite_id = s.id AND r.env = ? AND c.archived_at IS NULL AND r.status = 'FAIL') AS fail_count,
                    (SELECT COALESCE(SUM(r.score), 0.0) FROM eval_latest_results r JOIN eval_cases c ON c.suite_id = r.suite_id AND c.case_id = r.case_id WHERE r.suite_id = s.id AND r.env = ? AND c.archived_at IS NULL AND r.status IN ('PASS','PARTIAL','FAIL')) AS total_score,
                    (SELECT MAX(r.updated_at) FROM eval_latest_results r JOIN eval_cases c ON c.suite_id = r.suite_id AND c.case_id = r.case_id WHERE r.suite_id = s.id AND r.env = ? AND c.archived_at IS NULL) AS last_eval_at
                FROM eval_suites s
                LEFT JOIN project_environments pe
                    ON pe.project_id = s.project_id AND pe.env = ?
                WHERE {where}
                ORDER BY s.is_default DESC, s.updated_at DESC, s.created_at ASC, s.name ASC
                LIMIT ? OFFSET ?
                """,
                tuple(
                    [
                        target_env,
                        target_env,
                        target_env,
                        target_env,
                        target_env,
                        target_env,
                        target_env,
                        *params,
                        max(1, min(limit, 500)),
                        max(0, offset),
                    ]
                ),
            ).fetchall()

            suites: list[dict[str, Any]] = []
            for row in rows:
                cfg = self._safe_json_obj(row["config_json"])
                env_ep_cfg = self._safe_json_obj(row["env_endpoint_config_json"])
                effective_cfg = merge_env_endpoint_into_config(env_ep_cfg, cfg)
                eval_cnt = int(row["evaluated_cases"] or 0)
                t_score = float(row["total_score"] or 0.0)
                pct = round((t_score / eval_cnt) * 100.0, 1) if eval_cnt else 0.0
                suites.append(
                    {
                        "id": row["id"],
                        "project_id": row["project_id"],
                        "env": target_env,
                        "slug": row["slug"],
                        "name": row["name"],
                        "description": row["description"],
                        "endpoint": str(effective_cfg.get("endpoint") or ""),
                        "source_xlsx_name": row["source_xlsx_name"],
                        "is_default": bool(row["is_default"]),
                        "next_run_number": max(1, int(row["next_run_number"] or 1)),
                        "total_cases": int(row["total_cases"] or 0),
                        "archived_cases": int(row["archived_cases"] or 0),
                        "evaluated_cases": eval_cnt,
                        "pass_count": int(row["pass_count"] or 0),
                        "partial_count": int(row["partial_count"] or 0),
                        "fail_count": int(row["fail_count"] or 0),
                        "total_score": round(t_score, 2),
                        "score_pct": pct,
                        "last_eval_at": row["last_eval_at"],
                        "created_at": row["created_at"],
                        "updated_at": row["updated_at"],
                    }
                )
            return {
                "suites": suites,
                "total": total,
                "limit": limit,
                "offset": offset,
                "has_more": (offset + len(suites)) < total,
            }

    def get_suite(self, suite_id: str) -> dict[str, Any]:
        with self._connect() as conn:
            row = conn.execute(
                """
                SELECT id, project_id, env, slug, name, description,
                       config_json, rubric_md, excel_mapping_json,
                       source_xlsx_name, is_default, next_run_number, created_at, updated_at
                FROM eval_suites
                WHERE id = ?
                """,
                (suite_id,),
            ).fetchone()
            if not row:
                raise KeyError(f"Eval suite not found: {suite_id}")
            return {
                "id": row["id"],
                "project_id": row["project_id"],
                "env": row["env"],
                "slug": row["slug"],
                "name": row["name"],
                "description": row["description"],
                "config": self._safe_json_obj(row["config_json"]),
                "rubric_md": row["rubric_md"],
                "excel_mapping": self._safe_json_obj(row["excel_mapping_json"]),
                "source_xlsx_name": row["source_xlsx_name"],
                "is_default": bool(row["is_default"]),
                "next_run_number": max(1, int(row["next_run_number"] or 1)),
                "created_at": row["created_at"],
                "updated_at": row["updated_at"],
            }

    def get_default_or_first_suite(
        self, project_id: str, env: EnvName | None = None
    ) -> dict[str, Any] | None:
        del env  # Suites are shared across all project environments
        with self._connect() as conn:
            row = conn.execute(
                """
                SELECT id FROM eval_suites
                WHERE project_id = ?
                ORDER BY is_default DESC, updated_at DESC, created_at ASC
                LIMIT 1
                """,
                (project_id,),
            ).fetchone()
        if not row:
            return None
        return self.get_suite(row["id"])

    def upsert_suite(
        self,
        project_id: str,
        env: EnvName,
        name: str,
        *,
        suite_id: str | None = None,
        slug: str | None = None,
        description: str | None = None,
        config: dict[str, Any] | None = None,
        rubric_md: str | None = None,
        excel_mapping: dict[str, Any] | None = None,
        source_xlsx_name: str | None = None,
        is_default: bool | None = None,
    ) -> dict[str, Any]:
        if env not in VALID_ENVS:
            raise ValueError(f"Invalid environment: {env}")
        now = time.time()
        with self._connect() as conn:
            existing_row = None
            clean_suite_id = suite_id.strip() if isinstance(suite_id, str) and suite_id.strip() else None
            if clean_suite_id:
                existing_row = conn.execute(
                    "SELECT * FROM eval_suites WHERE id = ?", (clean_suite_id,)
                ).fetchone()
                if existing_row and existing_row["project_id"] != project_id:
                    raise ValueError(
                        f"Eval suite '{existing_row['id']}' belongs to project "
                        f"'{existing_row['project_id']}', not '{project_id}'."
                    )
            elif slug:
                existing_row = conn.execute(
                    "SELECT * FROM eval_suites WHERE project_id = ? AND slug = ?",
                    (project_id, slug),
                ).fetchone()

            if existing_row:
                target_id = existing_row["id"]
                next_name = name.strip() if name.strip() else existing_row["name"]
                next_desc = description if description is not None else existing_row["description"]
                next_cfg = (
                    json.dumps(strip_suite_concurrency(config), ensure_ascii=False)
                    if config is not None
                    else existing_row["config_json"]
                )
                next_rubric = rubric_md if rubric_md is not None else existing_row["rubric_md"]
                next_map = (
                    json.dumps(excel_mapping, ensure_ascii=False)
                    if excel_mapping is not None
                    else existing_row["excel_mapping_json"]
                )
                next_xlsx = (
                    source_xlsx_name
                    if source_xlsx_name is not None
                    else existing_row["source_xlsx_name"]
                )
                next_default = (
                    1
                    if is_default is True
                    else (0 if is_default is False else int(existing_row["is_default"]))
                )
                conn.execute(
                    """
                    UPDATE eval_suites
                    SET name = ?, description = ?, config_json = ?, rubric_md = ?,
                        excel_mapping_json = ?, source_xlsx_name = ?, is_default = ?, updated_at = ?
                    WHERE id = ?
                    """,
                    (
                        next_name,
                        next_desc,
                        next_cfg,
                        next_rubric,
                        next_map,
                        next_xlsx,
                        next_default,
                        now,
                        target_id,
                    ),
                )
                return self.get_suite(target_id)

            base_slug = slugify_id(slug or name, fallback="suite")
            final_slug = base_slug
            cnt = 2
            while conn.execute(
                "SELECT 1 FROM eval_suites WHERE project_id = ? AND slug = ?",
                (project_id, final_slug),
            ).fetchone():
                final_slug = f"{base_slug}-{cnt}"
                cnt += 1

            final_id = clean_suite_id or self._suite_id_for(project_id, final_slug)
            while conn.execute("SELECT 1 FROM eval_suites WHERE id = ?", (final_id,)).fetchone():
                final_id = f"{final_id}-{cnt}"
                cnt += 1

            default_flag = 1 if is_default is True else 0

            conn.execute(
                """
                INSERT INTO eval_suites(
                    id, project_id, env, slug, name, description,
                    config_json, rubric_md, excel_mapping_json, source_xlsx_name,
                    is_default, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    final_id,
                    project_id,
                    env,
                    final_slug,
                    name.strip() or final_slug,
                    description or "",
                    json.dumps(strip_suite_concurrency(config), ensure_ascii=False),
                    rubric_md or "",
                    json.dumps(excel_mapping or {}, ensure_ascii=False),
                    source_xlsx_name or "",
                    default_flag,
                    now,
                    now,
                ),
            )
        return self.get_suite(final_id)

    def delete_suite(self, suite_id: str) -> bool:
        with self._connect() as conn:
            cur = conn.execute("DELETE FROM eval_suites WHERE id = ?", (suite_id,))
            return cur.rowcount > 0

    # ------------------------------------------------------------------
    # Eval Cases
    # ------------------------------------------------------------------
    def upsert_cases(
        self,
        suite_id: str,
        cases: list[dict[str, Any]],
        *,
        replace_all: bool = False,
        validate_expectations: bool = False,
    ) -> int:
        if validate_expectations:
            validate_cases_expectations(cases)
        now = time.time()
        with self._connect() as conn:
            if not conn.execute("SELECT 1 FROM eval_suites WHERE id = ?", (suite_id,)).fetchone():
                raise KeyError(f"Eval suite not found: {suite_id}")
            if replace_all:
                conn.execute("DELETE FROM eval_cases WHERE suite_id = ?", (suite_id,))
                conn.execute("DELETE FROM eval_latest_results WHERE suite_id = ?", (suite_id,))
                next_order = 0
            else:
                row = conn.execute(
                    "SELECT COALESCE(MAX(sort_order), -1) AS mx FROM eval_cases WHERE suite_id = ?",
                    (suite_id,),
                ).fetchone()
                next_order = int(row["mx"]) + 1 if row else 0

            count = 0
            for idx, item in enumerate(cases):
                cid = str(item.get("id") or item.get("case_id") or "").strip()
                if not cid:
                    continue
                turns = normalize_turns(item)
                first_q = turns[0]["question"] if turns else ""
                tags = item.get("tags") if isinstance(item.get("tags"), list) else []
                sort_order = int(item["sort_order"]) if isinstance(item.get("sort_order"), int) else (next_order + idx)

                first_changed_turn: int | None = None
                if not replace_all:
                    prev_case_row = conn.execute(
                        "SELECT turns_json FROM eval_cases WHERE suite_id = ? AND case_id = ?",
                        (suite_id, cid),
                    ).fetchone()
                    if prev_case_row:
                        old_turns = self._safe_json_list(prev_case_row["turns_json"])
                        common = min(len(old_turns), len(turns))
                        for t_idx in range(1, common + 1):
                            ot = old_turns[t_idx - 1]
                            nt = turns[t_idx - 1]
                            old_q = str(ot.get("question") or "").strip() if isinstance(ot, dict) else ""
                            new_q = str(nt.get("question") or "").strip()
                            old_atts = (ot.get("attachments") or []) if isinstance(ot, dict) else []
                            new_atts = nt.get("attachments") or []
                            if old_q != new_q or old_atts != new_atts:
                                first_changed_turn = t_idx
                                break
                        if first_changed_turn is None and len(turns) != len(old_turns):
                            first_changed_turn = common + 1

                conn.execute(
                    """
                    INSERT INTO eval_cases(
                        suite_id, case_id, sort_order, first_question, turn_count, turns_json, tags_json, updated_at, archived_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)
                    ON CONFLICT(suite_id, case_id) DO UPDATE SET
                        sort_order = excluded.sort_order,
                        first_question = excluded.first_question,
                        turn_count = excluded.turn_count,
                        turns_json = excluded.turns_json,
                        tags_json = excluded.tags_json,
                        updated_at = excluded.updated_at,
                        archived_at = NULL
                    """,
                    (
                        suite_id,
                        cid,
                        sort_order,
                        first_q,
                        len(turns),
                        json.dumps(turns, ensure_ascii=False),
                        json.dumps(tags, ensure_ascii=False),
                        now,
                    ),
                )

                if first_changed_turn is not None:
                    if first_changed_turn <= 1:
                        conn.execute(
                            "DELETE FROM eval_latest_results WHERE suite_id = ? AND case_id = ?",
                            (suite_id, cid),
                        )
                    else:
                        latest_rows = conn.execute(
                            "SELECT env, result_json FROM eval_latest_results WHERE suite_id = ? AND case_id = ?",
                            (suite_id, cid),
                        ).fetchall()
                        for latest_row in latest_rows:
                            row_env = str(latest_row["env"])
                            res_obj = self._safe_json_obj(latest_row["result_json"])
                            kept_turns = [
                                tr
                                for tr in (res_obj.get("turns") or [])
                                if isinstance(tr, dict)
                                and isinstance(tr.get("turn"), int)
                                and 1 <= int(tr["turn"]) < first_changed_turn
                            ]
                            if not kept_turns:
                                conn.execute(
                                    "DELETE FROM eval_latest_results WHERE suite_id = ? AND env = ? AND case_id = ?",
                                    (suite_id, row_env, cid),
                                )
                            else:
                                updated_res = dict(res_obj)
                                updated_res["turns"] = kept_turns
                                updated_res["eval_review"] = {
                                    "status": "PENDING",
                                    "score": 0.0,
                                    "notes": "",
                                }
                                conn.execute(
                                    """
                                    UPDATE eval_latest_results
                                    SET job_id = NULL,
                                        status = 'PENDING',
                                        score = 0.0,
                                        notes = '',
                                        result_json = ?,
                                        updated_at = ?
                                    WHERE suite_id = ? AND env = ? AND case_id = ?
                                    """,
                                    (
                                        json.dumps(updated_res, ensure_ascii=False),
                                        now,
                                        suite_id,
                                        row_env,
                                        cid,
                                    ),
                                )

                count += 1
            conn.execute("UPDATE eval_suites SET updated_at = ? WHERE id = ?", (now, suite_id))
            return count

    def set_cases_archived(
        self,
        suite_id: str,
        case_ids: Sequence[str],
        *,
        archived: bool,
    ) -> dict[str, Any]:
        """Archive or restore cases without altering eval_cases.updated_at or eval_latest_results."""
        cleaned_inputs: list[str] = []
        seen_lower: set[str] = set()
        for raw in case_ids:
            cid = str(raw or "").strip()
            if not cid:
                continue
            low = cid.lower()
            if low in seen_lower:
                continue
            seen_lower.add(low)
            cleaned_inputs.append(cid)

        with self._connect() as conn:
            if not conn.execute("SELECT 1 FROM eval_suites WHERE id = ?", (suite_id,)).fetchone():
                raise KeyError(f"Eval suite not found: {suite_id}")
            if not cleaned_inputs:
                return {"updated_count": 0, "case_ids": [], "archived": archived}

            existing_rows = conn.execute(
                "SELECT case_id FROM eval_cases WHERE suite_id = ?",
                (suite_id,),
            ).fetchall()
            canonical_by_lower = {str(r["case_id"]).lower(): str(r["case_id"]) for r in existing_rows}
            target_cids = [canonical_by_lower[low] for low in seen_lower if low in canonical_by_lower]
            if not target_cids:
                return {"updated_count": 0, "case_ids": [], "archived": archived}

            now = time.time()
            next_archived_at = now if archived else None
            placeholders = ", ".join("?" for _ in target_cids)
            cur = conn.execute(
                f"""
                UPDATE eval_cases
                SET archived_at = ?
                WHERE suite_id = ? AND case_id IN ({placeholders})
                """,
                tuple([next_archived_at, suite_id, *target_cids]),
            )
            conn.execute("UPDATE eval_suites SET updated_at = ? WHERE id = ?", (now, suite_id))
            return {
                "updated_count": int(cur.rowcount),
                "case_ids": target_cids,
                "archived": archived,
            }

    def archive_cases(self, suite_id: str, case_ids: Sequence[str]) -> dict[str, Any]:
        return self.set_cases_archived(suite_id, case_ids, archived=True)

    def restore_cases(self, suite_id: str, case_ids: Sequence[str]) -> dict[str, Any]:
        return self.set_cases_archived(suite_id, case_ids, archived=False)

    def delete_case(self, suite_id: str, case_id: str) -> bool:
        with self._connect() as conn:
            conn.execute(
                "DELETE FROM eval_latest_results WHERE suite_id = ? AND case_id = ?",
                (suite_id, case_id),
            )
            cur = conn.execute(
                "DELETE FROM eval_cases WHERE suite_id = ? AND case_id = ?",
                (suite_id, case_id),
            )
            return cur.rowcount > 0

    def has_env_eval_activity(self, suite_id: str, env: EnvName | str) -> bool:
        target_env = str(env).strip().lower()
        with self._connect() as conn:
            r_row = conn.execute(
                "SELECT 1 FROM eval_latest_results WHERE suite_id = ? AND env = ? LIMIT 1",
                (suite_id, target_env),
            ).fetchone()
            if r_row:
                return True
            run_row = conn.execute(
                "SELECT 1 FROM eval_runs WHERE suite_id = ? AND env = ? LIMIT 1",
                (suite_id, target_env),
            ).fetchone()
            return bool(run_row)

    def _aggregate_case_iterations(self, rows: list[sqlite3.Row]) -> dict[str, Any]:
        """Compute per-case N-run summary statistics from eval_run_results rows ordered by run_index."""
        return aggregate_case_iterations(rows)

    def compute_run_summary(
        self, job_id: str, suite_id: str | None = None
    ) -> dict[str, Any]:
        """Compute job-scoped summary metrics across all (run_index, case_id) iterations."""
        with self._connect() as conn:
            run_row = conn.execute(
                "SELECT suite_id, runs_requested, case_ids_filter FROM eval_runs WHERE job_id = ?",
                (job_id,),
            ).fetchone()
            resolved_suite = suite_id or (run_row["suite_id"] if run_row else None)
            runs_requested = max(1, int(run_row["runs_requested"] or 1)) if run_row else 1
            target_ids = parse_case_ids_filter(run_row["case_ids_filter"]) if run_row else set()

            rows = conn.execute(
                """
                SELECT run_index, case_id, status, score, notes, updated_at
                FROM eval_run_results
                WHERE job_id = ?
                ORDER BY run_index ASC, case_id ASC
                """,
                (job_id,),
            ).fetchall()
            result_case_ids = {str(r["case_id"]) for r in rows}

            case_order: dict[str, int] = {}
            if resolved_suite:
                for crow in conn.execute(
                    "SELECT case_id, sort_order, archived_at FROM eval_cases WHERE suite_id = ? ORDER BY sort_order ASC, case_id ASC",
                    (resolved_suite,),
                ).fetchall():
                    cid = str(crow["case_id"])
                    if crow["archived_at"] is None or cid in result_case_ids or (target_ids and cid in target_ids):
                        case_order[cid] = int(crow["sort_order"])

            return compute_run_summary_from_rows(
                job_id,
                rows,
                case_order=case_order,
                runs_requested=runs_requested,
                target_ids=target_ids or None,
            )

    def get_suite_summary(
        self,
        suite_id: str,
        *,
        env: EnvName | str | None = None,
        job_id: str | None = None,
    ) -> dict[str, Any]:
        with self._connect() as conn:
            arch_row = conn.execute(
                "SELECT COUNT(*) AS cnt FROM eval_cases WHERE suite_id = ? AND archived_at IS NOT NULL",
                (suite_id,),
            ).fetchone()
            archived_cases = int(arch_row["cnt"] or 0) if arch_row else 0

        if job_id:
            summary = self.compute_run_summary(job_id, suite_id=suite_id)
            summary["archived_cases"] = archived_cases
            return summary

        with self._connect() as conn:
            target_env = self._resolve_target_env_locked(conn, suite_id, env)
            agg = conn.execute(
                """
                SELECT
                    COUNT(*) AS total_cases,
                    SUM(CASE WHEN COALESCE(r.status, '') IN ('PASS','PARTIAL','FAIL') THEN 1 ELSE 0 END) AS evaluated_cases,
                    SUM(CASE WHEN r.status = 'PASS' THEN 1 ELSE 0 END) AS pass_count,
                    SUM(CASE WHEN r.status = 'PARTIAL' THEN 1 ELSE 0 END) AS partial_count,
                    SUM(CASE WHEN r.status = 'FAIL' THEN 1 ELSE 0 END) AS fail_count,
                    COALESCE(SUM(CASE WHEN COALESCE(r.status, '') IN ('PASS','PARTIAL','FAIL') THEN r.score ELSE 0.0 END), 0.0) AS total_score,
                    MAX(r.updated_at) AS updated_at
                FROM eval_cases c
                LEFT JOIN eval_latest_results r
                    ON r.suite_id = c.suite_id AND r.env = ? AND r.case_id = c.case_id
                WHERE c.suite_id = ? AND c.archived_at IS NULL
                """,
                (target_env, suite_id),
            ).fetchone()
            fail_rows = conn.execute(
                """
                SELECT c.case_id
                FROM eval_cases c
                JOIN eval_latest_results r
                    ON r.suite_id = c.suite_id AND r.env = ? AND r.case_id = c.case_id
                WHERE c.suite_id = ? AND c.archived_at IS NULL AND r.status IN ('FAIL', 'PARTIAL')
                ORDER BY c.sort_order ASC, c.case_id ASC
                """,
                (target_env, suite_id),
            ).fetchall()

            # Check if latest cases come from a multi-run job to surface stability metrics in Latest view too
            latest_run_row = conn.execute(
                """
                SELECT job_id, runs_requested, summary_json
                FROM eval_runs
                WHERE suite_id = ? AND env = ? AND status IN ('completed', 'failed', 'cancelled')
                ORDER BY started_at DESC
                LIMIT 1
                """,
                (suite_id, target_env),
            ).fetchone()

            total_cases = int(agg["total_cases"] or 0) if agg else 0
            evaluated = int(agg["evaluated_cases"] or 0) if agg else 0
            pass_cnt = int(agg["pass_count"] or 0) if agg else 0
            partial_cnt = int(agg["partial_count"] or 0) if agg else 0
            fail_cnt = int(agg["fail_count"] or 0) if agg else 0
            total_score = round(float(agg["total_score"] or 0.0), 2) if agg else 0.0
            score_pct = round((total_score / evaluated) * 100.0, 1) if evaluated else 0.0

            runs_requested = 1
            mean_score_pct = score_pct
            stddev_score_pct = 0.0
            flaky_count = 0
            pass_at_k_count = pass_cnt
            pass_at_k_pct = round((pass_cnt / evaluated) * 100.0, 1) if evaluated else 0.0
            pass_all_k_count = pass_cnt
            pass_all_k_pct = pass_at_k_pct
            per_run: list[dict[str, Any]] = []
            latest_job_id: str | None = None

            if latest_run_row and int(latest_run_row["runs_requested"] or 1) > 1:
                latest_job_id = str(latest_run_row["job_id"])
                latest_sum = self._safe_json_obj(latest_run_row["summary_json"])
                runs_requested = int(latest_run_row["runs_requested"] or 1)
                if latest_sum:
                    mean_score_pct = float(latest_sum.get("mean_score_pct", score_pct))
                    stddev_score_pct = float(latest_sum.get("stddev_score_pct", 0.0))
                    flaky_count = int(latest_sum.get("flaky_count", 0))
                    pass_at_k_count = int(latest_sum.get("pass_at_k_count", pass_cnt))
                    pass_at_k_pct = float(latest_sum.get("pass_at_k_pct", pass_at_k_pct))
                    pass_all_k_count = int(latest_sum.get("pass_all_k_count", pass_cnt))
                    pass_all_k_pct = float(latest_sum.get("pass_all_k_pct", pass_all_k_pct))
                    per_run = list(latest_sum.get("per_run") or [])

            return {
                "env": target_env,
                "job_id": latest_job_id,
                "total_cases": total_cases,
                "archived_cases": archived_cases,
                "evaluated_cases": evaluated,
                "pass_count": pass_cnt,
                "partial_count": partial_cnt,
                "fail_count": fail_cnt,
                "flaky_count": flaky_count,
                "total_score": total_score,
                "score_pct": score_pct,
                "mean_score_pct": mean_score_pct,
                "stddev_score_pct": stddev_score_pct,
                "pass_at_k_count": pass_at_k_count,
                "pass_at_k_pct": pass_at_k_pct,
                "pass_all_k_count": pass_all_k_count,
                "pass_all_k_pct": pass_all_k_pct,
                "runs_requested": runs_requested,
                "per_run": per_run,
                "failing_ids": [r["case_id"] for r in fail_rows],
                "updated_at": agg["updated_at"] if agg else None,
            }

    def query_cases(
        self,
        suite_id: str,
        *,
        env: EnvName | str | None = None,
        status: str = "ALL",
        turn_filter: str = "ALL",
        search: str = "",
        sort_by: str = "ORDER",
        archived: str = "active",
        limit: int = 200,
        offset: int = 0,
        include_details: bool = False,
        job_id: str | None = None,
    ) -> dict[str, Any]:
        if job_id:
            return self._query_cases_for_job(
                suite_id,
                job_id=job_id,
                status=status,
                turn_filter=turn_filter,
                search=search,
                sort_by=sort_by,
                limit=limit,
                offset=offset,
                include_details=include_details,
            )

        arch_mode = (archived or "active").strip().lower()
        if arch_mode not in ("active", "archived", "all"):
            raise ValueError(
                f"Unsupported archived filter '{archived}'. Expected active, archived, or all."
            )

        where_parts = ["c.suite_id = ?"]
        params: list[Any] = [suite_id]
        if arch_mode == "active":
            where_parts.append("c.archived_at IS NULL")
        elif arch_mode == "archived":
            where_parts.append("c.archived_at IS NOT NULL")

        raw_tokens = [tok.strip().upper() for tok in (status or "ALL").split(",") if tok.strip()]
        if raw_tokens and "ALL" not in raw_tokens:
            valid_tokens: list[str] = []
            for tok in raw_tokens:
                if tok in ("PASS", "PARTIAL", "FAIL", "PENDING") and tok not in valid_tokens:
                    valid_tokens.append(tok)
            if valid_tokens and len(valid_tokens) < 4:
                status_clauses: list[str] = []
                eval_statuses = [tok for tok in valid_tokens if tok in ("PASS", "PARTIAL", "FAIL")]
                if eval_statuses:
                    placeholders = ", ".join("?" for _ in eval_statuses)
                    status_clauses.append(f"r.status IN ({placeholders})")
                    params.extend(eval_statuses)
                if "PENDING" in valid_tokens:
                    status_clauses.append("(r.status IS NULL OR r.status NOT IN ('PASS','PARTIAL','FAIL'))")
                if status_clauses:
                    where_parts.append("(" + " OR ".join(status_clauses) + ")")

        tf_upper = (turn_filter or "ALL").upper()
        if tf_upper == "MULTI":
            where_parts.append("c.turn_count > 1")
        elif tf_upper == "SINGLE":
            where_parts.append("c.turn_count = 1")

        if search.strip():
            q = f"%{search.strip().lower()}%"
            where_parts.append(
                "(LOWER(c.case_id) LIKE ? OR LOWER(c.first_question) LIKE ? "
                "OR LOWER(COALESCE(r.notes, '')) LIKE ? OR LOWER(c.turns_json) LIKE ? "
                "OR LOWER(COALESCE(r.result_json, '')) LIKE ?)"
            )
            params.extend([q, q, q, q, q])

        where_sql = " AND ".join(where_parts)
        order_sql = "c.sort_order ASC, c.case_id ASC"
        if (sort_by or "").upper() == "STATUS":
            order_sql = (
                "CASE COALESCE(r.status, 'PENDING') "
                "WHEN 'FAIL' THEN 0 WHEN 'PARTIAL' THEN 1 WHEN 'PENDING' THEN 2 WHEN 'PASS' THEN 3 ELSE 4 END ASC, "
                "c.sort_order ASC, c.case_id ASC"
            )
        elif (sort_by or "").upper() == "ID":
            order_sql = "c.case_id ASC"

        with self._connect() as conn:
            target_env = self._resolve_target_env_locked(conn, suite_id, env)
            total_row = conn.execute(
                f"""
                SELECT COUNT(*) AS cnt
                FROM eval_cases c
                LEFT JOIN eval_latest_results r
                    ON r.suite_id = c.suite_id AND r.env = ? AND r.case_id = c.case_id
                WHERE {where_sql}
                """,
                tuple([target_env, *params]),
            ).fetchone()
            total = int(total_row["cnt"]) if total_row else 0

            select_cols = (
                "c.case_id, c.sort_order, c.first_question, c.turn_count, c.tags_json, "
                "c.turns_json, c.updated_at AS case_updated_at, c.archived_at, "
                "r.status, r.score, r.notes, r.updated_at, r.job_id, r.result_json, "
                "er.name AS run_name, er.run_number AS run_number"
            )

            rows = conn.execute(
                f"""
                SELECT {select_cols}
                FROM eval_cases c
                LEFT JOIN eval_latest_results r
                    ON r.suite_id = c.suite_id AND r.env = ? AND r.case_id = c.case_id
                LEFT JOIN eval_runs er
                    ON er.job_id = r.job_id
                WHERE {where_sql}
                ORDER BY {order_sql}
                LIMIT ? OFFSET ?
                """,
                tuple([target_env, *params, max(1, min(limit, 1000)), max(0, offset)]),
            ).fetchall()

            # Batch fetch iteration stability metrics if any latest rows came from multi-run jobs
            job_ids = {str(r["job_id"]) for r in rows if r["job_id"]}
            iter_stats: dict[tuple[str, str], dict[str, Any]] = {}
            if job_ids:
                placeholders = ", ".join("?" for _ in job_ids)
                iter_rows = conn.execute(
                    f"""
                    SELECT job_id, case_id, run_index, status, score, notes, updated_at
                    FROM eval_run_results
                    WHERE job_id IN ({placeholders})
                    ORDER BY run_index ASC
                    """,
                    tuple(sorted(job_ids)),
                ).fetchall()
                grouped: dict[tuple[str, str], list[sqlite3.Row]] = {}
                for ir in iter_rows:
                    grouped.setdefault((str(ir["job_id"]), str(ir["case_id"])), []).append(ir)
                for key, grp in grouped.items():
                    if len(grp) > 1:
                        iter_stats[key] = self._aggregate_case_iterations(grp)

            items: list[dict[str, Any]] = []
            for row in rows:
                st = str(row["status"] or "PENDING").upper()
                if st not in _EVALUATED_STATUSES:
                    st = "PENDING"
                case_turns_list = self._safe_json_list(row["turns_json"])
                res_obj = self._safe_json_obj(row["result_json"]) if row["result_json"] else None
                merged_turns = self._merge_case_and_result_turns(
                    case_turns_list,
                    res_obj,
                    prefer_result_snapshot=False,
                    case_updated_at=row["case_updated_at"],
                    eval_updated_at=row["updated_at"],
                )
                raw_run_num = int(row["run_number"] or 0) if row["run_number"] is not None else 0
                raw_run_name = str(row["run_name"] or "").strip() if row["run_name"] is not None else ""
                resolved_run_name = (
                    raw_run_name
                    or (f"Run {raw_run_num}" if raw_run_num > 0 else None)
                )
                entry: dict[str, Any] = {
                    "id": row["case_id"],
                    "sort_order": int(row["sort_order"]),
                    "first_question": row["first_question"],
                    "turn_count": int(row["turn_count"]),
                    "tags": self._safe_json_list(row["tags_json"]),
                    "status": st,
                    "score": float(row["score"]) if (row["score"] is not None and st in _EVALUATED_STATUSES) else None,
                    "notes": row["notes"] or "",
                    "updated_at": row["updated_at"],
                    "case_updated_at": row["case_updated_at"],
                    "eval_updated_at": row["updated_at"],
                    "archived": row["archived_at"] is not None,
                    "archived_at": row["archived_at"],
                    "has_edited_expectations": any(
                        bool(t.get("expectation_edited")) for t in merged_turns
                    ),
                    "job_id": row["job_id"],
                    "run_name": resolved_run_name,
                    "run_number": raw_run_num if raw_run_num > 0 else None,
                }
                multi = iter_stats.get((str(row["job_id"] or ""), str(row["case_id"])))
                if multi:
                    entry.update(
                        {
                            "runs_count": multi["runs_count"],
                            "run_pass_count": multi["run_pass_count"],
                            "run_partial_count": multi["run_partial_count"],
                            "run_fail_count": multi["run_fail_count"],
                            "mean_score": multi["mean_score"],
                            "stddev_score": multi["stddev_score"],
                            "is_flaky": multi["is_flaky"],
                        }
                    )
                if include_details:
                    entry["turns"] = merged_turns
                items.append(entry)

            return {
                "cases": items,
                "total": total,
                "limit": limit,
                "offset": offset,
                "has_more": (offset + len(items)) < total,
            }

    def _query_cases_for_job(
        self,
        suite_id: str,
        *,
        job_id: str,
        status: str = "ALL",
        turn_filter: str = "ALL",
        search: str = "",
        sort_by: str = "ORDER",
        limit: int = 200,
        offset: int = 0,
        include_details: bool = False,
    ) -> dict[str, Any]:
        with self._connect() as conn:
            run_row = conn.execute(
                "SELECT case_ids_filter, name, run_number FROM eval_runs WHERE job_id = ? AND suite_id = ?",
                (job_id, suite_id),
            ).fetchone()
            if not run_row:
                raise KeyError(f"Eval run '{job_id}' not found in suite '{suite_id}'.")
            run_num = int(run_row["run_number"] or 0)
            run_name = str(run_row["name"] or "").strip() or (f"Run {run_num}" if run_num > 0 else None)

            case_rows = conn.execute(
                """
                SELECT case_id, sort_order, first_question, turn_count, tags_json, turns_json, updated_at, archived_at
                FROM eval_cases
                WHERE suite_id = ?
                ORDER BY sort_order ASC, case_id ASC
                """,
                (suite_id,),
            ).fetchall()

            run_res_rows = conn.execute(
                """
                SELECT run_index, case_id, status, score, notes, result_json, updated_at
                FROM eval_run_results
                WHERE job_id = ?
                ORDER BY run_index ASC
                """,
                (job_id,),
            ).fetchall()

            by_case: dict[str, list[sqlite3.Row]] = {}
            for rr in run_res_rows:
                by_case.setdefault(str(rr["case_id"]), []).append(rr)
            by_case_lower: dict[str, list[sqlite3.Row]] = {}
            for rr in run_res_rows:
                by_case_lower.setdefault(str(rr["case_id"]).lower(), []).append(rr)

            seen_lower = {str(cr["case_id"]).lower() for cr in case_rows}
            orphan_cids = sorted(
                cid for cid in by_case.keys() if cid.lower() not in seen_lower
            )

            target_ids = parse_case_ids_filter(run_row["case_ids_filter"])
            allowed_statuses: set[str] | None = None
            raw_tokens = [tok.strip().upper() for tok in (status or "ALL").split(",") if tok.strip()]
            if raw_tokens and "ALL" not in raw_tokens:
                valid = {tok for tok in raw_tokens if tok in ("PASS", "PARTIAL", "FAIL", "PENDING")}
                if valid and len(valid) < 4:
                    allowed_statuses = valid

            tf_upper = (turn_filter or "ALL").upper()
            q = search.strip().lower()

            candidates: list[tuple[str, sqlite3.Row | None, list[sqlite3.Row], int]] = []
            for crow in case_rows:
                cid = str(crow["case_id"])
                iters = by_case.get(cid) or by_case_lower.get(cid.lower(), [])
                candidates.append((cid, crow, iters, int(crow["sort_order"])))
            for o_idx, ocid in enumerate(orphan_cids):
                candidates.append((ocid, None, by_case.get(ocid, []), 1_000_000_000 + o_idx))

            matched: list[dict[str, Any]] = []
            for cid, crow, iters, eff_sort in candidates:
                if not iters:
                    if crow is None:
                        continue
                    if target_ids:
                        if cid not in target_ids:
                            continue
                    elif crow["archived_at"] is not None:
                        continue

                if crow is not None:
                    first_question = str(crow["first_question"] or "")
                    turn_count = int(crow["turn_count"])
                    tags_list = self._safe_json_list(crow["tags_json"])
                    turns_json_str = str(crow["turns_json"] or "")
                    case_turns_list = self._safe_json_list(crow["turns_json"])
                    fallback_updated_at = crow["updated_at"]
                    is_archived = crow["archived_at"] is not None
                    archived_at_val = crow["archived_at"]
                else:
                    snap_obj = self._safe_json_obj(iters[-1]["result_json"]) if iters else {}
                    snap_turns = snap_obj.get("turns") if isinstance(snap_obj.get("turns"), list) else []
                    first_snap_q = (
                        str(snap_turns[0].get("question") or "")
                        if snap_turns and isinstance(snap_turns[0], dict)
                        else ""
                    )
                    first_question = first_snap_q
                    turn_count = len(snap_turns)
                    tags_list = []
                    turns_json_str = ""
                    case_turns_list = []
                    fallback_updated_at = iters[-1]["updated_at"] if iters else None
                    is_archived = True
                    archived_at_val = None

                if tf_upper == "MULTI" and turn_count <= 1:
                    continue
                if tf_upper == "SINGLE" and turn_count != 1:
                    continue

                if iters:
                    agg = self._aggregate_case_iterations(iters)
                    st = agg["status"]
                    score = agg["score"]
                    notes = agg["notes"]
                    updated_at = agg["updated_at"]
                    first_res_json = iters[-1]["result_json"]
                else:
                    agg = None
                    st = "PENDING"
                    score = None
                    notes = ""
                    updated_at = fallback_updated_at
                    first_res_json = None

                if allowed_statuses is not None and st not in allowed_statuses:
                    continue

                if q:
                    haystack = " ".join(
                        [
                            cid.lower(),
                            first_question.lower(),
                            notes.lower(),
                            turns_json_str.lower(),
                            " ".join(str(ir["result_json"] or "").lower() for ir in iters),
                        ]
                    )
                    if q not in haystack:
                        continue

                entry: dict[str, Any] = {
                    "id": cid,
                    "sort_order": eff_sort,
                    "first_question": first_question,
                    "turn_count": turn_count,
                    "tags": tags_list,
                    "status": st,
                    "score": score,
                    "notes": notes,
                    "updated_at": updated_at,
                    "archived": is_archived,
                    "archived_at": archived_at_val,
                    "job_id": job_id,
                    "run_name": run_name,
                    "run_number": run_num if run_num > 0 else None,
                    "has_edited_expectations": False,
                }
                if agg and agg["runs_count"] > 1:
                    entry.update(
                        {
                            "runs_count": agg["runs_count"],
                            "run_pass_count": agg["run_pass_count"],
                            "run_partial_count": agg["run_partial_count"],
                            "run_fail_count": agg["run_fail_count"],
                            "mean_score": agg["mean_score"],
                            "stddev_score": agg["stddev_score"],
                            "is_flaky": agg["is_flaky"],
                        }
                    )
                if include_details:
                    entry["turns"] = self._merge_case_and_result_turns(
                        case_turns_list,
                        self._safe_json_obj(first_res_json) if first_res_json else None,
                        prefer_result_snapshot=True,
                    )
                matched.append(entry)

            sb = (sort_by or "ORDER").upper()
            if sb == "STATUS":
                rank = {"FAIL": 0, "PARTIAL": 1, "PENDING": 2, "PASS": 3}
                matched.sort(key=lambda e: (rank.get(e["status"], 4), e["sort_order"], e["id"]))
            elif sb == "ID":
                matched.sort(key=lambda e: e["id"])

            total = len(matched)
            clamped_limit = max(1, min(limit, 1000))
            clamped_offset = max(0, offset)
            page = matched[clamped_offset : clamped_offset + clamped_limit]
            return {
                "cases": page,
                "total": total,
                "limit": limit,
                "offset": offset,
                "has_more": (clamped_offset + len(page)) < total,
            }

    def get_case_detail(
        self,
        suite_id: str,
        case_id: str,
        *,
        env: EnvName | str | None = None,
        job_id: str | None = None,
    ) -> dict[str, Any]:
        clean_cid = case_id.strip()
        with self._connect() as conn:
            if job_id:
                case_row = conn.execute(
                    """
                    SELECT case_id, sort_order, first_question, turn_count, turns_json, tags_json, updated_at, archived_at
                    FROM eval_cases
                    WHERE suite_id = ? AND LOWER(case_id) = LOWER(?)
                    """,
                    (suite_id, clean_cid),
                ).fetchone()

                lookup_cid = str(case_row["case_id"]) if case_row else clean_cid
                iter_rows = conn.execute(
                    """
                    SELECT case_id, run_index, status, score, notes, result_json, updated_at
                    FROM eval_run_results
                    WHERE job_id = ? AND suite_id = ? AND LOWER(case_id) = LOWER(?)
                    ORDER BY run_index ASC
                    """,
                    (job_id, suite_id, lookup_cid),
                ).fetchall()

                if not case_row and not iter_rows:
                    raise KeyError(
                        f"Eval case '{case_id}' not found in suite '{suite_id}' or run '{job_id}'."
                    )

                if case_row:
                    canonical_cid = str(case_row["case_id"])
                    case_turns = self._safe_json_list(case_row["turns_json"])
                    sort_order = int(case_row["sort_order"])
                    tags_list = self._safe_json_list(case_row["tags_json"])
                    case_updated_at = case_row["updated_at"]
                    fallback_turn_count = int(case_row["turn_count"])
                    is_archived = case_row["archived_at"] is not None
                    archived_at_val = case_row["archived_at"]
                else:
                    canonical_cid = str(iter_rows[0]["case_id"])
                    case_turns = []
                    sort_order = 1_000_000_000
                    tags_list = []
                    case_updated_at = None
                    fallback_turn_count = 0
                    is_archived = True
                    archived_at_val = None

                iterations = self._build_iteration_payloads(
                    case_turns,
                    iter_rows,
                    prefer_result_snapshot=True,
                )
                if iter_rows:
                    agg = self._aggregate_case_iterations(iter_rows)
                    eval_review = {
                        "status": agg["status"],
                        "score": float(agg["mean_score"] or 0.0),
                        "notes": agg["notes"],
                    }
                    primary_turns = (
                        iterations[0]["turns"]
                        if iterations
                        else self._merge_case_and_result_turns(
                            case_turns, None, prefer_result_snapshot=True
                        )
                    )
                    updated_at = agg["updated_at"] or case_updated_at
                    eval_updated_at = agg["updated_at"]
                else:
                    agg = None
                    eval_review = {"status": "PENDING", "score": 0.0, "notes": ""}
                    primary_turns = self._merge_case_and_result_turns(
                        case_turns, None, prefer_result_snapshot=True
                    )
                    updated_at = case_updated_at
                    eval_updated_at = None

                run_meta_row = conn.execute(
                    "SELECT env, name, run_number FROM eval_runs WHERE job_id = ? AND suite_id = ?",
                    (job_id, suite_id),
                ).fetchone()
                run_num = int(run_meta_row["run_number"] or 0) if run_meta_row else 0
                run_name = (
                    (str(run_meta_row["name"] or "").strip() or (f"Run {run_num}" if run_num > 0 else None))
                    if run_meta_row
                    else None
                )
                run_env = str(run_meta_row["env"]) if run_meta_row and run_meta_row["env"] else self._resolve_target_env_locked(conn, suite_id, env)

                out: dict[str, Any] = {
                    "id": canonical_cid,
                    "suite_id": suite_id,
                    "env": run_env,
                    "sort_order": sort_order,
                    "turn_count": len(primary_turns) or fallback_turn_count,
                    "tags": tags_list,
                    "eval_review": eval_review,
                    "turns": primary_turns,
                    "iterations": iterations,
                    "job_id": job_id,
                    "run_name": run_name,
                    "run_number": run_num if run_num > 0 else None,
                    "updated_at": updated_at,
                    "case_updated_at": case_updated_at,
                    "eval_updated_at": eval_updated_at,
                    "archived": is_archived,
                    "archived_at": archived_at_val,
                    "has_edited_expectations": False,
                }
                if agg:
                    out.update(
                        {
                            "runs_count": agg["runs_count"],
                            "run_pass_count": agg["run_pass_count"],
                            "run_partial_count": agg["run_partial_count"],
                            "run_fail_count": agg["run_fail_count"],
                            "mean_score": agg["mean_score"],
                            "stddev_score": agg["stddev_score"],
                            "is_flaky": agg["is_flaky"],
                        }
                    )
                return out

            target_env = self._resolve_target_env_locked(conn, suite_id, env)
            row = conn.execute(
                """
                SELECT c.case_id, c.sort_order, c.first_question, c.turn_count,
                       c.turns_json, c.tags_json, c.updated_at AS case_updated_at, c.archived_at,
                       r.job_id, r.status, r.score, r.notes, r.result_json, r.updated_at AS eval_updated_at,
                       er.name AS run_name, er.run_number AS run_number
                FROM eval_cases c
                LEFT JOIN eval_latest_results r
                    ON r.suite_id = c.suite_id AND r.env = ? AND r.case_id = c.case_id
                LEFT JOIN eval_runs er
                    ON er.job_id = r.job_id
                WHERE c.suite_id = ? AND LOWER(c.case_id) = LOWER(?)
                """,
                (target_env, suite_id, clean_cid),
            ).fetchone()
            if not row:
                raise KeyError(f"Eval case '{case_id}' not found in suite '{suite_id}'.")

            case_turns = self._safe_json_list(row["turns_json"])
            res_obj = self._safe_json_obj(row["result_json"]) if row["result_json"] else None
            merged_turns = self._merge_case_and_result_turns(
                case_turns,
                res_obj,
                prefer_result_snapshot=False,
                case_updated_at=row["case_updated_at"],
                eval_updated_at=row["eval_updated_at"],
            )
            st = str(row["status"] or "PENDING").upper()
            if st not in _EVALUATED_STATUSES:
                st = "PENDING"

            iterations: list[dict[str, Any]] = []
            agg_multi: dict[str, Any] | None = None
            if row["job_id"]:
                iter_rows = conn.execute(
                    """
                    SELECT run_index, status, score, notes, result_json, updated_at
                    FROM eval_run_results
                    WHERE job_id = ? AND LOWER(case_id) = LOWER(?)
                    ORDER BY run_index ASC
                    """,
                    (row["job_id"], row["case_id"]),
                ).fetchall()
                if iter_rows:
                    iterations = self._build_iteration_payloads(
                        case_turns,
                        iter_rows,
                        prefer_result_snapshot=False,
                        case_updated_at=row["case_updated_at"],
                    )
                    agg_multi = self._aggregate_case_iterations(iter_rows)

            eval_rev = {
                "status": agg_multi["status"] if (agg_multi and agg_multi["runs_count"] > 1) else st,
                "score": float(agg_multi["mean_score"] or 0.0)
                if (agg_multi and agg_multi["runs_count"] > 1)
                else (float(row["score"]) if row["score"] is not None else 0.0),
                "notes": agg_multi["notes"]
                if (agg_multi and agg_multi["runs_count"] > 1)
                else (row["notes"] or ""),
            }
            raw_run_num = int(row["run_number"] or 0) if row["run_number"] is not None else 0
            raw_run_name = str(row["run_name"] or "").strip() if row["run_name"] is not None else ""
            resolved_run_name = (
                raw_run_name
                or (f"Run {raw_run_num}" if raw_run_num > 0 else None)
            )
            out = {
                "id": row["case_id"],
                "suite_id": suite_id,
                "env": target_env,
                "sort_order": int(row["sort_order"]),
                "turn_count": int(row["turn_count"]),
                "tags": self._safe_json_list(row["tags_json"]),
                "eval_review": eval_rev,
                "turns": merged_turns,
                "iterations": iterations,
                "job_id": row["job_id"],
                "run_name": resolved_run_name,
                "run_number": raw_run_num if raw_run_num > 0 else None,
                "updated_at": row["eval_updated_at"] or row["case_updated_at"],
                "case_updated_at": row["case_updated_at"],
                "eval_updated_at": row["eval_updated_at"],
                "archived": row["archived_at"] is not None,
                "archived_at": row["archived_at"],
                "has_edited_expectations": any(
                    bool(t.get("expectation_edited")) for t in merged_turns
                ),
            }
            if agg_multi:
                out.update(
                    {
                        "runs_count": agg_multi["runs_count"],
                        "run_pass_count": agg_multi["run_pass_count"],
                        "run_partial_count": agg_multi["run_partial_count"],
                        "run_fail_count": agg_multi["run_fail_count"],
                        "mean_score": agg_multi["mean_score"],
                        "stddev_score": agg_multi["stddev_score"],
                        "is_flaky": agg_multi["is_flaky"],
                    }
                )
            return out

    def _build_iteration_payloads(
        self,
        case_turns: list[dict[str, Any]],
        iter_rows: list[sqlite3.Row],
        *,
        prefer_result_snapshot: bool = False,
        case_updated_at: float | None = None,
    ) -> list[dict[str, Any]]:
        payloads: list[dict[str, Any]] = []
        for ir in iter_rows:
            r_obj = self._safe_json_obj(ir["result_json"]) if ir["result_json"] else None
            ist = str(ir["status"] or "PENDING").upper()
            if ist not in _EVALUATED_STATUSES:
                ist = "PENDING"
            payloads.append(
                {
                    "run_index": int(ir["run_index"]),
                    "eval_review": {
                        "status": ist,
                        "score": float(ir["score"]) if ir["score"] is not None else 0.0,
                        "notes": ir["notes"] or "",
                    },
                    "turns": self._merge_case_and_result_turns(
                        case_turns,
                        r_obj,
                        prefer_result_snapshot=prefer_result_snapshot,
                        case_updated_at=case_updated_at,
                        eval_updated_at=ir["updated_at"],
                    ),
                    "updated_at": ir["updated_at"],
                }
            )
        return payloads

    def get_case_history(
        self,
        suite_id: str,
        case_id: str,
        *,
        env: EnvName | str | None = None,
        limit: int = 50,
    ) -> list[dict[str, Any]]:
        """Return chronological per-run history summary for a single eval case."""
        clean_cid = case_id.strip()
        if not clean_cid:
            raise KeyError("Eval case ID is required.")
        max_runs = max(1, min(int(limit), 200))
        with self._connect() as conn:
            case_row = conn.execute(
                """
                SELECT case_id
                FROM eval_cases
                WHERE suite_id = ? AND LOWER(case_id) = LOWER(?)
                """,
                (suite_id, clean_cid),
            ).fetchone()
            if case_row:
                canonical_cid = str(case_row["case_id"])
            else:
                hist_case_row = conn.execute(
                    """
                    SELECT case_id
                    FROM eval_run_results
                    WHERE suite_id = ? AND LOWER(case_id) = LOWER(?)
                    ORDER BY updated_at DESC
                    LIMIT 1
                    """,
                    (suite_id, clean_cid),
                ).fetchone()
                if not hist_case_row:
                    raise KeyError(f"Eval case '{case_id}' not found in suite '{suite_id}'.")
                canonical_cid = str(hist_case_row["case_id"])

            hist_where = "rr.suite_id = ? AND LOWER(rr.case_id) = LOWER(?)"
            hist_params: list[Any] = [suite_id, canonical_cid]
            if env and str(env).strip():
                hist_where += " AND r.env = ?"
                hist_params.append(str(env).strip().lower())

            rows = conn.execute(
                f"""
                SELECT
                    r.job_id, r.env, r.name AS run_name, r.run_number, r.status AS run_status, r.runs_requested, r.git_sha,
                    r.pinned, r.started_at, r.finished_at,
                    rr.run_index, rr.status, rr.score, rr.notes, rr.updated_at
                FROM eval_run_results rr
                JOIN eval_runs r ON r.job_id = rr.job_id
                WHERE {hist_where}
                ORDER BY r.started_at DESC, rr.run_index ASC
                """,
                tuple(hist_params),
            ).fetchall()

        grouped: dict[str, list[sqlite3.Row]] = {}
        run_meta: dict[str, sqlite3.Row] = {}
        ordered_job_ids: list[str] = []
        for row in rows:
            jid = str(row["job_id"])
            if jid not in grouped:
                if len(ordered_job_ids) >= max_runs:
                    continue
                ordered_job_ids.append(jid)
                grouped[jid] = []
                run_meta[jid] = row
            grouped[jid].append(row)

        history: list[dict[str, Any]] = []
        for jid in ordered_job_ids:
            meta = run_meta[jid]
            agg = self._aggregate_case_iterations(grouped[jid])
            r_num = int(meta["run_number"] or 0)
            r_name = str(meta["run_name"] or "").strip() or (
                f"Run {r_num}" if r_num > 0 else "Test Run"
            )
            history.append(
                {
                    "job_id": jid,
                    "env": meta["env"],
                    "run_name": r_name,
                    "run_number": r_num if r_num > 0 else None,
                    "case_id": canonical_cid,
                    "run_status": meta["run_status"],
                    "runs_requested": int(meta["runs_requested"] or 1),
                    "git_sha": meta["git_sha"] or "",
                    "pinned": bool(meta["pinned"]),
                    "started_at": meta["started_at"],
                    "finished_at": meta["finished_at"],
                    "status": agg["status"],
                    "score": agg["score"],
                    "mean_score": agg["mean_score"],
                    "stddev_score": agg["stddev_score"],
                    "notes": agg["notes"],
                    "runs_count": agg["runs_count"],
                    "evaluated_runs": agg["evaluated_runs"],
                    "run_pass_count": agg["run_pass_count"],
                    "run_partial_count": agg["run_partial_count"],
                    "run_fail_count": agg["run_fail_count"],
                    "updated_at": agg["updated_at"],
                }
            )
        return history

    def list_full_results_for_export(
        self,
        suite_id: str,
        *,
        env: EnvName | str | None = None,
        job_id: str | None = None,
        run_index: int | None = None,
        all_iterations: bool = False,
        case_id: str | None = None,
    ) -> list[dict[str, Any]]:
        clean_case = case_id.strip() if case_id and case_id.strip() else None
        with self._connect() as conn:
            if job_id:
                run_row = conn.execute(
                    "SELECT case_ids_filter FROM eval_runs WHERE job_id = ? AND suite_id = ?",
                    (job_id, suite_id),
                ).fetchone()
                if not run_row:
                    raise KeyError(f"Eval run '{job_id}' not found in suite '{suite_id}'.")

                if all_iterations and run_index is None:
                    where_sql = "rr.job_id = ?"
                    params: list[Any] = [job_id]
                    if clean_case:
                        where_sql += " AND LOWER(rr.case_id) = LOWER(?)"
                        params.append(clean_case)
                    rows = conn.execute(
                        f"""
                        SELECT rr.case_id, COALESCE(c.turns_json, '[]') AS turns_json,
                               rr.run_index, rr.status, rr.score, rr.notes, rr.result_json
                        FROM eval_run_results rr
                        LEFT JOIN eval_cases c
                            ON c.suite_id = rr.suite_id AND c.case_id = rr.case_id
                        WHERE {where_sql}
                        ORDER BY COALESCE(c.sort_order, 1000000000) ASC, rr.case_id ASC, rr.run_index ASC
                        """,
                        tuple(params),
                    ).fetchall()
                    out: list[dict[str, Any]] = []
                    for row in rows:
                        case_turns = self._safe_json_list(row["turns_json"])
                        res_obj = self._safe_json_obj(row["result_json"]) if row["result_json"] else None
                        merged_turns = self._merge_case_and_result_turns(
                            case_turns, res_obj, prefer_result_snapshot=True
                        )
                        st = str(row["status"] or "PENDING").upper()
                        rev = {
                            "status": st,
                            "score": float(row["score"]) if row["score"] is not None else 0.0,
                            "notes": row["notes"] or "",
                        }
                        out.append(
                            {
                                "id": row["case_id"],
                                "run_index": int(row["run_index"]),
                                "eval_review": rev,
                                "turns": merged_turns,
                            }
                        )
                    return out

                target_run_idx = run_index if run_index is not None else 1
                target_ids = parse_case_ids_filter(run_row["case_ids_filter"])
                case_rows = conn.execute(
                    """
                    SELECT case_id, turns_json, archived_at
                    FROM eval_cases
                    WHERE suite_id = ?
                    ORDER BY sort_order ASC, case_id ASC
                    """,
                    (suite_id,),
                ).fetchall()
                rr_rows = conn.execute(
                    """
                    SELECT case_id, status, score, notes, result_json
                    FROM eval_run_results
                    WHERE job_id = ? AND suite_id = ? AND run_index = ?
                    ORDER BY case_id ASC
                    """,
                    (job_id, suite_id, target_run_idx),
                ).fetchall()

                rr_by_lower = {str(r["case_id"]).lower(): r for r in rr_rows}
                seen_lower: set[str] = set()
                export_pairs: list[tuple[str, str, sqlite3.Row | None]] = []

                for crow in case_rows:
                    cid = str(crow["case_id"])
                    low = cid.lower()
                    seen_lower.add(low)
                    rr = rr_by_lower.get(low)
                    if clean_case and low != clean_case.lower():
                        continue
                    if rr is None:
                        if target_ids:
                            if cid not in target_ids:
                                continue
                        elif crow["archived_at"] is not None:
                            continue
                    export_pairs.append((cid, str(crow["turns_json"] or "[]"), rr))

                for rrow in rr_rows:
                    cid = str(rrow["case_id"])
                    low = cid.lower()
                    if low in seen_lower:
                        continue
                    if clean_case and low != clean_case.lower():
                        continue
                    export_pairs.append((cid, "[]", rrow))

                out = []
                for cid, turns_json_str, rr in export_pairs:
                    case_turns = self._safe_json_list(turns_json_str)
                    res_obj = self._safe_json_obj(rr["result_json"]) if (rr and rr["result_json"]) else None
                    merged_turns = self._merge_case_and_result_turns(
                        case_turns, res_obj, prefer_result_snapshot=True
                    )
                    st = str(rr["status"] if rr else "PENDING").upper()
                    rev = {
                        "status": st,
                        "score": float(rr["score"]) if (rr and rr["score"] is not None) else 0.0,
                        "notes": (rr["notes"] or "") if rr else "",
                    }
                    out.append(
                        {
                            "id": cid,
                            "eval_review": rev,
                            "turns": merged_turns,
                        }
                    )
                return out
            else:
                target_env = self._resolve_target_env_locked(conn, suite_id, env)
                where_sql = "c.suite_id = ? AND c.archived_at IS NULL"
                params = [suite_id]
                if clean_case:
                    where_sql += " AND LOWER(c.case_id) = LOWER(?)"
                    params.append(clean_case)
                rows = conn.execute(
                    f"""
                    SELECT c.case_id, c.turns_json, r.status, r.score, r.notes, r.result_json
                    FROM eval_cases c
                    LEFT JOIN eval_latest_results r
                        ON r.suite_id = c.suite_id AND r.env = ? AND r.case_id = c.case_id
                    WHERE {where_sql}
                    ORDER BY c.sort_order ASC, c.case_id ASC
                    """,
                    tuple([target_env, *params]),
                ).fetchall()

            out = []
            for row in rows:
                case_turns = self._safe_json_list(row["turns_json"])
                res_obj = self._safe_json_obj(row["result_json"]) if row["result_json"] else None
                merged_turns = self._merge_case_and_result_turns(
                    case_turns, res_obj, prefer_result_snapshot=bool(job_id)
                )
                st = str(row["status"] or "PENDING").upper()
                rev = {
                    "status": st,
                    "score": float(row["score"]) if row["score"] is not None else 0.0,
                    "notes": row["notes"] or "",
                }
                out.append(
                    {
                        "id": row["case_id"],
                        "eval_review": rev,
                        "turns": merged_turns,
                    }
                )
            return out

    def load_runner_inputs(
        self,
        suite_id: str,
        *,
        env: EnvName | str | None = None,
        source_job_id: str | None = None,
    ) -> tuple[dict[str, Any], str, str, list[dict[str, Any]], dict[str, dict[int, dict[str, Any]]]]:
        """Load suite config, rubric, display name, ordered cases, and cached prior turns for eval runner."""
        with self._connect() as conn:
            srow = conn.execute(
                "SELECT env, config_json, rubric_md, name FROM eval_suites WHERE id = ?",
                (suite_id,),
            ).fetchone()
            if not srow:
                raise KeyError(f"Eval suite '{suite_id}' not found.")

            case_rows = conn.execute(
                """
                SELECT case_id, turns_json
                FROM eval_cases
                WHERE suite_id = ? AND archived_at IS NULL
                ORDER BY sort_order ASC, case_id ASC
                """,
                (suite_id,),
            ).fetchall()
            questions = [
                {"id": str(r["case_id"]), "turns": self._safe_json_list(r["turns_json"])}
                for r in case_rows
            ]

            cached: dict[str, dict[int, dict[str, Any]]] = {}
            clean_source_job = source_job_id.strip() if source_job_id and source_job_id.strip() else None
            if clean_source_job:
                res_rows = conn.execute(
                    """
                    SELECT case_id, result_json
                    FROM eval_run_results
                    WHERE suite_id = ? AND job_id = ?
                    ORDER BY run_index ASC
                    """,
                    (suite_id, clean_source_job),
                ).fetchall()
            else:
                target_env = (
                    str(env).strip().lower()
                    if env and str(env).strip()
                    else str(srow["env"] or "dev").lower()
                )
                res_rows = conn.execute(
                    "SELECT case_id, result_json FROM eval_latest_results WHERE suite_id = ? AND env = ?",
                    (suite_id, target_env),
                ).fetchall()
            for row in res_rows:
                rec = self._safe_json_obj(row["result_json"])
                t_map = {
                    int(tr["turn"]): tr
                    for tr in (rec.get("turns") or [])
                    if isinstance(tr, dict) and isinstance(tr.get("turn"), int)
                }
                if t_map:
                    cached[str(row["case_id"])] = t_map

            return (
                self._safe_json_obj(srow["config_json"]),
                str(srow["rubric_md"] or ""),
                str(srow["name"] or ""),
                questions,
                cached,
            )

    # ------------------------------------------------------------------
    # Eval Runs, Results, and Logs
    # ------------------------------------------------------------------
    def create_run(
        self,
        *,
        job_id: str,
        project_id: str,
        env: EnvName,
        suite_id: str,
        name: str = "",
        endpoint: str = "",
        command: list[str] | None = None,
        runs_requested: int = 1,
        case_ids_filter: str | Sequence[str] = "",
        pinned: bool = False,
        git_sha: str = "",
        triggered_by: str = "",
        config_snapshot: dict[str, Any] | None = None,
        rubric_snapshot_md: str = "",
    ) -> dict[str, Any]:
        now = time.time()
        with self._connect() as conn:
            suite_row = conn.execute(
                "SELECT next_run_number FROM eval_suites WHERE id = ?",
                (suite_id,),
            ).fetchone()
            max_existing_row = conn.execute(
                "SELECT COALESCE(MAX(run_number), 0) AS max_num FROM eval_runs WHERE suite_id = ?",
                (suite_id,),
            ).fetchone()
            suite_next = int(suite_row["next_run_number"] or 1) if suite_row else 1
            max_existing = int(max_existing_row["max_num"] or 0) if max_existing_row else 0
            run_number = max(1, suite_next, max_existing + 1)
            clean_name = (name or "").strip() or f"Run {run_number}"

            conn.execute(
                """
                INSERT INTO eval_runs(
                    job_id, project_id, env, suite_id, name, run_number, status, endpoint, command_json, summary_json,
                    runs_requested, case_ids_filter, pinned, git_sha, triggered_by,
                    config_snapshot_json, rubric_snapshot_md, started_at
                ) VALUES (?, ?, ?, ?, ?, ?, 'running', ?, ?, '{}', ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    job_id,
                    project_id,
                    env,
                    suite_id,
                    clean_name,
                    run_number,
                    endpoint,
                    json.dumps(command or [], ensure_ascii=False),
                    max(1, int(runs_requested)),
                    serialize_case_ids_filter(case_ids_filter),
                    1 if pinned else 0,
                    git_sha.strip(),
                    triggered_by.strip(),
                    json.dumps(config_snapshot or {}, ensure_ascii=False),
                    rubric_snapshot_md or "",
                    now,
                ),
            )
            conn.execute(
                "UPDATE eval_suites SET next_run_number = ? WHERE id = ?",
                (run_number + 1, suite_id),
            )
        return {"name": clean_name, "run_number": run_number}

    def append_run_log(self, job_id: str, seq: int, line: str) -> None:
        with self._connect() as conn:
            conn.execute(
                "INSERT INTO eval_run_logs(job_id, seq, line) VALUES (?, ?, ?)",
                (job_id, seq, line),
            )

    def append_run_logs_batch(self, job_id: str, entries: list[tuple[int, str]]) -> None:
        if not entries:
            return
        with self._connect() as conn:
            conn.executemany(
                "INSERT INTO eval_run_logs(job_id, seq, line) VALUES (?, ?, ?)",
                [(job_id, seq, line) for seq, line in entries],
            )

    def get_run_logs(self, job_id: str) -> list[str]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT line FROM eval_run_logs WHERE job_id = ? ORDER BY seq ASC, id ASC",
                (job_id,),
            ).fetchall()
            return [r["line"] for r in rows]

    def finish_run(
        self,
        job_id: str,
        *,
        status: str,
        exit_code: int | None,
        summary: dict[str, Any] | None = None,
    ) -> None:
        now = time.time()
        with self._connect() as conn:
            row = conn.execute(
                "SELECT suite_id, env FROM eval_runs WHERE job_id = ?", (job_id,)
            ).fetchone()
            suite_id = row["suite_id"] if row else None
            run_env = row["env"] if row else None
            computed_sum = (
                summary
                if summary is not None
                else self.compute_run_summary(job_id, suite_id=suite_id)
            )
            sum_json = json.dumps(computed_sum, ensure_ascii=False)
            conn.execute(
                """
                UPDATE eval_runs
                SET status = ?, exit_code = ?, summary_json = ?, finished_at = ?
                WHERE job_id = ?
                """,
                (status, exit_code, sum_json, now, job_id),
            )
            if suite_id:
                self._prune_old_runs_locked(conn, suite_id, env=run_env, keep=30)

    def mark_interrupted_runs(self) -> int:
        """Mark any leftover in-progress runs from a previous crash/restart as interrupted."""
        now = time.time()
        with self._connect() as conn:
            cur = conn.execute(
                """
                UPDATE eval_runs
                SET status = 'interrupted', finished_at = COALESCE(finished_at, ?)
                WHERE status = 'running'
                """,
                (now,),
            )
            return cur.rowcount

    def set_run_pinned(self, job_id: str, pinned: bool) -> dict[str, Any]:
        with self._connect() as conn:
            cur = conn.execute(
                "UPDATE eval_runs SET pinned = ? WHERE job_id = ?",
                (1 if pinned else 0, job_id),
            )
            if cur.rowcount == 0:
                raise KeyError(f"Eval run not found: {job_id}")
        return self.get_run(job_id)

    def delete_run(self, job_id: str) -> bool:
        with self._connect() as conn:
            cur = conn.execute("DELETE FROM eval_runs WHERE job_id = ?", (job_id,))
            return cur.rowcount > 0

    def record_case_result(
        self,
        *,
        suite_id: str,
        case_id: str,
        record: dict[str, Any],
        env: EnvName | str | None = None,
        job_id: str | None = None,
        run_index: int = 1,
        preserve_evaluated_latest: bool = False,
    ) -> None:
        now = time.time()
        cleaned = sanitize_result_record(record)
        rev = cleaned.get("eval_review") or {}
        status = str(rev.get("status") or "PENDING_REVIEW").upper()
        score = float(rev.get("score") or 0.0)
        notes = str(rev.get("notes") or "")
        res_json = json.dumps(cleaned, ensure_ascii=False)
        safe_run_idx = max(1, int(run_index))

        with self._connect() as conn:
            target_env = str(env).strip().lower() if env and str(env).strip() else ""
            if not target_env and job_id:
                erow = conn.execute(
                    "SELECT env FROM eval_runs WHERE job_id = ?",
                    (job_id,),
                ).fetchone()
                if erow and erow["env"]:
                    target_env = str(erow["env"]).lower()
            if not target_env:
                target_env = self._resolve_target_env_locked(conn, suite_id, None)

            if job_id:
                conn.execute(
                    """
                    INSERT INTO eval_run_results(
                        job_id, run_index, suite_id, case_id, status, score, notes, result_json, updated_at
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(job_id, run_index, case_id) DO UPDATE SET
                        status = excluded.status,
                        score = excluded.score,
                        notes = excluded.notes,
                        result_json = excluded.result_json,
                        updated_at = excluded.updated_at
                    """,
                    (job_id, safe_run_idx, suite_id, case_id, status, score, notes, res_json, now),
                )
            where_clause = (
                "WHERE eval_latest_results.status NOT IN ('PASS', 'PARTIAL', 'FAIL')"
                if preserve_evaluated_latest
                else ""
            )
            conn.execute(
                f"""
                INSERT INTO eval_latest_results(suite_id, env, case_id, job_id, status, score, notes, result_json, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(suite_id, env, case_id) DO UPDATE SET
                    job_id = COALESCE(excluded.job_id, eval_latest_results.job_id),
                    status = excluded.status,
                    score = excluded.score,
                    notes = excluded.notes,
                    result_json = excluded.result_json,
                    updated_at = excluded.updated_at
                {where_clause}
                """,
                (suite_id, target_env, case_id, job_id, status, score, notes, res_json, now),
            )

    def get_run(self, job_id: str) -> dict[str, Any]:
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM eval_runs WHERE job_id = ?", (job_id,)).fetchone()
            if not row:
                raise KeyError(f"Eval run not found: {job_id}")
            r_num = int(row["run_number"] or 0)
            r_name = str(row["name"] or "").strip() or (
                f"Run {r_num}" if r_num > 0 else "Test Run"
            )
            return {
                "job_id": row["job_id"],
                "project_id": row["project_id"],
                "env": row["env"],
                "suite_id": row["suite_id"],
                "name": r_name,
                "run_number": r_num,
                "status": row["status"],
                "exit_code": row["exit_code"],
                "endpoint": row["endpoint"],
                "command": self._safe_json_list(row["command_json"]),
                "summary": self._safe_json_obj(row["summary_json"]),
                "runs_requested": int(row["runs_requested"] or 1),
                "case_ids_filter": row["case_ids_filter"] or "",
                "pinned": bool(row["pinned"]),
                "git_sha": row["git_sha"] or "",
                "triggered_by": row["triggered_by"] or "",
                "started_at": row["started_at"],
                "finished_at": row["finished_at"],
            }

    def list_runs(
        self, suite_id: str, limit: int = 30, *, env: EnvName | str | None = None
    ) -> list[dict[str, Any]]:
        where_sql = "suite_id = ?"
        params: list[Any] = [suite_id]
        if env and str(env).strip():
            where_sql += " AND env = ?"
            params.append(str(env).strip().lower())
        params.append(max(1, min(limit, 200)))

        with self._connect() as conn:
            rows = conn.execute(
                f"""
                SELECT job_id, project_id, env, suite_id, name, run_number, status, exit_code, endpoint, summary_json,
                       runs_requested, case_ids_filter, pinned, git_sha, triggered_by, started_at, finished_at
                FROM eval_runs
                WHERE {where_sql}
                ORDER BY pinned DESC, started_at DESC
                LIMIT ?
                """,
                tuple(params),
            ).fetchall()
            out: list[dict[str, Any]] = []
            for r in rows:
                r_num = int(r["run_number"] or 0)
                r_name = str(r["name"] or "").strip() or (
                    f"Run {r_num}" if r_num > 0 else "Test Run"
                )
                out.append(
                    {
                        "job_id": r["job_id"],
                        "project_id": r["project_id"],
                        "env": r["env"],
                        "suite_id": r["suite_id"],
                        "name": r_name,
                        "run_number": r_num,
                        "status": r["status"],
                        "exit_code": r["exit_code"],
                        "endpoint": r["endpoint"],
                        "summary": self._safe_json_obj(r["summary_json"]),
                        "runs_requested": int(r["runs_requested"] or 1),
                        "case_ids_filter": r["case_ids_filter"] or "",
                        "pinned": bool(r["pinned"]),
                        "git_sha": r["git_sha"] or "",
                        "triggered_by": r["triggered_by"] or "",
                        "started_at": r["started_at"],
                        "finished_at": r["finished_at"],
                    }
                )
            return out

    def compare_runs(
        self, suite_id: str, base_job_id: str, target_job_id: str
    ) -> dict[str, Any]:
        """Compare per-case outcomes and scores between two historical runs."""
        base_run = self.get_run(base_job_id)
        target_run = self.get_run(target_job_id)
        if base_run["suite_id"] != suite_id or target_run["suite_id"] != suite_id:
            raise KeyError("Both runs must belong to the specified suite.")

        base_summary = self.compute_run_summary(base_job_id, suite_id=suite_id)
        target_summary = self.compute_run_summary(target_job_id, suite_id=suite_id)

        with self._connect() as conn:
            case_meta = {
                str(r["case_id"]): {
                    "sort_order": int(r["sort_order"]),
                    "first_question": str(r["first_question"] or ""),
                    "archived": r["archived_at"] is not None,
                }
                for r in conn.execute(
                    "SELECT case_id, sort_order, first_question, archived_at FROM eval_cases WHERE suite_id = ?",
                    (suite_id,),
                ).fetchall()
            }
            base_rows = conn.execute(
                "SELECT run_index, case_id, status, score, notes, result_json, updated_at FROM eval_run_results WHERE job_id = ? ORDER BY run_index ASC",
                (base_job_id,),
            ).fetchall()
            target_rows = conn.execute(
                "SELECT run_index, case_id, status, score, notes, result_json, updated_at FROM eval_run_results WHERE job_id = ? ORDER BY run_index ASC",
                (target_job_id,),
            ).fetchall()

        base_by_case: dict[str, list[sqlite3.Row]] = {}
        for r in base_rows:
            base_by_case.setdefault(str(r["case_id"]), []).append(r)

        target_by_case: dict[str, list[sqlite3.Row]] = {}
        for r in target_rows:
            target_by_case.setdefault(str(r["case_id"]), []).append(r)

        all_cids = sorted(
            set(base_by_case.keys()) | set(target_by_case.keys()),
            key=lambda c: (case_meta.get(c, {}).get("sort_order", 10**9), c),
        )

        regressions: list[dict[str, Any]] = []
        improvements: list[dict[str, Any]] = []
        only_in_base: list[dict[str, Any]] = []
        only_in_target: list[dict[str, Any]] = []
        unchanged: list[dict[str, Any]] = []

        for cid in all_cids:
            b_rows = base_by_case.get(cid, [])
            t_rows = target_by_case.get(cid, [])
            b_agg = self._aggregate_case_iterations(b_rows) if b_rows else None
            t_agg = self._aggregate_case_iterations(t_rows) if t_rows else None
            b_score = float(b_agg["mean_score"]) if b_agg and b_agg["mean_score"] is not None else None
            t_score = float(t_agg["mean_score"]) if t_agg and t_agg["mean_score"] is not None else None
            b_st = b_agg["status"] if b_agg else "MISSING"
            t_st = t_agg["status"] if t_agg else "MISSING"
            delta = (
                round(t_score - b_score, 4)
                if (b_score is not None and t_score is not None)
                else None
            )
            meta_info = case_meta.get(cid)
            first_q = meta_info["first_question"] if meta_info else ""
            if not first_q:
                sample_row = (t_rows[-1] if t_rows else (b_rows[-1] if b_rows else None))
                if sample_row is not None:
                    snap_obj = self._safe_json_obj(sample_row["result_json"])
                    snap_turns = snap_obj.get("turns") if isinstance(snap_obj.get("turns"), list) else []
                    if snap_turns and isinstance(snap_turns[0], dict):
                        first_q = str(snap_turns[0].get("question") or "")
            diff_item = {
                "case_id": cid,
                "first_question": first_q,
                "archived": bool(meta_info is None or meta_info["archived"]),
                "base_status": b_st,
                "target_status": t_st,
                "base_score": b_score,
                "target_score": t_score,
                "score_delta": delta,
                "base_runs": b_agg["runs_count"] if b_agg else 0,
                "target_runs": t_agg["runs_count"] if t_agg else 0,
                "base_pass_count": b_agg["run_pass_count"] if b_agg else 0,
                "target_pass_count": t_agg["run_pass_count"] if t_agg else 0,
                "base_run_statuses": [str(r["status"] or "PENDING").upper() for r in b_rows],
                "target_run_statuses": [str(r["status"] or "PENDING").upper() for r in t_rows],
                "base_notes": b_agg["notes"] if b_agg else "",
                "target_notes": t_agg["notes"] if t_agg else "",
            }
            rank_map = {"PASS": 3, "PARTIAL": 2, "FAIL": 1, "PENDING": 0, "MISSING": -1}
            b_rank = rank_map.get(b_st, 0)
            t_rank = rank_map.get(t_st, 0)
            if b_st == "MISSING":
                only_in_target.append(diff_item)
            elif t_st == "MISSING":
                only_in_base.append(diff_item)
            elif delta is not None and delta < -0.001:
                regressions.append(diff_item)
            elif delta is not None and delta > 0.001:
                improvements.append(diff_item)
            elif t_rank < b_rank:
                regressions.append(diff_item)
            elif t_rank > b_rank:
                improvements.append(diff_item)
            else:
                unchanged.append(diff_item)

        score_delta_pct = round(
            float(target_summary.get("mean_score_pct", 0.0))
            - float(base_summary.get("mean_score_pct", 0.0)),
            1,
        )
        common_cases_count = len(set(base_by_case.keys()) & set(target_by_case.keys()))
        scope_mismatch = bool(
            only_in_base
            or only_in_target
            or parse_case_ids_filter(base_run.get("case_ids_filter"))
            != parse_case_ids_filter(target_run.get("case_ids_filter"))
        )
        return {
            "suite_id": suite_id,
            "base_run": {**base_run, "summary": base_summary},
            "target_run": {**target_run, "summary": target_summary},
            "score_delta_pct": score_delta_pct,
            "regressions": regressions,
            "improvements": improvements,
            "unchanged": unchanged,
            "only_in_base": only_in_base,
            "only_in_target": only_in_target,
            "common_cases_count": common_cases_count,
            "scope_mismatch": scope_mismatch,
            "unchanged_count": len(unchanged),
        }

    def _prune_old_runs_locked(
        self,
        conn: sqlite3.Connection,
        suite_id: str,
        *,
        env: str | None = None,
        keep: int = 30,
    ) -> None:
        if env and str(env).strip():
            clean_env = str(env).strip().lower()
            conn.execute(
                """
                DELETE FROM eval_runs
                WHERE suite_id = ? AND env = ?
                  AND COALESCE(pinned, 0) = 0
                  AND job_id NOT IN (
                      SELECT job_id FROM eval_runs
                      WHERE suite_id = ? AND env = ? AND COALESCE(pinned, 0) = 0
                      ORDER BY started_at DESC
                      LIMIT ?
                  )
                """,
                (suite_id, clean_env, suite_id, clean_env, keep),
            )
        else:
            conn.execute(
                """
                DELETE FROM eval_runs
                WHERE suite_id = ?
                  AND COALESCE(pinned, 0) = 0
                  AND job_id NOT IN (
                      SELECT job_id FROM eval_runs
                      WHERE suite_id = ? AND COALESCE(pinned, 0) = 0
                      ORDER BY started_at DESC
                      LIMIT ?
                  )
                """,
                (suite_id, suite_id, keep),
            )

    # ------------------------------------------------------------------
    # Helpers
    # ------------------------------------------------------------------
    @staticmethod
    def _safe_json_obj(raw: str | None) -> dict[str, Any]:
        if not raw:
            return {}
        try:
            parsed = json.loads(raw)
            return parsed if isinstance(parsed, dict) else {}
        except json.JSONDecodeError:
            return {}

    @staticmethod
    def _safe_json_list(raw: str | None) -> list[Any]:
        if not raw:
            return []
        try:
            parsed = json.loads(raw)
            return parsed if isinstance(parsed, list) else []
        except json.JSONDecodeError:
            return []

    @staticmethod
    def _merge_case_and_result_turns(
        case_turns: list[dict[str, Any]],
        res_obj: dict[str, Any] | None,
        *,
        prefer_result_snapshot: bool = False,
        case_updated_at: float | None = None,
        eval_updated_at: float | None = None,
    ) -> list[dict[str, Any]]:
        res_turns_by_num: dict[int, dict[str, Any]] = {}
        if res_obj and isinstance(res_obj.get("turns"), list):
            for idx, tr in enumerate(res_obj["turns"], 1):
                if isinstance(tr, dict):
                    tnum = int(tr.get("turn") or idx)
                    res_turns_by_num[tnum] = tr

        if (not case_turns or prefer_result_snapshot) and res_turns_by_num:
            out_turns: list[dict[str, Any]] = []
            for k in sorted(res_turns_by_num.keys()):
                rt_raw = res_turns_by_num[k]
                ct = case_turns[k - 1] if 0 <= (k - 1) < len(case_turns) else {}
                rev = normalize_eval_review(
                    rt_raw.get("eval_review") or rt_raw.get("uat_review"),
                    preserve_fractional_score=False,
                )
                exp_ans = rt_raw.get("expected_answer") or ct.get("expected_answer") or ""
                exp_beh = rt_raw.get("expected_behavior") or ct.get("expected_behavior") or ""
                unified_exp = (
                    merge_expected_fields(rt_raw)
                    or merge_expected_fields(None, exp_ans, exp_beh)
                    or merge_expected_fields(ct)
                )
                atts = rt_raw.get("attachments") or ct.get("attachments")
                raw_resp = rt_raw.get("raw_response")
                if isinstance(raw_resp, dict) and "assertion_results" in raw_resp:
                    raw_resp = {rk: rv for rk, rv in raw_resp.items() if rk != "assertion_results"}
                item: dict[str, Any] = {
                    "turn": k,
                    "question": rt_raw.get("question") or ct.get("question") or "",
                    "expected": unified_exp,
                    "expected_answer": exp_ans,
                    "expected_behavior": exp_beh,
                    "raw_response": raw_resp,
                    "eval_review": rev,
                    "expectation_edited": False,
                }
                if atts:
                    item["attachments"] = atts
                out_turns.append(item)
            return out_turns

        merged: list[dict[str, Any]] = []
        for idx, ct in enumerate(case_turns, 1):
            rt = res_turns_by_num.get(idx) or {}
            rev = normalize_eval_review(
                rt.get("eval_review") or rt.get("uat_review"),
                preserve_fractional_score=False,
            )
            exp_ans = ct.get("expected_answer") or rt.get("expected_answer") or ""
            exp_beh = ct.get("expected_behavior") or rt.get("expected_behavior") or ""
            ct_exp = merge_expected_fields(ct) or merge_expected_fields(
                None, ct.get("expected_answer"), ct.get("expected_behavior")
            )
            rt_exp = merge_expected_fields(rt) or merge_expected_fields(
                None, rt.get("expected_answer"), rt.get("expected_behavior")
            )
            unified_exp = (
                merge_expected_fields(ct)
                or merge_expected_fields(rt)
                or merge_expected_fields(None, exp_ans, exp_beh)
            )
            is_evaluated = bool(rt) and str(rev.get("status") or "").upper() in _EVALUATED_STATUSES
            if prefer_result_snapshot or not is_evaluated:
                expectation_edited = False
            elif rt_exp:
                expectation_edited = ct_exp.strip() != rt_exp.strip()
            else:
                expectation_edited = bool(
                    case_updated_at
                    and eval_updated_at
                    and float(case_updated_at) > float(eval_updated_at)
                )

            atts = ct.get("attachments") or rt.get("attachments")
            raw_resp = rt.get("raw_response")
            if isinstance(raw_resp, dict) and "assertion_results" in raw_resp:
                raw_resp = {rk: rv for rk, rv in raw_resp.items() if rk != "assertion_results"}
            item: dict[str, Any] = {
                "turn": idx,
                "question": ct.get("question") or rt.get("question") or "",
                "expected": unified_exp,
                "expected_answer": exp_ans,
                "expected_behavior": exp_beh,
                "raw_response": raw_resp,
                "eval_review": rev,
                "expectation_edited": expectation_edited,
            }
            if atts:
                item["attachments"] = atts
            merged.append(item)
        return merged
