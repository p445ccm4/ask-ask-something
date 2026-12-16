# App-Wide Settings & Single Eval Concurrency Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove all per-suite concurrency configuration from AskAsk*, store a single app-wide `eval_concurrency` (default `50`) and `theme` (`"light" | "dark" | "system"`) in SQLite `ask_workbench.db`, and expose both in a new `AppSettingsModal` in the UI.

**Architecture:** `AskWorkbenchDB` gains an `app_settings` key-value table with idempotent startup migration that seeds `eval_concurrency=50` and `theme="system"` and strips `"concurrency"` from every `eval_suites.config_json` row (and on future suite writes). FastAPI exposes `GET /api/settings` and `PATCH /api/settings`, `load_suite_eval_config()` reads `app_settings.eval_concurrency` (ignoring any suite key), and the Next.js frontend consolidates the `HeaderBar` theme dropdown into a left-tabbed `AppSettingsModal` (`Cancel` / `Save`) synced with `localStorage` and `WorkbenchSettingsModal`.

**Tech Stack:** Python 3.12, FastAPI, Pydantic, SQLite WAL, Pytest, Next.js (App Router), React, TypeScript, Tailwind CSS v4, `lucide-react`, Node test runner.

**Spec:** `docs/superpowers/specs/2026-12-16-app-settings-eval-concurrency-design.md`

## Global Constraints

- Default `eval_concurrency` is `50` (valid range `1..200`); default `theme` is `"system"` (`"light" | "dark" | "system"`).
- Per-suite `"concurrency"` must be completely removed/stripped on DB migration and on `eval_suites` writes, and ignored by `load_suite_eval_config()` and `SuiteModal`.
- `AskWorkbenchDB` migrations must be idempotent and backwards-compatible with the active Blue/Green prod slot before cutover.
- UI follows `company-web-ui-standard` (`lucide-react` icons, `Cancel` / `Save` on AskAsk* config modals, `.skeleton` / `Loader2`, no Unicode emojis).
- Never run `npm run build` in the root checkout; run it only in `.worktrees/feat-app-settings-eval-concurrency`.

## Review Focus

- Legacy `eval_suites.config_json` containing `"concurrency": 10.0` (e.g. AskHR) or `"concurrency": 100` (AskLegal) must be stripped on migration and never re-written by `SuiteModal`, `upsert_suite`, or `import-legacy`.
- `PATCH /api/settings` with invalid `eval_concurrency` (`0`, `-5`, `201`, non-integer) or invalid `theme` must return `422` without mutating DB state.
- `run_eval_check` (AI Assistant) without explicit `concurrency` must use `app_settings.eval_concurrency` (not a hardcoded `10` or `25` fallback), while explicit `concurrency=N` per-call override still works.
- Initial HTML render in `layout.tsx` must stay flicker-free via `localStorage` (`ag-workbench-theme`) synced with `GET /api/settings` and `PATCH /api/settings`.
- Changing Light/Dark inside `WorkbenchSettingsModal` (AI Assistant drawer) must persist to both `localStorage` and `PATCH /api/settings`.

---

### Task 1: DB `app_settings` Schema, Suite Concurrency Stripping & Migration

**Files:**
- Modify: `app/agent-service/src/ask_workbench/ask_workbench_db.py`
- Test: `app/agent-service/tests/test_app_settings_and_concurrency.py`

- [ ] **Step 1: Write failing DB tests** for default `app_settings` (`eval_concurrency=50`, `theme="system"`), `update_app_settings` validation & persistence, legacy DB migration stripping `eval_suites.config_json["concurrency"]`, and `upsert_suite` stripping `"concurrency"`.
- [ ] **Step 2: Run pytest on the new test file** to verify failure (`pytest tests/test_app_settings_and_concurrency.py -v`).
- [ ] **Step 3: Implement DB changes in `ask_workbench_db.py`:**
  - Add constants `DEFAULT_EVAL_CONCURRENCY = 50`, `MIN_EVAL_CONCURRENCY = 1`, `MAX_EVAL_CONCURRENCY = 200`, `VALID_THEMES = ("light", "dark", "system")`, `DEFAULT_THEME = "system"`.
  - Add `strip_suite_concurrency(config: dict[str, Any] | None) -> dict[str, Any]` helper used in `upsert_suite` (both update and insert paths) and migration.
  - Create `app_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at REAL NOT NULL)` in `_init_schema()` and seed defaults if missing.
  - In `_migrate_existing_tables_locked()`, idempotently strip `"concurrency"` from `eval_suites.config_json`.
  - Add `get_app_settings() -> dict[str, Any]`, `update_app_settings(*, eval_concurrency: int | None = None, theme: str | None = None) -> dict[str, Any]`, and `get_eval_concurrency() -> int`.
- [ ] **Step 4: Run pytest** and verify all DB tests pass.
- [ ] **Step 5: Commit Task 1**.

---

### Task 2: Backend `/api/settings` Endpoints & Eval Runner / Agent Runner Wiring

**Files:**
- Modify: `app/agent-service/src/ask_workbench/main.py`
- Modify: `app/agent-service/src/ask_workbench/eval_runner.py`
- Modify: `app/agent-service/src/ask_workbench/agent_runner.py`
- Test: `app/agent-service/tests/test_app_settings_and_concurrency.py`

