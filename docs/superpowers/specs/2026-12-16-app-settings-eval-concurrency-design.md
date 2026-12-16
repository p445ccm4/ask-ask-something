# App-Wide Settings & Single Eval Concurrency Design

**Date:** 2026-12-16
**Size:** Small change (DB schema/migration + FastAPI `/api/settings` + eval runner wiring + App Settings UI modal)

## Intent & Why

Remove legacy per-suite concurrency overrides (such as AskHR's stored `10.0` in `ask_workbench.db`) and establish a single, app-wide default concurrency (`50`) stored in SQLite alongside the Light / Dark / System theme preference in a new **App Settings** modal.

## Goals, Non-Goals & Anti-Goals

- **Goals:**
  - Persist `eval_concurrency` (default `50`) and `theme` (`"light" | "dark" | "system"`, default `"system"`) in SQLite (`ask_workbench.db`).
  - Remove per-suite concurrency storage/resolution completely so UI runs, AI Assistant (`run_eval_check`), and CLI `--db` runs all use the single global setting.
  - Consolidate the `HeaderBar` theme selector into an **App Settings** modal styled after `SuiteModal` / `ProjectConfigForm` (`Cancel` / `Save`).
  - Auto-migrate production `ask_workbench.db` safely on slot startup under Blue-Green deployment.
- **Non-Goals:**
  - Multi-user or per-browser concurrency preferences, or per-suite concurrency overrides.
  - Changing `antigravity-workbench`'s instant-apply `WorkbenchSettingsModal` interaction model.
- **Anti-Goals:**
  - Allowing legacy imports (`import-legacy`), `SuiteModal`, or `create_or_update_eval_suite` to write `"concurrency"` back into `eval_suites.config_json`.
  - Breaking the active Blue/Green slot during shared-DB migration before cutover.

## Approaches Considered

1. **Single DB-backed `app_settings` + `Cancel / Save` App Settings modal (Chosen):**
   - Stores `eval_concurrency` and `theme` in SQLite, mirrors `theme` to `localStorage` (`ag-workbench-theme`) for flicker-free initial paint in `layout.tsx`, and matches `ask-ask-something`'s existing `Cancel / Save` modal pattern while keeping `antigravity-workbench`'s `WorkbenchSettingsModal` instant-apply for local AI-drawer preferences.
2. **`localStorage`-only UI setting (Rejected):**
   - AI Assistant (`run_eval_check`) and CLI runs would not share the UI setting, and legacy `"concurrency": 10.0` rows in `eval_suites` would still need DB cleanup.
3. **Force `WorkbenchSettingsModal` in `antigravity-workbench` to `Cancel / Save` (Rejected):**
   - Degrades instant local toggles (model, mode, sound alerts) and unnecessarily modifies the shared submodule.

## Automatic Prod Migration & Constraints

- `AskWorkbenchDB.__init__()` runs `_init_schema()` → `_migrate_existing_tables_locked()` on FastAPI boot (`create_app()`), which runs automatically when `deploy-ask.sh` starts the inactive Blue/Green slot against shared `/home/jupyter/ask-shared/data/ask_workbench.db` (after online backup and verifying no `eval_runs` row is `running`).
- Creating `app_settings` (`CREATE TABLE IF NOT EXISTS`) and stripping `"concurrency"` from `eval_suites.config_json` is additive and backwards-compatible with the still-active outgoing slot prior to proxy cutover.

## Architecture & Changes

1. **Database (`app/agent-service/src/ask_workbench/ask_workbench_db.py`):**
   - Add table `app_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at REAL NOT NULL)` and seed `eval_concurrency = 50` and `theme = "system"` if missing.
   - Add helpers `get_app_settings()`, `update_app_settings(...)`, and `get_eval_concurrency() -> int`.
   - In `_migrate_existing_tables_locked()`, idempotently strip `"concurrency"` from all `eval_suites.config_json` rows; also strip `"concurrency"` inside suite create/update writes (`upsert_eval_suite` / `update_eval_suite`).
2. **Backend API (`app/agent-service/src/ask_workbench/main.py`):**
   - Add `GET /api/settings` returning `{ "eval_concurrency": int, "theme": "light" | "dark" | "system" }`.
   - Add `PATCH /api/settings` validating `eval_concurrency` (`1 <= int <= 200`) and `theme` (`"light" | "dark" | "system"`).
3. **Eval Execution (`eval_runner.py`, `eval_service.py`, `agent_runner.py`):**
   - Set `DEFAULT_CONCURRENCY = 50` in `eval_runner.py`.
   - Update `load_suite_eval_config()` to ignore any suite-level `concurrency` and read `resolved_db.get_eval_concurrency()` (falling back to `DEFAULT_CONCURRENCY = 50`).
   - Remove the `or 10` / `25` concurrency override block in `agent_runner.py` (`run_eval_check`) so AI-triggered runs use the DB setting unless explicitly overridden per call.
   - Keep explicit one-off CLI `--concurrency` / API `req.concurrency` overrides working if passed directly, while UI Run/Rerun omits them.
4. **Frontend (`HeaderBar.tsx`, `AppSettingsModal.tsx`, `ProjectsProvider.tsx`, `SuiteModal.tsx`, `ProjectWorkbenchView.tsx`):**
   - `ProjectsProvider` fetches `GET /api/settings` on mount, syncs `theme` with `localStorage` (`ag-workbench-theme`) so `THEME_INIT_SCRIPT` stays flicker-free, and exposes `evalConcurrency` + `saveAppSettings`.
   - `HeaderBar` replaces the standalone Theme dropdown with a **Settings** (gear) button opening `AppSettingsModal` (left-nav tabs: `Appearance` and `Eval Runner`; presets `10 / 25 / 50 / 100` + numeric input `1–200`; helper note that changes apply to new runs and simultaneous env runs share quota; `Cancel` / `Save` footer).
   - `ProjectWorkbenchView` wires `AgentWorkbench`'s `onChangeTheme` to also persist via `PATCH /api/settings` + `localStorage` so AI-drawer theme changes stay synced.
   - `SuiteModal` adds `"concurrency"` to `LEGACY_REMOVED_CONFIG_KEYS`.

## Verification

- Backend: `(cd app/agent-service && .venv/bin/pytest -q)` covering `app_settings` schema/migration, `/api/settings` validation, suite `"concurrency"` stripping, and `load_suite_eval_config()` using `eval_concurrency`.
- Frontend: `npx tsc --noEmit`, `npm run lint`, unit tests, and `npm run build` (using an isolated worktree if `dev.sh` is running in the main checkout).
