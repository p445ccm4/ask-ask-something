# AskAsk* Workbench (`app/`)

Web UI and Antigravity SDK backend living alongside the `ask-ask-something` plugin (`plugin.json` + `skills/`).

## Architecture

- **`app/vendor/antigravity-workbench/`** (Git submodule, relative URL `../antigravity-workbench`):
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

If you just cloned this repository, ensure the submodule is initialized (`git -c protocol.gcs.allow=always submodule update --init --recursive`) and complete these one-time steps before running Eval suites or using the Maintainer Agent:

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

## Running on Google Cloud Workbench (Standard & VPC-SC / Offline)

Google Cloud Workbench proxies ports via `jupyter-server-proxy` under `/proxy/absolute/<port>/`, and typically provides ample local disk under `/home/jupyter`.

1. **Use local ext4 disk (not GCSFuse)**:
   Clone `ask-ask-something` onto local disk (for example `/home/jupyter/ask-ask-something`) using the `gcs` Git remote (requires [`git-gcs`](#install-git-gcs-prerequisite)):

   - **First-time clone from GCS** (includes the `app/vendor/antigravity-workbench` submodule):
     ```bash
     cd /home/jupyter
     git clone -o gcs gcs://bkt-vertexai-instance-code-gcp-prj-genai-sbx/michael-chan-genai/git/ask-ask-something
     cd ask-ask-something
     git -c protocol.gcs.allow=always submodule update --init --recursive
     ```
     *(If you already ran `git config --global protocol.gcs.allow always`, you can combine this into `git clone -o gcs --recurse-submodules gcs://bkt-vertexai-instance-code-gcp-prj-genai-sbx/michael-chan-genai/git/ask-ask-something`.)*
   - **Or add `gcs` to an existing checkout** and set it as the default remote:
     ```bash
     cd /home/jupyter/ask-ask-something
     git remote add gcs gcs://bkt-vertexai-instance-code-gcp-prj-genai-sbx/michael-chan-genai/git/ask-ask-something
     git fetch gcs
     git branch --set-upstream-to=gcs/main main
     git config remote.pushDefault gcs
     git config checkout.defaultRemote gcs
     git config --global protocol.gcs.allow always
     git submodule sync --recursive
     git submodule update --init --recursive
     ```

   Do **not** run directly from a GCSFuse mount — SQLite (`app/agent-service/.data/*.db`) and symlinks in `.venv` / `node_modules` can fail on FUSE.

2. **Skip `/tmp` bind mounts automatically**:
   When `CLOUD_SHELL` is unset and `$HOME` has `>= 8 GB` available, `app/setup_mounts.sh` automatically skips bind-mounting `$HOME/.cache`, `$HOME/.npm`, `.venv`, `node_modules`, and `.next` so existing local caches are preserved and `sudo mount --bind` is not needed. (Override with `ASK_USE_TMP_MOUNTS=true|false` if desired.)

3. **Automatic VPC-SC / Artifact Registry setup for `uv` and `npm`**:
   When running on Google Cloud Workbench (`IS_WORKBENCH_IMAGE=true`, `VERTEX_PRODUCT=WORKBENCH_INSTANCE`, `HOME=/home/jupyter`, `/opt/deeplearning`, or Jupyter markers), `app/setup_mounts.sh` sources `app/vendor/antigravity-workbench/scripts/artifact_registry.sh` to configure both Python (`uv`) and Node (`npm`) for Artifact Registry automatically:
   - **Python (`uv`)**: Installs `uv`, `keyring`, and `keyrings.google-artifactregistry-auth` if missing and creates `~/.config/uv/uv.toml` pointing to `UV_DEFAULT_INDEX` / `UV_INDEX_URL`, `pip config`, or the default UAT Python remote repo (`https://asia-east2-python.pkg.dev/gcp-prj-dat-mtb-uat-00/gcp-python-remote-repo-uat/simple`). Note that `uv sync` rewrites `app/agent-service/uv.lock` to the Artifact Registry index URL on Workbench; if `uv sync` only changed registry URLs (without dependency version changes), run `git checkout -- app/agent-service/uv.lock` before pulling or committing.
   - **Node (`npm`)**: Resolves the NPM registry from `NPM_REGISTRY` / `NPM_CONFIG_REGISTRY`, existing non-default `npm config get registry`, `gcloud artifacts repositories list --filter="format=NPM"`, or the default `https://asia-east2-npm.pkg.dev/gcp-prj-genai-sbx/npm-sbx/`, refreshes the short-lived `gcloud auth print-access-token` (`_authToken`), and temporarily rewrites `https://registry.npmjs.org` tarball URLs in `app/web/package-lock.json` during `npm install` (restoring both content and original mtime afterwards so `app/web/package-lock.json` stays clean in Git).

   Override defaults if your project uses different repositories:
   ```bash
   NPM_REGISTRY=https://<REGION>-npm.pkg.dev/<PROJECT>/<NPM_REMOTE_REPO>/ \
   UV_DEFAULT_INDEX=https://<REGION>-python.pkg.dev/<PROJECT>/<PYTHON_REMOTE_REPO>/simple \
     ./app/setup_mounts.sh
   ```

4. **Start with `/proxy/absolute/<port>` (`NEXT_PUBLIC_BASE_PATH`)**:
   `./app/dev.sh` and `./app/prod.sh` auto-detect Google Cloud Workbench and export:
   ```bash
   NEXT_PUBLIC_BASE_PATH=/proxy/absolute/3000
   ```
   Open in your browser:
   ```text
   https://<workbench-host>/proxy/absolute/3000/
   ```
   If you instead access the UI over an SSH tunnel at `/` (`ssh -L 3000:localhost:3000 ...`), override with an empty base path:
   ```bash
   NEXT_PUBLIC_BASE_PATH="" ./app/dev.sh
   ```

## Sync Code with the `gcs` Git Remote

Use the `gcs` Git remote (`gcs://bkt-vertexai-instance-code-gcp-prj-genai-sbx/michael-chan-genai/git/ask-ask-something` via `git-remote-gcs`) so standard `git pull` and `git push` work directly in VPC-SC / offline Workbench environments. Because `.gitmodules` uses the relative path `../antigravity-workbench`, the `app/vendor/antigravity-workbench` submodule automatically resolves to `gcs://.../antigravity-workbench` when cloned or synced from `gcs` (and to GitHub when cloned from `origin`).

### Install `git-gcs` (Prerequisite)

Git delegates `gcs://` URLs to `git-remote-gcs`, provided by the `git-gcs` package:

```bash
# Recommended (isolated tool environment; uses uv's Artifact Registry config on Workbench):
uv tool install git-gcs

# Or install with pip:
pip install --user git-gcs
```

Ensure `~/.local/bin` is on your `PATH` and allow the `gcs` transport for submodules:

```bash
export PATH="$HOME/.local/bin:$PATH"
which git-remote-gcs
git config --global protocol.gcs.allow always
```

* **GCS credentials**: On Google Cloud Workbench / GCE VMs, Application Default Credentials (ADC) use the attached service account automatically. On local machines, run `gcloud auth application-default login`.
* **Troubleshooting**: Run `git-gcs doctor gcs://bkt-vertexai-instance-code-gcp-prj-genai-sbx/michael-chan-genai/git/ask-ask-something` to diagnose remote/GCS issues.

### Configure `gcs` as the Default Remote

- **Fresh clone from GCS**:
  ```bash
  git clone -o gcs gcs://bkt-vertexai-instance-code-gcp-prj-genai-sbx/michael-chan-genai/git/ask-ask-something
  cd ask-ask-something
  git -c protocol.gcs.allow=always submodule update --init --recursive
  ```
- **Existing checkout**:
  ```bash
  git remote add gcs gcs://bkt-vertexai-instance-code-gcp-prj-genai-sbx/michael-chan-genai/git/ask-ask-something
  git fetch gcs
  git branch --set-upstream-to=gcs/main main
  git config remote.pushDefault gcs
  git config checkout.defaultRemote gcs
  git config --global protocol.gcs.allow always
  git submodule sync --recursive
  git submodule update --init --recursive
  ```

### Daily `git pull` / `git push`

```bash
git pull                                 # pull from gcs/main (default remote)
git -c protocol.gcs.allow=always submodule update --init --recursive
git push                                 # push to gcs/main (default remote)

# On a machine with GitHub access, also sync with origin:
git pull origin main
git push origin main
```

### Post-Pull Dependency Sync & Restart

After pulling updates, check `git diff --name-only ORIG_HEAD HEAD`:

- **If `app/agent-service/pyproject.toml`, `app/agent-service/uv.lock`, `app/web/package.json`, or `app/web/package-lock.json` changed**:
  ```bash
  ./app/setup_mounts.sh --force-sync
  ```
  *(Workbench Artifact Registry note: `uv sync` rewrites `app/agent-service/uv.lock` to your Artifact Registry index URL on VPC-SC Workbench. If `uv sync` only changed registry URLs and no dependency versions changed, run `git checkout -- app/agent-service/uv.lock` so your working tree stays clean for future `git pull` runs. Meanwhile, `app/setup_mounts.sh` automatically restores `app/web/package-lock.json` after `npm install`.)*
- **Restarting the app so changes take effect**:
  - **Development mode**: restart `./app/dev.sh`
  - **Production mode**:
    - If UI files (`app/web/` or `app/vendor/antigravity-workbench/ui/`) changed: rebuild and restart with `./app/prod.sh`. Do **not** use `--no-build`.
    - If only backend files changed: `./app/prod.sh --no-build` is safe and skips `npm run build`.

## Running Tests

```bash
# Python backend tests
cd app/agent-service && UV_PYTHON_INSTALL_DIR=/tmp/uv-python uv run pytest -v

# Next.js typecheck, lint & unit tests (safe while ./app/dev.sh is running)
cd app/web && npx tsc --noEmit && npm run lint && node --experimental-strip-types --test src/lib/turnScrollerWindow.test.mjs
```

> **Note:** Do **not** run `npm run build` (`next build`) in the root/main checkout while `./app/dev.sh` or `./app/prod.sh` is running — it overwrites `app/web/.next` in place and breaks the running server. Running `npm run build` inside an isolated git worktree (`.worktrees/<name>`, after `./app/setup_mounts.sh --mounts-only` on low-disk hosts) is safe, or use `./app/prod.sh` when restarting in production mode.

## Production Blue-Green CI/CD

For hosting `ask-ask-something` on a dedicated Google Cloud Workbench instance with zero-downtime updates via `gcs://` (`prod` branch), `systemd-socket-proxyd`, and shared `ASK_WORKBENCH_DATA_DIR`, see [`docs/production-cicd.md`](../docs/production-cicd.md).

