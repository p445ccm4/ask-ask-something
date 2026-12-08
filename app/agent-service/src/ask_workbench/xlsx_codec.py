"""Zero-dependency Excel (.xlsx) Eval inspector, importer, format-preserving updater, and CSV exporter.

Uses Python standard library only (zipfile + xml.etree.ElementTree + csv) so it works
cleanly without openpyxl or pandas. Supports both in-memory bytes / Path operations for
FastAPI and standalone CLI execution (`ask-eval-xlsx`).
"""

from __future__ import annotations

import argparse
import csv
from io import BytesIO
import json
from pathlib import Path
import re
from typing import Any
import xml.etree.ElementTree as ET
import zipfile

from .ask_workbench_db import AskWorkbenchDB, VALID_ENVS

_MAIN_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
_REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
_XML_SPACE = "{http://www.w3.org/XML/1998/namespace}space"
_NS = {"m": _MAIN_NS}
_REL_ATTR = f"{{{_REL_NS}}}id"
_CELL_REF_RE = re.compile(r"^([A-Z]+)(\d+)$")

XlsxSource = Path | bytes | BytesIO


def _open_zip(source: XlsxSource) -> zipfile.ZipFile:
    if isinstance(source, Path):
        if not source.is_file():
            raise FileNotFoundError(f"Excel file not found: {source}")
        return zipfile.ZipFile(source, "r")
    if isinstance(source, bytes):
        if not source:
            raise ValueError("Excel content is empty.")
        return zipfile.ZipFile(BytesIO(source), "r")
    return zipfile.ZipFile(source, "r")


def _col_to_index(col: str) -> int:
    """Convert Excel column letters (e.g. 'A', 'Z', 'AA') to 0-based index."""
    idx = 0
    for ch in col.upper():
        idx = idx * 26 + (ord(ch) - ord("A") + 1)
    return idx - 1


def _index_to_col(idx: int) -> str:
    """Convert 0-based column index to Excel column letters (e.g. 0 -> 'A', 26 -> 'AA')."""
    n = idx + 1
    out = ""
    while n > 0:
        n, rem = divmod(n - 1, 26)
        out = chr(ord("A") + rem) + out
    return out or "A"


def _read_shared_strings(zf: zipfile.ZipFile) -> list[str]:
    """Read xl/sharedStrings.xml into a list of strings."""
    if "xl/sharedStrings.xml" not in zf.namelist():
        return []
    root = ET.fromstring(zf.read("xl/sharedStrings.xml"))
    return [
        "".join(t.text or "" for t in si.findall(".//m:t", _NS))
        for si in root.findall("m:si", _NS)
    ]


def _list_sheets(zf: zipfile.ZipFile) -> list[tuple[str, str]]:
    """Return list of (sheet_name, zip_entry_path) from workbook XML and relationships."""
    wb = ET.fromstring(zf.read("xl/workbook.xml"))
    rels = ET.fromstring(zf.read("xl/_rels/workbook.xml.rels"))
    rel_map = {r.attrib["Id"]: r.attrib["Target"] for r in rels}
    sheets: list[tuple[str, str]] = []
    for s in wb.findall(".//m:sheet", _NS):
        name = s.attrib["name"]
        rid = s.attrib[_REL_ATTR]
        target = rel_map[rid].lstrip("/")
        if not target.startswith("xl/"):
            target = "xl/" + target
        sheets.append((name, target))
    return sheets


def _extract_cell_text(cell: ET.Element, shared: list[str]) -> str:
    """Extract plain string value from an OOXML <c> element."""
    ctype = cell.attrib.get("t")
    val_el = cell.find("m:v", _NS)
    is_el = cell.find("m:is", _NS)
    if ctype == "s" and val_el is not None and val_el.text is not None:
        idx = int(val_el.text)
        return shared[idx] if 0 <= idx < len(shared) else ""
    if ctype == "inlineStr" and is_el is not None:
        return "".join(el.text or "" for el in is_el.findall(".//m:t", _NS))
    if val_el is not None and val_el.text is not None:
        return val_el.text
    return ""


def _resolve_sheet(zf: zipfile.ZipFile, sheet_name: str | None) -> tuple[str, str]:
    """Resolve sheet name to (chosen_name, zip_entry_path)."""
    sheets = _list_sheets(zf)
    if not sheets:
        raise ValueError("No sheets found in workbook.")
    if sheet_name:
        matches = [s for s in sheets if s[0] == sheet_name]
        if not matches:
            avail = ", ".join(s[0] for s in sheets)
            raise ValueError(f"Sheet '{sheet_name}' not found. Available: {avail}")
        return matches[0]
    return sheets[0]


def _read_sheet_rows_from_zip(
    zf: zipfile.ZipFile,
    shared: list[str],
    sheet_name: str | None = None,
) -> tuple[str, list[tuple[int, dict[str, str]]]]:
    chosen_name, target = _resolve_sheet(zf, sheet_name)
    root = ET.fromstring(zf.read(target))
    rows_out: list[tuple[int, dict[str, str]]] = []
    for row_el in root.findall(".//m:sheetData/m:row", _NS):
        rnum = int(row_el.attrib.get("r", "0"))
        row_cells: dict[str, str] = {}
        for cell in row_el.findall("m:c", _NS):
            ref = cell.attrib.get("r", "")
            m = _CELL_REF_RE.match(ref)
            if not m:
                continue
            col_letter = m.group(1)
            txt = _extract_cell_text(cell, shared).strip()
            if txt:
                row_cells[col_letter] = txt
        if row_cells:
            rows_out.append((rnum, row_cells))
    return chosen_name, rows_out


def read_sheet_rows(
    xlsx_source: XlsxSource, sheet_name: str | None = None
) -> tuple[str, list[tuple[int, dict[str, str]]]]:
    """Read a sheet as a list of (excel_row_number, {col_letter: text}) tuples."""
    with _open_zip(xlsx_source) as zf:
        shared = _read_shared_strings(zf)
        return _read_sheet_rows_from_zip(zf, shared, sheet_name=sheet_name)


