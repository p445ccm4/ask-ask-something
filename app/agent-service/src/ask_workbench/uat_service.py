"""Backward-compatible re-export module for ask_workbench.eval_service."""

from .eval_service import (
    EvalJob,
    EvalRunRequest,
    EvalService,
    EvalSummaryStats,
    UatJob,
    UatRunRequest,
    UatService,
    UatSummaryStats,
    compute_summary,
)

__all__ = [
    "EvalJob",
    "EvalRunRequest",
    "EvalService",
    "EvalSummaryStats",
    "UatJob",
    "UatRunRequest",
    "UatService",
    "UatSummaryStats",
    "compute_summary",
]
