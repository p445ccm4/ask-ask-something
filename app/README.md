# AskAsk* Workbench (`app/`)

Web UI and Antigravity SDK backend living alongside the `ask-ask-something` plugin (`plugin.json` + `skills/`).

## Architecture

- **`app/vendor/antigravity-workbench/`** (Git submodule: `p445ccm4/antigravity-workbench`):
  - Provides the reusable `ag-workbench` Python package (`ApprovalBroker`, `AuthLoginManager`, SQLite WAL `ConversationStore`, `ActiveTurnRegistry`, `WorkspaceLockRegistry`, `create_workbench_router` with multi-root `WorkspaceContext.extra_paths` support, slash commands & skill discovery, execution policies) and React UI components (`AgentWorkbench`, `AuthLoginModal`, `ApprovalCard`, `ExecutionModeToggle`, `MarkdownContent`, `useAgentWorkbench`, `backendClient`).
- **`app/agent-service/`** (FastAPI + `google-antigravity`, port `8000`):
  - **SQLite SSOT & Core Eval Engine**:
    - `ask_workbench.ask_workbench_db`: SQLite WAL store (`projects`, `environments`, `eval_suites`, `eval_cases`, `eval_runs`, `eval_run_results` keyed by `(job_id, run_index, case_id)`, `eval_run_logs`) with multi-run statistics (`mean_score_pct`, `stddev_score_pct`, `pass_at_k`, `pass_all_k`, `flaky_count`), immutable snapshots, pin-aware pruning (latest 30 unpinned runs retained), and run comparison.
    - `ask_workbench.xlsx_codec` (CLI: `ask-eval-xlsx`): Zero-dependency `.xlsx` reader, DB importer, format-preserving `.xlsx` write-back, and multi-run CSV exporter.
    - `ask_workbench.eval_runner` (CLI: `ask-eval-run`): Concurrent multi-turn HTTP/SSE runner + Gemini LLM-as-a-Judge supporting arbitrary `--runs N` iterations.
    - `ask_workbench.eval_service`: Background eval job orchestration, real-time SSE log streaming, active job cancellation, and DB persistence.
  - Mounts `create_workbench_router` from `ag-workbench` with AskAsk*-specific host tools (`list_eval_suites`, `get_eval_summary`, `query_eval_cases`, `get_eval_case_detail`, `create_or_update_eval_suite`, `upsert_eval_cases`, `import_xlsx_suite`, `run_eval_check`, `get_git_diff`, `compare_envs`). When multiple environments (`sbx`, `dev`, `uat`, `prod`) are configured, all repo paths are mounted as editable roots (`LocalAgentConfig.workspaces`).
  - Enforces 4 execution modes (`read_only`, `ask_before_fix` via `ApprovalBroker`, `sandboxed_auto` via `RunCommandConfig(enable_sandbox=True)`, `unsandboxed_auto` without Linux sandbox) while keeping human-only deployments via the UI Deploy / Promote modal.
  - Provides a **human-only** `deploy_service` triggered strictly from the UI (`git push origin main` scoped to the active service directory; supports environment promotion while protecting `src/config.py`).
- **`app/web/`** (Next.js App Router + BFF, port `3000`):
  - Uses `useAgentWorkbench`, `AgentWorkbench`, and `AuthLoginModal` from `app/vendor/antigravity-workbench/ui/src/`.
  - `EvalDashboard` supports arbitrary N-run execution (`1x`, `3x`, `5x`, `10x`, or custom `N` up to `1000`), `Mean ± StdDev`, `Pass@N`, `Pass^N`, flaky case badges, interactive `R1..RN` iteration inspection, archived run snapshot viewing, run pinning/deletion, active job cancellation, SSE reconnect on refresh, and side-by-side Run Comparison.
  - Proxies workbench endpoints through `/api/workbench/[...path]` and AskAsk* endpoints (`/api/health`, `/api/projects/*`, `/api/eval/*`, `/api/workspaces/*`) through `/api/[[...path]]` so a single port (`3000`) serves the entire app in Cloud Shell Web Preview.

## First-Time Setup on Cloud Shell

If you just cloned this repository, ensure the submodule is initialized (`git submodule update --init --recursive`) and complete these one-time steps before running Eval suites or using the Maintainer Agent:

1. **Verify prerequisites** (`uv`, Node.js/`npm`, and `gcloud` CLI):
   ```bash
   command -v uv || curl -LsSf https://astral.sh/uv/install.sh | sh
   node -v && npm -v && gcloud --version
   ```
   *(Cloud Shell includes `node`, `npm`, `gcloud`, and `sudo` for the `/tmp` bind mounts in `setup_mounts.sh`.)*

2. **Authenticate `gcloud` and Vertex AI ADC** (used by `google-antigravity`, the Vertex AI LLM-as-a-Judge, and `gcloud-id-token` Eval targets; you can also sign in interactively from the Workbench UI modal when credentials expire):
   ```bash
   gcloud auth login
   gcloud auth application-default login
   gcloud config set project your-gcp-project-id
   ```

3. **Create `app/agent-service/.env`** (this file is gitignored):
   ```bash
   cp app/agent-service/.env.example app/agent-service/.env
   ```
   Edit `app/agent-service/.env` and set `VERTEX_PROJECT_ID=your-gcp-project-id` (and optionally `DEFAULT_WORKSPACES_JSON`):
   ```env
   VERTEX_PROJECT_ID=your-gcp-project-id
   VERTEX_LOCATION=global
   AGENT_MODEL=
   DEFAULT_WORKSPACES_JSON='[{"id":"sample-dev","name":"Sample Agent (DEV)","path":"/path/to/dev-repo/sample-agent-service","uat_path":"/path/to/uat-repo/sample-agent-service","env":"dev"}]'
   ```

4. **Start the Workbench:**
   From the repository root:
   ```bash
   ./app/dev.sh
   # or production mode (no hot-reload):
   ./app/prod.sh
   ```
   `dev.sh` / `prod.sh` automatically runs `setup_mounts.sh` to bind-mount `.venv`, `node_modules`, `.next`, and caches onto `/tmp` (preserving `/home` disk quota), installs dependencies on first run, starts FastAPI on `127.0.0.1:8000`, and starts Next.js on `0.0.0.0:3000`. In Cloud Shell, open **Web Preview → Preview on port 3000**.

5. **Add a target agent repo and onboard an Eval Suite:**
   - If you left `DEFAULT_WORKSPACES_JSON` empty, click **`+ New Project`** in the UI header to register your local agent repository path(s) across `sbx` / `dev` / `uat` / `prod`.
   - Click **Import .xlsx** (or invoke `/ask-ask-something`, or click **Scan Legacy `scripts/uat/`**) to store your Eval Suite, cases, template workbook, endpoint config, and domain rubric in SQLite (`ask_workbench.db`). Target repos stay untouched.
   - **Target endpoint access:**
     - **Cloud Run (`gcloud-id-token`):** Your `gcloud` user must have `roles/run.invoker` on the target Cloud Run service.
     - **Bearer / Header auth (`bearer-env` / `header-env`):** Export the required token env var (e.g. `export BEARER_TOKEN=...`) in the shell before launching `./app/dev.sh`.
     - **Private / intranet URLs:** Public Cloud Shell cannot reach private `10.x.x.x` intranet endpoints; run from a host with network access or point the Eval Suite endpoint at a reachable Cloud Run endpoint.

## Running Tests

```bash
# Python backend tests
cd app/agent-service && UV_PYTHON_INSTALL_DIR=/tmp/uv-python uv run pytest -v

# Next.js lint & production build
cd app/web && npm run lint && npm run build
```