def inspect_workbook(
    xlsx_source: XlsxSource,
    sheet_name: str | None = None,
    sample_rows: int = 8,
    *,
    filename: str | None = None,
) -> dict[str, Any]:
    """Return structured sheet metadata and sample rows for an .xlsx workbook."""
    with _open_zip(xlsx_source) as zf:
        sheets = [s[0] for s in _list_sheets(zf)]
        shared = _read_shared_strings(zf)
        target_sheets = [sheet_name] if sheet_name else sheets
        details: list[dict[str, Any]] = []
        for sname in target_sheets:
            _, rows = _read_sheet_rows_from_zip(zf, shared, sname)
            samples = []
            for rnum, cells in rows[:sample_rows]:
                ordered = sorted(cells.items(), key=lambda kv: _col_to_index(kv[0]))
                samples.append({"row": rnum, "cells": dict(ordered)})
            details.append({"name": sname, "non_empty_rows": len(rows), "sample_rows": samples})
    label = filename or (str(xlsx_source) if isinstance(xlsx_source, Path) else "upload.xlsx")
    return {"file": label, "sheets": sheets, "details": details}


def _resolve_col(spec: str | None, header_by_name: dict[str, str]) -> str | None:
    """Resolve a column spec (either Excel letter like 'C' or header name) to a column letter."""
    if not spec:
        return None
    cleaned = spec.strip()
    if re.fullmatch(r"[A-Za-z]{1,3}", cleaned) and cleaned.lower() not in header_by_name:
        return cleaned.upper()
    low = cleaned.lower()
    if low in header_by_name:
        return header_by_name[low]
    for h_name, col_letter in header_by_name.items():
        if low in h_name:
            return col_letter
    raise ValueError(
        f"Column '{spec}' not found. Available headers: {list(header_by_name.keys())}"
    )


def _header_map(rows: list[tuple[int, dict[str, str]]], header_row: int) -> dict[str, str]:
    """Return {lowercase_header_text: col_letter} for the specified 1-based header row."""
    for rnum, cells in rows:
        if rnum == header_row:
            return {v.strip().lower(): k for k, v in cells.items()}
    return {}