- [ ] **Step 1: Write failing API & runner tests** for:
  - `GET /api/settings` returning `{"eval_concurrency": 50, "theme": "system"}`
  - `PATCH /api/settings` updating `eval_concurrency` & `theme`, rejecting out-of-range (`0`, `201`) and invalid theme (`"sepia"`) with `422`
  - `eval_runner.load_suite_eval_config(db=db, suite_id=...)` ignoring any suite-level `"concurrency"` and using `db.get_eval_concurrency()` (and reflecting updated `PATCH /api/settings` values)
  - `agent_runner` `run_eval_check` using `app_settings.eval_concurrency` when `concurrency=None` (even when `runs >= 25`) and honoring explicit `concurrency=25` when passed.
- [ ] **Step 2: Run pytest** to verify the new tests fail.
- [ ] **Step 3: Implement backend API & runner updates:**
  - `main.py`: Add `UpdateAppSettingsRequest` Pydantic model (`eval_concurrency: int | None = Field(default=None, ge=1, le=200)`, `theme: Literal["light", "dark", "system"] | None = None`) and `GET /settings` + `PATCH /settings` routes (plus `/api/settings` compatibility—check how FastAPI prefixing works in `main.py`!).
  - `eval_runner.py`: Set `DEFAULT_CONCURRENCY = 50`. In `load_suite_eval_config()`, strip `"concurrency"` from `user_cfg` when loading from `resolved_db` and set `cfg["concurrency"] = resolved_db.get_eval_concurrency()`.
  - `agent_runner.py`: Remove the `if effective_concurrency is None and runs >= 25:` block that fell back to `10` and forced `25`.
- [ ] **Step 4: Run full backend `pytest -q`** and verify all tests pass.
- [ ] **Step 5: Commit Task 2**.

---

### Task 3: Frontend `ProjectsProvider`, `AppSettingsModal`, `HeaderBar`, `SuiteModal` & `ProjectWorkbenchView`

**Files:**
- Create: `app/web/src/components/AppSettingsModal.tsx`
- Create: `app/web/src/lib/appSettings.ts`
- Test: `app/web/src/lib/appSettings.test.mjs`
- Modify: `app/web/src/lib/types.ts`
- Modify: `app/web/src/components/ProjectsProvider.tsx`
- Modify: `app/web/src/components/HeaderBar.tsx`
- Modify: `app/web/src/components/SuiteModal.tsx`
- Modify: `app/web/src/components/ProjectWorkbenchView.tsx`

- [ ] **Step 1: Write failing unit tests** in `app/web/src/lib/appSettings.test.mjs` for concurrency validation/clamping (`1..200`, non-integer, empty) and theme normalization.
- [ ] **Step 2: Run node test** to verify it fails.
- [ ] **Step 3: Implement `appSettings.ts`, `types.ts`, and `ProjectsProvider.tsx`:**
  - Fetch `GET /api/settings` in `ProjectsProvider`, store `evalConcurrency`, sync DB `theme` to `localStorage` (`ag-workbench-theme`) + state, provide `saveAppSettings({ eval_concurrency, theme })` and `setThemePreference(next)` (which also calls `PATCH /api/settings` so `WorkbenchSettingsModal` stays synced).
- [ ] **Step 4: Implement `AppSettingsModal.tsx` and update `HeaderBar.tsx`, `SuiteModal.tsx`, `ProjectWorkbenchView.tsx`:**
  - `AppSettingsModal.tsx`: Left-tabbed modal (`Appearance` + `Eval Runner`), Theme cards (`Light`, `Dark`, `System`), Default Concurrency numeric input + preset chips (`10`, `25`, `50`, `100`) + helper note (applies to new runs; parallel env runs share quota), `Cancel` + `Save` footer with `Loader2` spinner on save.
  - `HeaderBar.tsx`: Replace the Theme dropdown with a **Settings** gear button opening `AppSettingsModal`.
  - `SuiteModal.tsx`: Add `"concurrency"` to `LEGACY_REMOVED_CONFIG_KEYS`.
  - `ProjectWorkbenchView.tsx`: Ensure `onChangeTheme` updates DB + `localStorage` via `setThemePreference`.
- [ ] **Step 5: Run `npx tsc --noEmit`, `npm run lint`, and `node --experimental-strip-types --test src/lib/*.test.mjs`**.
- [ ] **Step 6: Commit Task 3**.

---

### Task 4: Full Verification (Worktree Build + Backend & Frontend Suites)

- [ ] **Step 1: Run full backend test suite** in `.worktrees/feat-app-settings-eval-concurrency/app/agent-service`: `.venv/bin/pytest -q`.
- [ ] **Step 2: Run full frontend checks & production build** in `.worktrees/feat-app-settings-eval-concurrency/app/web`: `npx tsc --noEmit && npm run lint && node --experimental-strip-types --test src/lib/*.test.mjs && npm run build`.
- [ ] **Step 3: Check `git status`** inside the worktree and main checkout to confirm clean state (no dirty `uv.lock`, no untracked artifacts).
