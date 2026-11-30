---
name: ask-ask-something
description: Use when onboarding an AI agent or chatbot to Eval testing, importing Excel test sheets into the AskAsk* SQLite DB, running concurrent multi-turn LLM-as-a-Judge evaluations, debugging failing agent turns, analyzing multi-run stability (pass@N / pass^N), comparing historical runs, or running post-change regression tests across sbx/dev/uat/prod environments
---

# AskAsk* — AI Agent Eval & Regression Methodology

## Overview

End-to-end Eval methodology for any HTTP/SSE AI agent (AskHR, AskLegal, AskIT, etc.) across environments (`sbx`, `dev`, `uat`, `prod`): store Eval Suites, cases, domain rubrics, and non-overwriting run history in a single SQLite store (`ask_workbench.db`), run concurrent multi-turn evaluations with Gemini LLM-as-a-Judge (`PASS=1.0`, `PARTIAL=0.5`, `FAIL=0.0`), measure reliability across any `N` repeated runs (`mean ± stddev`, `pass@N`, `pass^N`, flaky detection), diagnose failing turns, enforce full regression gates after every change, and round-trip results back into the original `.xlsx` workbook or CSV.

> All execution, Excel parsing/write-back, and SQLite persistence live in core backend modules (`ask_workbench.eval_runner`, `ask_workbench.xlsx_codec`, `ask_workbench.eval_service`, `ask_workbench.ask_workbench_db`) — **not** in skill-local scripts.

**When invoked as `/ask-ask-something` without a specific task**, present the 5 capabilities below and ask which step the user wants to start with:
1. **Import Excel Test Sheet** (`import_xlsx_suite` host tool, UI **Import .xlsx**, or `ask-eval-xlsx import`)
2. **Onboard New Eval Suite** (configure endpoint + domain rubric via `create_or_update_eval_suite` in SQLite DB)
3. **Run Concurrent & Multi-Run Eval** (`run_eval_check(runs=N)` host tool, UI **Run Test (1x / 5x / 10x / custom N)**, or `ask-eval-run --runs N`)
4. **Debug Failing Cases & Run Regression** (turn replay → targeted `runs=N` stability check → Run Comparison → full regression gate)
5. **Export Results Back to Excel / CSV** (UI **Export .xlsx** / **Export CSV** or `ask-eval-xlsx update-xlsx` / `export`)

## Single Source of Truth (SQLite DB — Never Pollute Target Repos)

All Eval Suites, Test Cases, Judge Rubrics, Endpoint Configs, Immutable Run Snapshots, Multi-Run Iterations, Logs, and `.xlsx` Templates live inside the **AskAsk* Workbench SQLite store**:

```text
app/agent-service/.data/
├── ask_workbench.db       # SQLite WAL SSOT (projects, environments, eval_suites, eval_cases, eval_runs, eval_run_results, eval_run_logs)
├── templates/<suite>.xlsx # Stored original workbooks for format-preserving write-back
└── exports/               # Generated CSV / updated .xlsx exports
```

**CRITICAL RULE:** NEVER create, write, or commit `scripts/uat/*`, `.json`, `.csv`, or `.xlsx` eval files inside any target agent repository (`sbx`, `dev`, `uat`, or `prod`). Target repos should contain only service code! (Use the Workbench **Scan Legacy `scripts/uat/`** action or `POST /api/projects/{id}/eval/import-legacy` only to ingest existing legacy files read-only into SQLite.)

## Onboarding & Excel Import

1. **Inspect / Import Excel into SQLite DB:**
   - **AskAsk* Host Tool:** Call `import_xlsx_suite(xlsx_path=..., suite_name=..., env=...)` (or `create_or_update_eval_suite` + `upsert_eval_cases`).
   - **Workbench UI:** Click **Import .xlsx** in the Eval header / Export menu.
   - **Backend CLI:** Run `uv run ask-eval-xlsx inspect <file.xlsx>` to inspect sheets/headers/columns, then `uv run ask-eval-xlsx import <file.xlsx> --db <ask_workbench.db> --project <project_id> --env dev --suite-name "<name>"`.
   - Never transcribe 50+ Excel rows manually.
2. **Configure Endpoint & Rubric:**
   - Inspect the target agent's chat route and configure the Eval Suite's `config` (`endpoint`, `auth`, `request`, `response`, `judge`, `concurrency: 100`) and domain `rubric_md` in SQLite via `create_or_update_eval_suite` (or the Suite Modal in UI).
3. **Smoke-Test First:**
   - Run a 1-case smoke test (`run_eval_check(limit=1)` or `ask-eval-run --limit 1`) before scaling to the full suite or high `N`.

## Arbitrary N-Run Reliability & Historical Snapshots

Single runs can mask LLM/RAG non-determinism. AskAsk* supports repeating any suite or targeted subset an arbitrary **`N` times (`N >= 1`, never hardcoded to 5x)** while preserving every run as an immutable historical snapshot (`job_id` + `run_index`):