def _detect_mapping_for_sheet(
    chosen_sheet: str, rows: list[tuple[int, dict[str, str]]]
) -> tuple[float, dict[str, Any]]:
    """Score a single sheet and infer its header_row, input columns, and output columns."""
    best_row = rows[0][0] if rows else 1
    best_score = -1.0
    for rnum, cells in rows[:10]:
        score = 0.0
        matched_core = False
        for raw_val in cells.values():
            raw_clean = raw_val.strip()
            if not raw_clean or len(raw_clean) > 120:
                continue
            first_line = raw_clean.splitlines()[0].strip().lower()
            if len(first_line) > 55:
                continue
            if any(
                k in first_line
                for k in ("question", "queries", "query", "prompt", "user input", "utterance")
            ) and "suggested question" not in first_line:
                score += 5.0
                matched_core = True
            if any(
                k in first_line
                for k in (
                    "expected answer",
                    "expected answers",
                    "expected result",
                    "expected results",
                    "expected output",
                    "golden answer",
                    "ground truth",
                    "expected",
                )
            ):
                score += 4.0
                matched_core = True
            elif "answer" in first_line and "actual" not in first_line:
                score += 2.0
            if (
                first_line
                in (
                    "id",
                    "case id",
                    "case_id",
                    "test id",
                    "test case id",
                    "case reference no.",
                    "case ref",
                    "no.",
                    "no",
                    "#",
                )
                or first_line.endswith(" id")
                or "reference no" in first_line
            ):
                score += 3.0
            if any(
                k in first_line
                for k in ("actual", "testing result", "pass/fail", "llm judge", "retrieved source")
            ):
                score += 2.0
        if matched_core and len(cells) >= 2:
            score += min(len(cells), 8) * 0.25
        if score > best_score:
            best_score = score
            best_row = rnum

    header_cells: dict[str, str] = {}
    for rn, cs in rows:
        if rn == best_row:
            header_cells = cs
            break

    # Ordered list of (col_letter, raw_header, norm_full_lower, first_line_lower)
    ordered_headers: list[tuple[str, str, str, str]] = []
    for col_l, raw_txt in sorted(header_cells.items(), key=lambda kv: _col_to_index(kv[0])):
        clean_txt = raw_txt.strip()
        if not clean_txt:
            continue
        norm_full = re.sub(r"\s+", " ", clean_txt.lower())
        first_low = clean_txt.splitlines()[0].strip().lower()
        ordered_headers.append((col_l, clean_txt, norm_full, first_low))

    used_cols: set[str] = set()

    def _claim(
        *candidates: str,
        exact_tokens: tuple[str, ...] = (),
        exclude_substrings: tuple[str, ...] = (),
    ) -> tuple[str | None, str | None]:
        def _excluded(norm_full: str, first_low: str) -> bool:
            return any(ex in norm_full or ex in first_low for ex in exclude_substrings)

        # Pass 1: exact match on first line or normalized full header
        for cand in (*candidates, *exact_tokens):
            for col_l, raw_txt, norm_full, first_low in ordered_headers:
                if col_l in used_cols or _excluded(norm_full, first_low):
                    continue
                if first_low == cand or norm_full == cand:
                    used_cols.add(col_l)
                    return raw_txt, col_l

        # Pass 2: phrase/substring match for multi-char candidates
        for cand in candidates:
            for col_l, raw_txt, norm_full, first_low in ordered_headers:
                if col_l in used_cols or _excluded(norm_full, first_low):
                    continue
                if cand == "id":
                    if first_low.endswith(" id") or norm_full.endswith(" id"):
                        used_cols.add(col_l)
                        return raw_txt, col_l
                    continue
                if cand in first_low or cand in norm_full:
                    used_cols.add(col_l)
                    return raw_txt, col_l
        return None, None

    col_q, col_q_letter = _claim(
        "queries",
        "test question",
        "question",
        "query",
        "prompt",
        "user input",
        "utterance",
        exclude_substrings=("suggested question", "actual", "expected"),
    )
    col_id, _ = _claim(
        "case id",
        "case_id",
        "case reference no.",
        "case reference",
        "test case id",
        "test id",
        "id",
        exact_tokens=("no.", "no", "#"),
        exclude_substrings=("incident id", "requirement"),
    )
    col_ans, _ = _claim(
        "expected answer",
        "expected answers",
        "expected result",
        "expected results",
        "expected output",
        "golden answer",
        "golden response",
        "ground truth",
        "expected",
        "answer",
        exclude_substrings=("actual", "source", "behavior", "behaviour"),
    )
    col_src, _ = _claim(
        "expected source",
        "expected sources",
        "source document",
        "document/category",
        "source",
        "reference",
        exclude_substrings=("actual", "retrieved", "case reference"),
    )
    col_beh, _ = _claim(
        "expected behavior",
        "expected behaviour",
        "testing objective",
        "behavior",
        "behaviour",
        "rubric",
        exclude_substrings=("actual",),
    )
    col_att, _ = _claim("attachments", "attachment", "input files", "files")
    col_rem, _ = _claim(
        "remarks",
        "remark",
        "notes",
        "note",
        exclude_substrings=("retest", "internal", "it team", "judge", "review", "llm"),
    )

    out_ans, _ = _claim(
        "actual answer",
        "actual answers",
        "actual ai output",
        "actual output",
        "ai output",
        "model response",
        "bot response",
        "actual response",
        "response",
    )
    out_src, _ = _claim(
        "actual source retrieved",
        "actual sources",
        "actual source",
        "retrieved sources",
        "retrieved source",
    )
    out_status, _ = _claim(
        "llm judge status",
        "judge status",
        "testing result",
        "pass/fail",
        "eval status",
        "status",
        exclude_substrings=("retest", "expected", "document"),
    )
    out_score, _ = _claim("llm judge score", "judge score", "eval score", "score")
    out_comment, _ = _claim(
        "llm judge notes",
        "judge notes",
        "judge comment",
        "review comment",
        "eval notes",
    )

    # Sheet-level quality score for multi-sheet workbooks
    sheet_score = best_score
    if col_q_letter:
        valid_q_rows = sum(
            1
            for rnum, cs in rows
            if rnum > best_row and cs.get(col_q_letter, "").strip()
        )
        sheet_score += 50.0 + (min(valid_q_rows, 50) * 0.5 if valid_q_rows > 0 else -40.0)
    else:
        sheet_score -= 100.0
    if col_ans:
        sheet_score += 15.0
    if out_ans or out_src:
        sheet_score += 10.0

    sname_low = chosen_sheet.strip().lower()
    if any(
        bad in sname_low
        for bad in (
            "template",
            "sample",
            "description",
            "progress",
            "summary",
            "backlog",
            "back log",
            "requirement",
            "cover",
            "readme",
            "instruction",
        )
    ):
        sheet_score -= 25.0
    if any(good in sname_low for good in ("queries", "query", "eval", "questions", "chatbot")):
        sheet_score += 20.0
    elif any(good in sname_low for good in ("test cases", "test_cases", "cases")):
        sheet_score += 12.0

    mapping = {
        "sheet": chosen_sheet,
        "header_row": best_row,
        "group_blank_id": False,
        "columns": {
            "id": col_id,
            "question": col_q,
            "expected_answer": col_ans,
            "expected_behavior": col_beh,
            "expected_source": col_src,
            "remarks": col_rem,
            **({"attachments": col_att} if col_att else {}),
        },
        "output_columns": {
            "actual_answer": out_ans,
            "actual_sources": out_src,
            "status": out_status,
            **({"score": out_score} if out_score else {}),
            "review_comment": out_comment,
        },
    }
    return sheet_score, mapping


def auto_detect_mapping(
    xlsx_source: XlsxSource, sheet_name: str | None = None
) -> dict[str, Any]:
    """Best-effort auto-detection of sheet, header row, and input/output columns across workbook sheets."""
    if sheet_name:
        chosen_sheet, rows = read_sheet_rows(xlsx_source, sheet_name)
        _, mapping = _detect_mapping_for_sheet(chosen_sheet, rows)
        return mapping

    with _open_zip(xlsx_source) as zf:
        sheets = [s[0] for s in _list_sheets(zf)]
        if not sheets:
            raise ValueError("No sheets found in workbook.")
        shared = _read_shared_strings(zf)
        best_mapping: dict[str, Any] | None = None
        best_sheet_score = float("-inf")
        for sname in sheets:
            _, rows = _read_sheet_rows_from_zip(zf, shared, sname)
            s_score, cand_map = _detect_mapping_for_sheet(sname, rows)
            if best_mapping is None or s_score > best_sheet_score:
                best_sheet_score = s_score
                best_mapping = cand_map
        assert best_mapping is not None
        return best_mapping


def parse_xlsx_cases(
    xlsx_source: XlsxSource,
    mapping: dict[str, Any] | None = None,
) -> tuple[str, dict[str, Any], list[dict[str, Any]], int]:
    """Parse .xlsx into (sheet_name, resolved_mapping, canonical_cases_list, skipped_empty_q)."""
    cfg = mapping or auto_detect_mapping(xlsx_source)
    sheet = cfg.get("sheet")
    header_row = int(cfg.get("header_row") or 1)
    cols_cfg = cfg.get("columns") or {}

    col_id_spec = cols_cfg.get("id")
    col_q_spec = cols_cfg.get("question")
    col_ans_spec = cols_cfg.get("expected_answer")
    col_beh_spec = cols_cfg.get("expected_behavior")
    col_src_spec = cols_cfg.get("expected_source")
    col_rem_spec = cols_cfg.get("remarks")
    col_att_spec = cols_cfg.get("attachments")
    group_blank_id = bool(cfg.get("group_blank_id", False))

    if not col_q_spec:
        raise ValueError("Missing question column. Provide columns.question or --col-question.")

    chosen_sheet, rows = read_sheet_rows(xlsx_source, sheet)
    hmap = _header_map(rows, header_row)

    col_id = _resolve_col(col_id_spec, hmap)
    col_q = _resolve_col(col_q_spec, hmap)
    col_ans = _resolve_col(col_ans_spec, hmap)
    col_beh = _resolve_col(col_beh_spec, hmap)
    col_src = _resolve_col(col_src_spec, hmap)
    col_rem = _resolve_col(col_rem_spec, hmap)
    col_att = _resolve_col(col_att_spec, hmap)

    cases_by_id: dict[str, dict[str, Any]] = {}
    ordered_ids: list[str] = []
    last_id: str | None = None
    auto_seq = 0
    skipped_empty_q = 0

    for rnum, cells in rows:
        if rnum <= header_row:
            continue
        question = cells.get(col_q or "", "").strip()
        raw_atts = cells.get(col_att or "", "").strip() if col_att else ""
        if not question and not raw_atts:
            skipped_empty_q += 1
            continue

        raw_id = cells.get(col_id or "", "").strip() if col_id else ""
        if raw_id:
            case_id = raw_id
            last_id = case_id
        elif group_blank_id and last_id:
            case_id = last_id
        else:
            auto_seq += 1
            case_id = f"EVAL-{auto_seq:03d}"
            last_id = case_id

        expected_answer = cells.get(col_ans or "", "").strip() if col_ans else ""
        beh_parts: list[str] = []
        if col_beh and cells.get(col_beh):
            beh_parts.append(cells[col_beh].strip())
        if col_src and cells.get(col_src):
            beh_parts.append(f"Expected source: {cells[col_src].strip()}")
        if col_rem and cells.get(col_rem):
            beh_parts.append(f"Remarks: {cells[col_rem].strip()}")
        expected_behavior = " | ".join(beh_parts)
        expected_unified = (
            f"{expected_answer}\n\n{expected_behavior}"
            if (expected_answer and expected_behavior)
            else (expected_answer or expected_behavior)
        )

        turn_obj: dict[str, Any] = {
            "question": question,
            "expected": expected_unified,
            "expected_answer": expected_answer,
            "expected_behavior": expected_behavior,
        }
        if raw_atts:
            att_tokens = [tok.strip() for tok in re.split(r"[,;\n]+", raw_atts) if tok.strip()]
            if att_tokens:
                turn_obj["attachments"] = att_tokens
        if case_id not in cases_by_id:
            cases_by_id[case_id] = {"id": case_id, "turns": []}
            ordered_ids.append(case_id)
        cases_by_id[case_id]["turns"].append(turn_obj)

    output_list = [cases_by_id[cid] for cid in ordered_ids]
    resolved_cfg = {
        "sheet": chosen_sheet,
        "header_row": header_row,
        "group_blank_id": group_blank_id,
        "columns": cols_cfg,
        "output_columns": cfg.get("output_columns") or {},
    }
    return chosen_sheet, resolved_cfg, output_list, skipped_empty_q