- **Metrics Computed Per Multi-Run Job:**
  - **Mean Score ± StdDev (`score_pct ± stddev_score_pct`)**: Average score across the `N` iterations and dispersion across runs.
  - **`pass@N` (`pass_at_k_pct`)**: Share of cases that passed at least once across the `N` iterations (capability ceiling).
  - **`pass^N` (`pass_all_k_pct`)**: Share of cases that passed **all** `N` iterations consistently (production reliability).
  - **Flaky Count (`flaky_count`)**: Cases exhibiting both `PASS` and non-`PASS` outcomes across iterations, inspectable per-iteration (`R1..RN`) in the UI or `get_eval_case_detail(job_id=...)`.
- **Non-Overwriting History & Pinning:**
  - Every evaluation creates a new snapshot keyed by `(job_id, run_index, case_id)` with optional `git_sha` metadata.
  - Auto-pruning keeps the latest **30 unpinned runs** per suite; **pinned runs are exempt** from pruning (`PATCH /api/projects/{id}/eval/suites/{suite_id}/runs/{job_id}`).
  - Compare any two historical runs (`Runs History -> Compare Runs` or `GET .../runs/compare?base_job_id=...&target_job_id=...`) to list per-case regressions and improvements.

## Mandatory Eval Debug & Regression Loop

1. **Baseline:** Call `get_eval_summary` / run `run_eval_check(case_ids="")` to establish a baseline score and identify `FAIL`/`PARTIAL` case IDs.
2. **Diagnose:** Call `get_eval_case_detail(case_id=...)` to inspect `behavior_check`, `answer_check`, iteration variance (`iterations`), and `raw_response.sources` (RAG gap vs. prompt rule vs. multi-turn context vs. rubric ambiguity). Use `compare_envs(source_env=..., target_env=...)` when behavior differs across `sbx` / `dev` / `uat` / `prod`.
3. **Targeted Fix:** Edit code/prompt/retrieval in the target repo, then re-test **only** failing IDs (`run_eval_check(case_ids="Q1,E003")`; use `turn=N` to replay earlier turns from SQLite without re-running turns `1..N-1`).
4. **Multi-Run Stability Check:** Run `run_eval_check(case_ids="...", runs=N)` (e.g. `runs=5` or `runs=10`, or whatever `N` confidence demands) and check `pass^N` and `flaky_count` to confirm the fix holds under LLM/RAG non-determinism.
5. **REGRESSION GATE (Required After Every Change):** Prompt and retrieval tweaks frequently break unrelated questions. **Always run the full Eval Suite (`run_eval_check(case_ids="")`) after every change** and compare against your baseline run snapshot before handing off to the user to Deploy / Promote.
6. **Sign-off Export:** Use UI **Export .xlsx** / **Export CSV** (CSV includes a `Run` column for all `N` iterations; XLSX writes back a selected `run_index` while preserving all tabs, styles, borders, and merges), or run `ask-eval-xlsx update-xlsx` / `export`.

## Host Tools & Backend CLI Reference

Prefer **AskAsk* Host Tools** inside the Workbench agent session, or run the backend entrypoints from `app/agent-service`:

| Task | Host Tool / Backend CLI |
| :--- | :--- |
| **Inspect Excel** | `uv run ask-eval-xlsx inspect <file.xlsx>` |
| **Import Excel → DB** | `import_xlsx_suite(...)` or `uv run ask-eval-xlsx import <file.xlsx> --db <db> --project <id> --env dev --suite-name "<name>"` |
| **Full Eval / Regression** | `run_eval_check(case_ids="")` or `uv run ask-eval-run --db <db> --suite-id <suite_id>` |
| **Debug specific turn** | `run_eval_check(case_ids="T001", turn=3)` or `... --id T001 --turn 3` |
| **Arbitrary N-run check** | `run_eval_check(case_ids="T001", runs=N)` or `... --id T001 --runs N` |
| **Inspect past snapshot** | `get_eval_summary(job_id=...)` / `get_eval_case_detail(case_id=..., job_id=...)` |
| **Write back to Excel** | `uv run ask-eval-xlsx update-xlsx <orig.xlsx> --db <db> --suite-id <suite_id> [--run-index K] -o <updated.xlsx>` |
| **Export CSV (All Runs)** | `uv run ask-eval-xlsx export --db <db> --suite-id <suite_id> [-j <job_id>] -o <eval_results.csv>` |

## Common Mistakes

| Mistake | Fix |
| :--- | :--- |
| Writing `scripts/uat/*.json` or `.xlsx` into target repos | Store all suites, cases, configs, rubrics, and results in `ask_workbench.db` via host tools or CLI `--db`. |
| Stopping after a single `PASS` on a fixed case | Run `runs=N` (e.g., `5` or `10`) to verify `pass^N`, then run the **full regression suite** and compare snapshots. |
| Hardcoding domain rules in backend Python code | Put domain rules in the Eval Suite's `rubric_md` and endpoint settings in `config_json`. |
| Hand-copying Excel rows | Use `import_xlsx_suite` or `ask-eval-xlsx inspect` + `import`. |