def update_xlsx_from_records(
    template_path: Path,
    results_data: list[dict[str, Any]],
    output_path: Path,
    mapping: dict[str, Any] | None = None,
) -> tuple[str, int]:
    """Write result records back into a copy of template .xlsx preserving styles and appending missing Judge columns."""
    if not template_path.is_file():
        raise FileNotFoundError(f"Template Excel file not found: {template_path}")

    effective_map = dict(mapping or {})
    if not (effective_map.get("columns") or {}).get("question"):
        effective_map = auto_detect_mapping(
            template_path, sheet_name=effective_map.get("sheet")
        )

    sheet = effective_map.get("sheet")
    header_row = int(effective_map.get("header_row") or 1)
    cols_cfg = effective_map.get("columns") or {}
    out_cfg = effective_map.get("output_columns") or {}
    group_blank_id = bool(effective_map.get("group_blank_id", False))
    append_judge_columns = bool(effective_map.get("append_judge_columns", True))

    col_id_spec = cols_cfg.get("id")
    col_q_spec = cols_cfg.get("question")
    out_ans_spec = out_cfg.get("actual_answer")
    out_src_spec = out_cfg.get("actual_sources")
    out_status_spec = out_cfg.get("status")
    out_score_spec = out_cfg.get("score")
    out_comment_spec = out_cfg.get("review_comment")

    turn_lookup: dict[tuple[str, int], dict[str, Any]] = {}
    for rec in results_data:
        cid = str(rec.get("id", "")).strip()
        for idx, tr in enumerate(rec.get("turns") or [], 1):
            t_num = int(tr.get("turn", idx))
            turn_lookup[(cid, t_num)] = tr

    chosen_sheet, rows = read_sheet_rows(template_path, sheet)
    hmap = _header_map(rows, header_row)

    def _safe_resolve(spec: str | None) -> str | None:
        if not spec:
            return None
        try:
            return _resolve_col(spec, hmap)
        except ValueError:
            return None

    col_id = _safe_resolve(col_id_spec)
    col_q = _safe_resolve(col_q_spec)
    input_col_letters = {
        c
        for c in (
            col_id,
            col_q,
            _safe_resolve(cols_cfg.get("expected_answer")),
            _safe_resolve(cols_cfg.get("expected_behavior")),
            _safe_resolve(cols_cfg.get("expected_source")),
            _safe_resolve(cols_cfg.get("remarks")),
            _safe_resolve(cols_cfg.get("attachments")),
        )
        if c
    }

    out_ans = _safe_resolve(out_ans_spec)
    out_src = _safe_resolve(out_src_spec)
    out_status = _safe_resolve(out_status_spec)
    out_score = _safe_resolve(out_score_spec)
    out_comment = _safe_resolve(out_comment_spec)

    # Never clobber input columns (e.g. legacy mappings where Remarks was mapped to both input and review_comment)
    if out_ans in input_col_letters:
        out_ans = None
    if out_src in input_col_letters:
        out_src = None
    if out_status in input_col_letters:
        out_status = None
    if out_score in input_col_letters:
        out_score = None
    if out_comment in input_col_letters:
        out_comment = None

    appended_headers: list[tuple[str, str]] = []
    if append_judge_columns:
        max_existing_idx = max(
            (_col_to_index(c) for _, cs in rows for c in cs.keys()),
            default=-1,
        )
        next_idx = max_existing_idx + 1

        def _alloc_col(title: str) -> str:
            nonlocal next_idx
            col_l = _index_to_col(next_idx)
            next_idx += 1
            appended_headers.append((col_l, title))
            return col_l

        if not out_ans:
            out_ans = _alloc_col("Actual Answer")
        if not out_src:
            out_src = _alloc_col("Actual Sources")
        if not out_status:
            out_status = _alloc_col("LLM Judge Status")
        if not out_score:
            out_score = _alloc_col("LLM Judge Score")
        if not out_comment:
            out_comment = _alloc_col("LLM Judge Notes")
    elif not any([out_ans, out_src, out_status, out_score, out_comment]):
        raise ValueError(
            "Specify at least one output column via mapping output_columns or CLI flags."
        )

    row_to_turn: dict[int, dict[str, Any]] = {}
    turn_counts: dict[str, int] = {}
    last_id: str | None = None
    auto_seq = 0

    for rnum, cells in rows:
        if rnum <= header_row:
            continue
        if col_q and not cells.get(col_q, "").strip():
            continue
        raw_id = cells.get(col_id or "", "").strip() if col_id else ""
        if raw_id:
            case_id = raw_id
            last_id = case_id
        elif group_blank_id and last_id:
            case_id = last_id
        else:
            auto_seq += 1
            case_id = f"EVAL-{auto_seq:03d}"
            last_id = case_id

        turn_counts[case_id] = turn_counts.get(case_id, 0) + 1
        key = (case_id, turn_counts[case_id])
        if key in turn_lookup:
            row_to_turn[rnum] = turn_lookup[key]

    ET.register_namespace("", _MAIN_NS)
    ET.register_namespace("r", _REL_NS)

    same_file = template_path.resolve() == output_path.resolve()
    write_target = output_path.with_suffix(".tmp.xlsx") if same_file else output_path
    write_target.parent.mkdir(parents=True, exist_ok=True)

    updated_rows = 0
    with zipfile.ZipFile(template_path, "r") as zin:
        _, target_xml_path = _resolve_sheet(zin, chosen_sheet)
        sheet_root = ET.fromstring(zin.read(target_xml_path))

        col_styles: dict[str, str] = {}
        default_data_style: str | None = None
        header_row_el: ET.Element | None = None
        header_fallback_style: str | None = None

        for row_el in sheet_root.findall(".//m:sheetData/m:row", _NS):
            rnum = int(row_el.attrib.get("r", "0"))
            if rnum == header_row:
                header_row_el = row_el
                for cell in row_el.findall("m:c", _NS):
                    if "s" in cell.attrib:
                        header_fallback_style = cell.attrib["s"]
                continue
            if rnum < header_row:
                continue
            for cell in row_el.findall("m:c", _NS):
                m = _CELL_REF_RE.match(cell.attrib.get("r", ""))
                if m and "s" in cell.attrib:
                    if m.group(1) not in col_styles:
                        col_styles[m.group(1)] = cell.attrib["s"]
                    default_data_style = cell.attrib["s"]

        if appended_headers and header_row_el is not None:
            for col_l, title in appended_headers:
                _set_inline_cell(header_row_el, header_row, col_l, title, header_fallback_style)

        max_written_col_idx = max(
            [_col_to_index(col_l) for col_l, _ in appended_headers],
            default=-1,
        )
        max_written_row = header_row if appended_headers else 1

        for row_el in sheet_root.findall(".//m:sheetData/m:row", _NS):
            rnum = int(row_el.attrib.get("r", "0"))
            tr = row_to_turn.get(rnum)
            if not tr:
                continue

            row_style = default_data_style
            for cell in row_el.findall("m:c", _NS):
                if "s" in cell.attrib:
                    row_style = cell.attrib["s"]

            raw = tr.get("raw_response") or {}
            rev = tr.get("eval_review") or tr.get("uat_review") or {}
            answer_text = str(raw.get("text", "") or raw.get("error", "") or "")
            sources_text = "; ".join(str(s) for s in (raw.get("sources") or []))
            status_text = str(rev.get("status") or "")
            raw_score = rev.get("score")
            score_text = "" if raw_score is None else str(raw_score)
            comment_text = str(rev.get("notes") or rev.get("comment") or "")
            if not out_status and status_text and comment_text:
                comment_text = f"[{status_text} ({score_text})] {comment_text}"

            def _write_out(col_l: str | None, val: str, *, allow_empty: bool = False) -> None:
                nonlocal max_written_col_idx, max_written_row
                if not col_l or (not val and not allow_empty):
                    return
                _set_inline_cell(
                    row_el,
                    rnum,
                    col_l,
                    val,
                    col_styles.get(col_l) or row_style,
                )
                max_written_col_idx = max(max_written_col_idx, _col_to_index(col_l))
                max_written_row = max(max_written_row, rnum)

            _write_out(out_ans, answer_text, allow_empty=True)
            _write_out(out_src, sources_text)
            _write_out(out_status, status_text, allow_empty=bool(status_text))
            _write_out(out_score, score_text)
            _write_out(out_comment, comment_text)
            updated_rows += 1

        # Expand <dimension ref="..."/> if present so spreadsheet viewers show appended columns
        dim_el = sheet_root.find("m:dimension", _NS)
        if dim_el is not None and max_written_col_idx >= 0:
            cur_ref = dim_el.attrib.get("ref", "")
            parts = cur_ref.split(":")
            start_ref = parts[0] if parts and parts[0] else "A1"
            end_ref = parts[1] if len(parts) > 1 else start_ref
            m_end = _CELL_REF_RE.match(end_ref)
            if m_end:
                end_col_idx = max(_col_to_index(m_end.group(1)), max_written_col_idx)
                end_row_num = max(int(m_end.group(2)), max_written_row)
                dim_el.attrib["ref"] = f"{start_ref}:{_index_to_col(end_col_idx)}{end_row_num}"

        patched_xml = ET.tostring(sheet_root, encoding="utf-8", xml_declaration=True)

        with zipfile.ZipFile(write_target, "w", zipfile.ZIP_DEFLATED) as zout:
            for item in zin.infolist():
                if item.filename == target_xml_path:
                    zout.writestr(item, patched_xml)
                else:
                    zout.writestr(item, zin.read(item.filename))

    if same_file:
        write_target.replace(output_path)

    return chosen_sheet, updated_rows


_CSV_FORMULA_PREFIXES = ("=", "+", "-", "@", "\t", "\r")


def _sanitize_csv_cell(value: Any) -> Any:
    """Neutralize spreadsheet formula injection payloads in CSV text cells."""
    if value is None:
        return ""
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return value
    text = str(value)
    if not text:
        return text
    stripped = text.lstrip(" \t\r\n")
    if text[0] in _CSV_FORMULA_PREFIXES or (stripped and stripped[0] in _CSV_FORMULA_PREFIXES):
        return f"'{text}"
    return text


def export_records_to_csv(results_data: list[dict[str, Any]], output_path: Path) -> int:
    """Export canonical eval results list (single-run or multi-run iterations) to UTF-8-BOM CSV."""
    output_path.parent.mkdir(parents=True, exist_ok=True)
    has_run_index = any("run_index" in rec for rec in results_data)
    row_count = 0
    with open(output_path, "w", encoding="utf-8-sig", newline="") as f:
        writer = csv.writer(f)
        header = ["ID"]
        if has_run_index:
            header.append("Run")
        header.extend(
            [
                "Turn",
                "Question",
                "Actual Answer",
                "Retrieved Sources",
                "Status",
                "Score",
                "Notes",
            ]
        )
        writer.writerow(header)
        for rec in results_data:
            cid = rec.get("id", "")
            run_idx = rec.get("run_index")
            for tr in rec.get("turns") or []:
                raw = tr.get("raw_response") or {}
                rev = tr.get("eval_review") or tr.get("uat_review") or {}
                src_str = "; ".join(str(s) for s in (raw.get("sources") or []))
                row = [cid]
                if has_run_index:
                    row.append(run_idx if run_idx is not None else 1)
                row.extend(
                    [
                        tr.get("turn", 1),
                        tr.get("question", ""),
                        raw.get("text", "") or raw.get("error", ""),
                        src_str,
                        rev.get("status", ""),
                        rev.get("score", ""),
                        rev.get("notes") or rev.get("comment") or "",
                    ]
                )
                writer.writerow([_sanitize_csv_cell(cell) for cell in row])
                row_count += 1
    return row_count


def _set_inline_cell(
    row_el: ET.Element,
    rnum: int,
    col_letter: str,
    text: str,
    fallback_style: str | None = None,
) -> None:
    """Write an inlineStr cell into an OOXML <row>, preserving style and column order."""
    target_ref = f"{col_letter}{rnum}"
    target_idx = _col_to_index(col_letter)

    existing: ET.Element | None = None
    insert_pos = len(row_el)
    for pos, cell in enumerate(list(row_el)):
        m = _CELL_REF_RE.match(cell.attrib.get("r", ""))
        if not m:
            continue
        c_idx = _col_to_index(m.group(1))
        if c_idx == target_idx:
            existing = cell
            break
        if c_idx > target_idx:
            insert_pos = pos
            break

    if existing is None:
        cell = ET.Element(f"{{{_MAIN_NS}}}c", {"r": target_ref, "t": "inlineStr"})
        if fallback_style:
            cell.attrib["s"] = fallback_style
        row_el.insert(insert_pos, cell)
    else:
        cell = existing
        style = cell.attrib.get("s")
        cell.attrib.clear()
        cell.attrib["r"] = target_ref
        if style:
            cell.attrib["s"] = style
        cell.attrib["t"] = "inlineStr"
        for child in list(cell):
            cell.remove(child)

    is_el = ET.SubElement(cell, f"{{{_MAIN_NS}}}is")
    t_el = ET.SubElement(is_el, f"{{{_MAIN_NS}}}t")
    if text.startswith(" ") or text.endswith(" ") or "\n" in text:
        t_el.attrib[_XML_SPACE] = "preserve"
    t_el.text = text


def _load_db_results(
    db_path: Path,
    suite_id: str,
    *,
    job_id: str | None = None,
    run_index: int | None = None,
    all_iterations: bool = False,
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    if not db_path.is_file():
        raise FileNotFoundError(f"SQLite DB not found: {db_path}")
    db = AskWorkbenchDB(db_path)
    suite = db.get_suite(suite_id)
    mapping = suite.get("excel_mapping") or {}
    results = db.list_full_results_for_export(
        suite_id,
        job_id=job_id,
        run_index=run_index,
        all_iterations=all_iterations,
    )
    return mapping, results


def _import_cases_to_db(
    db_path: Path,
    *,
    project_id: str,
    env: str,
    suite_name: str,
    suite_id: str | None,
    cases: list[dict[str, Any]],
    mapping: dict[str, Any],
    source_xlsx_name: str,
) -> str:
    if env not in VALID_ENVS:
        raise ValueError(f"Invalid environment: {env}")
    db = AskWorkbenchDB(db_path)
    suite = db.upsert_suite(
        project_id,
        env,  # type: ignore[arg-type]
        suite_name,
        suite_id=suite_id,
        excel_mapping=mapping,
        source_xlsx_name=source_xlsx_name,
    )
    db.upsert_cases(suite["id"], cases, replace_all=False)
    return suite["id"]


def cmd_inspect(args: argparse.Namespace) -> None:
    """Inspect an Excel workbook and print sheets and sample rows."""
    info = inspect_workbook(args.file, sheet_name=args.sheet, sample_rows=args.rows)
    if args.json:
        print(json.dumps(info, ensure_ascii=False, indent=2))
        return

    print(f"Workbook: {info['file']}")
    print(f"Sheets ({len(info['sheets'])}): {info['sheets']}")
    for d in info["details"]:
        print(f"\n--- Sheet: {d['name']} ({d['non_empty_rows']} non-empty rows) ---")
        for sr in d["sample_rows"]:
            preview = [
                f"{col}={val.replace(chr(10), ' ')[:55]}"
                for col, val in list(sr["cells"].items())[:12]
            ]
            print(f"  Row {sr['row']}: {preview}")


def _build_mapping_from_args(args: argparse.Namespace, fallback: dict[str, Any] | None = None) -> dict[str, Any]:
    cfg: dict[str, Any] = dict(fallback or {})
    if getattr(args, "mapping", None):
        if not args.mapping.is_file():
            raise FileNotFoundError(f"Mapping file not found: {args.mapping}")
        cfg = json.loads(args.mapping.read_text(encoding="utf-8"))

    cols = dict(cfg.get("columns") or {})
    out_cols = dict(cfg.get("output_columns") or {})
    if getattr(args, "col_id", None):
        cols["id"] = args.col_id
    if getattr(args, "col_question", None):
        cols["question"] = args.col_question
    if getattr(args, "col_expected_answer", None):
        cols["expected_answer"] = args.col_expected_answer
    if getattr(args, "col_expected_behavior", None):
        cols["expected_behavior"] = args.col_expected_behavior
    if getattr(args, "col_expected_source", None):
        cols["expected_source"] = args.col_expected_source
    if getattr(args, "col_remarks", None):
        cols["remarks"] = args.col_remarks

    if getattr(args, "col_actual_answer", None):
        out_cols["actual_answer"] = args.col_actual_answer
    if getattr(args, "col_actual_sources", None):
        out_cols["actual_sources"] = args.col_actual_sources
    if getattr(args, "col_status", None):
        out_cols["status"] = args.col_status
    if getattr(args, "col_review_comment", None):
        out_cols["review_comment"] = args.col_review_comment

    return {
        "sheet": getattr(args, "sheet", None) or cfg.get("sheet"),
        "header_row": args.header_row if getattr(args, "header_row", None) is not None else int(cfg.get("header_row") or 1),
        "group_blank_id": bool(getattr(args, "group_blank_id", False) or cfg.get("group_blank_id", False)),
        "columns": cols,
        "output_columns": out_cols,
    }


def cmd_import(args: argparse.Namespace) -> None:
    """Import an Excel eval sheet into SQLite DB (--db) or legacy JSON (-o)."""
    base_cfg = (
        None
        if (args.mapping or args.col_question)
        else auto_detect_mapping(args.file, sheet_name=args.sheet)
    )
    cfg = _build_mapping_from_args(args, fallback=base_cfg)
    chosen_sheet, resolved_cfg, output_list, skipped_empty_q = parse_xlsx_cases(args.file, cfg)
    total_turns = sum(len(c["turns"]) for c in output_list)

    if args.db:
        if not args.project or not args.env:
            raise ValueError("DB import requires --project and --env.")
        sname = args.suite_name or args.file.stem
        sid = _import_cases_to_db(
            args.db,
            project_id=args.project,
            env=args.env,
            suite_name=sname,
            suite_id=args.suite_id,
            cases=output_list,
            mapping=resolved_cfg,
            source_xlsx_name=args.file.name,
        )
        print(
            f"Imported {len(output_list)} case(s) ({total_turns} turn(s)) from '{chosen_sheet}' "
            f"(skipped {skipped_empty_q} empty rows) -> SQLite suite '{sid}'"
        )
        return

    if not args.output:
        raise ValueError("Provide either --db or -o/--output JSON path.")
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(output_list, ensure_ascii=False, indent=2), encoding="utf-8")
    print(
        f"Imported {len(output_list)} conversation(s) ({total_turns} turn(s)) "
        f"from '{chosen_sheet}' (skipped {skipped_empty_q} row(s) with empty question) -> {args.output}"
    )


def cmd_update_xlsx(args: argparse.Namespace) -> None:
    """Write eval results from DB (--db + --suite-id) or JSON back into a copy of original .xlsx."""
    db_mapping: dict[str, Any] = {}
    if args.db and args.suite_id:
        db_mapping, results_data = _load_db_results(
            args.db,
            args.suite_id,
            job_id=getattr(args, "job_id", None),
            run_index=getattr(args, "run_index", None),
        )
    elif args.results:
        if not args.results.is_file():
            raise FileNotFoundError(f"Results JSON not found: {args.results}")
        results_data = json.loads(args.results.read_text(encoding="utf-8"))
        if not isinstance(results_data, list):
            raise ValueError("Results JSON must be a list of conversation records.")
    else:
        raise ValueError("Provide either (--db and --suite-id) or a results JSON path.")

    cfg = _build_mapping_from_args(args, fallback=db_mapping)
    chosen_sheet, updated_rows = update_xlsx_from_records(args.template, results_data, args.output, cfg)
    print(f"Updated {updated_rows} row(s) in '{chosen_sheet}' (formatting preserved) -> {args.output}")


def cmd_export(args: argparse.Namespace) -> None:
    """Export eval results from DB (--db + --suite-id) or JSON to UTF-8-BOM CSV."""
    if args.db and args.suite_id:
        _, data = _load_db_results(
            args.db,
            args.suite_id,
            job_id=getattr(args, "job_id", None),
            run_index=getattr(args, "run_index", None),
            all_iterations=bool(getattr(args, "job_id", None) and getattr(args, "run_index", None) is None),
        )
    elif args.results:
        if not args.results.is_file():
            raise FileNotFoundError(f"Results file not found: {args.results}")
        data = json.loads(args.results.read_text(encoding="utf-8"))
        if not isinstance(data, list):
            raise ValueError("Results JSON must be a list of conversation records.")
    else:
        raise ValueError("Provide either (--db and --suite-id) or a results JSON path.")

    row_count = export_records_to_csv(data, args.output)
    print(f"Exported {row_count} turn row(s) -> {args.output}")


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Zero-dependency Excel (.xlsx) Eval inspector, DB/JSON importer, updater, and CSV exporter."
    )
    sub = parser.add_subparsers(dest="command", required=True)

    p_ins = sub.add_parser("inspect", help="Inspect sheets, headers, and sample rows of an .xlsx file")
    p_ins.add_argument("file", type=Path, help="Path to .xlsx workbook")
    p_ins.add_argument("--sheet", type=str, default=None, help="Inspect only this sheet name")
    p_ins.add_argument("--rows", type=int, default=8, help="Sample rows per sheet (default: 8)")
    p_ins.add_argument("--json", action="store_true", help="Output inspection result as JSON")
    p_ins.set_defaults(func=cmd_inspect)

    p_imp = sub.add_parser("import", help="Import an Excel eval sheet into SQLite DB or JSON")
    p_imp.add_argument("file", type=Path, help="Path to .xlsx workbook")
    p_imp.add_argument("-o", "--output", type=Path, default=None, help="Output JSON path (legacy mode)")
    p_imp.add_argument("--db", type=Path, default=None, help="SQLite DB path (ask_workbench.db)")
    p_imp.add_argument("--project", type=str, default=None, help="Project ID when importing to --db")
    p_imp.add_argument("--env", type=str, default=None, choices=["sbx", "dev", "uat", "prod"], help="Environment when importing to --db")
    p_imp.add_argument("--suite-id", type=str, default=None, help="Optional suite ID override for --db")
    p_imp.add_argument("--suite-name", type=str, default=None, help="Suite display name for --db")
    p_imp.add_argument("--mapping", type=Path, default=None, help="Path to excel_mapping.json")
    p_imp.add_argument("--sheet", type=str, default=None, help="Sheet name (default: first sheet)")
    p_imp.add_argument("--header-row", type=int, default=None, help="1-based Excel header row number")
    p_imp.add_argument("--col-id", type=str, default=None, help="ID column letter or header name")
    p_imp.add_argument("--col-question", type=str, default=None, help="Question column letter or header name")
    p_imp.add_argument("--col-expected-answer", type=str, default=None, help="Expected answer column")
    p_imp.add_argument("--col-expected-behavior", type=str, default=None, help="Expected behavior column")
    p_imp.add_argument("--col-expected-source", type=str, default=None, help="Expected source/citation column")
    p_imp.add_argument("--col-remarks", type=str, default=None, help="Remarks/notes column")
    p_imp.add_argument("--group-blank-id", action="store_true", help="Attach rows with blank ID as follow-up turns")
    p_imp.set_defaults(func=cmd_import)

    p_upd = sub.add_parser("update-xlsx", help="Write eval results back into a copy of the original .xlsx")
    p_upd.add_argument("template", type=Path, help="Original input .xlsx workbook")
    p_upd.add_argument("results", type=Path, nargs="?", default=None, help="Results JSON path (if not using --db)")
    p_upd.add_argument("-o", "--output", type=Path, required=True, help="Output .xlsx path")
    p_upd.add_argument("--db", type=Path, default=None, help="SQLite DB path (ask_workbench.db)")
    p_upd.add_argument("--suite-id", type=str, default=None, help="Eval suite ID in --db")
    p_upd.add_argument("--job-id", type=str, default=None, help="Optional historical run job_id in --db")
    p_upd.add_argument("--run-index", type=int, default=None, help="Optional 1-based iteration index for multi-run jobs")
    p_upd.add_argument("--mapping", type=Path, default=None, help="Path to excel_mapping.json")
    p_upd.add_argument("--sheet", type=str, default=None, help="Sheet name")
    p_upd.add_argument("--header-row", type=int, default=None, help="1-based header row number")
    p_upd.add_argument("--col-id", type=str, default=None, help="ID column letter or header name")
    p_upd.add_argument("--col-question", type=str, default=None, help="Question column")
    p_upd.add_argument("--col-actual-answer", type=str, default=None, help="Target column for actual answer")
    p_upd.add_argument("--col-actual-sources", type=str, default=None, help="Target column for retrieved sources")
    p_upd.add_argument("--col-status", type=str, default=None, help="Target column for status")
    p_upd.add_argument("--col-review-comment", type=str, default=None, help="Target column for judge review comment")
    p_upd.add_argument("--group-blank-id", action="store_true", help="Match blank-ID follow-up rows to previous ID")
    p_upd.set_defaults(func=cmd_update_xlsx)

    p_exp = sub.add_parser("export", help="Export eval results from DB or JSON to UTF-8-BOM CSV")
    p_exp.add_argument("results", type=Path, nargs="?", default=None, help="Results JSON path (if not using --db)")
    p_exp.add_argument("--db", type=Path, default=None, help="SQLite DB path (ask_workbench.db)")
    p_exp.add_argument("--suite-id", type=str, default=None, help="Eval suite ID in --db")
    p_exp.add_argument("--job-id", type=str, default=None, help="Optional historical run job_id in --db")
    p_exp.add_argument("--run-index", type=int, default=None, help="Optional 1-based iteration index for multi-run jobs")
    p_exp.add_argument("-o", "--output", type=Path, required=True, help="Output .csv path")
    p_exp.set_defaults(func=cmd_export)

    args = parser.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
