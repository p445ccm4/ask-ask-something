# Production Blue-Green CI/CD Pipeline (`Google Cloud Workbench` / `VPC-SC`)

This document describes the zero-downtime Blue-Green production setup and `gcs://`-backed CD workflow for running **AskAsk\*** (`ask-ask-something`) on a dedicated Google Cloud Workbench instance while developing on a separate Workbench machine.

---

## 1. Architecture Overview

```text
[Dev Workbench] --(CI tests + bump)--> git push gcs main && git push gcs main:prod
                                                        |
                                        gcs://.../git/ask-ask-something (prod)
                                                        |
[Prod Workbench]                                        v
  +-----------------------------+      +---------------------------------------+
  | ask-proxy.socket (:3000)    | ---> | Active Slot (e.g. ask-blue)           |
  | systemd-socket-proxyd       |      | Next :3100 + FastAPI :8100            |
  +-----------------------------+      +---------------------------------------+
                 ^                                      |
         atomic cutover                                 +--> Shared ASK_WORKBENCH_DATA_DIR
                 v                                      |    (/home/jupyter/ask-shared/data)
  +-----------------------------+                       |
  | ask-deploy.timer (60s)      | ---> | Inactive Slot (e.g. ask-green)        |
  | /home/jupyter/bin/deploy-ask.sh    | Next :3200 + FastAPI :8200            |
  +-----------------------------+      +---------------------------------------+
```

### Key Design Choices (Using Existing OS / GCP Tools)
- **Zero-downtime port `:3000` ownership:** `systemd` socket activation (`ask-proxy.socket` bound to `0.0.0.0:3000`) + `/lib/systemd/systemd-socket-proxyd` keeps port `3000` listening in PID 1 across upstream slot switches (`3100` <-> `3200`), preventing `ECONNREFUSED` during cutover.
- **No external CI/CD ingress required:** Both Dev and Prod Workbenches sync via `git-gcs` (`gcs://bkt-vertexai-instance-code-gcp-prj-genai-sbx/michael-chan-genai/git/ask-ask-something`), and `app/vendor/antigravity-workbench` resolves via its relative `../antigravity-workbench` submodule URL.
- **Shared persistent state:** Both slots set `ASK_WORKBENCH_DATA_DIR=/home/jupyter/ask-shared/data` (supported natively by `app/agent-service/src/ask_workbench/config.py`) and symlink `/home/jupyter/ask-shared/.env` to `app/agent-service/.env`.

---

## 2. Directory & Port Layout (Prod Machine)

| Component | Path / Port | Purpose |
| :--- | :--- | :--- |
| **Shared data** | `/home/jupyter/ask-shared/data` | `ask_workbench.db`, `conversations.db`, `attachments/`, `templates/`, `eval_fixtures/`, `eval_artifacts/`, `sessions/`, `workspaces.json` |
| **Shared config** | `/home/jupyter/ask-shared/.env` | `VERTEX_PROJECT_ID`, `VERTEX_LOCATION`, `DEFAULT_WORKSPACES_JSON` |
| **SQLite backups** | `/home/jupyter/ask-shared/backups/` | Pre-deploy online backups (`sqlite3.Connection.backup` / `sqlite3 .backup`) |
| **Active slot state** | `/home/jupyter/ask-shared/active_port.env` | `ACTIVE_WEB_PORT=3100` or `3200` |
| **Public proxy** | `0.0.0.0:3000` | Exposed at `https://<workbench-host>/proxy/absolute/3000/` |
| **Blue slot** | `/home/jupyter/ask-blue` (`3100` / `8100`) | Managed by `ask-slot@blue.service` |
| **Green slot** | `/home/jupyter/ask-green` (`3200` / `8200`) | Managed by `ask-slot@green.service` |
| **Target agent repo** | `/home/jupyter/repos/powerpoint_generator_v5_poc_code` | Cloned from `gcs://bkt-vertexai-instance-code-gcp-prj-genai-sbx/michael-chan-genai/git/powerpoint_generator_v5_poc_code` |

---

## 3. Critical Application & VPC-SC Constraints

1. **Bake `NEXT_PUBLIC_BASE_PATH=/proxy/absolute/3000` for BOTH slots:**
   `app/prod.sh` defaults `NEXT_PUBLIC_BASE_PATH` to `/proxy/absolute/${WEB_PORT}`, which gets baked into Next.js at `npm run build` time. Always export `NEXT_PUBLIC_BASE_PATH=/proxy/absolute/3000` when building and running both `blue` (`:3100`) and `green` (`:3200`), or use `""` consistently if serving via SSH tunnel / root path.
2. **Guard against `db.mark_interrupted_runs()` at startup:**
   `create_app()` in `app/agent-service/src/ask_workbench/main.py` calls `db.mark_interrupted_runs()` on boot, marking any `eval_runs` row with `status = 'running'` as `'interrupted'`. `deploy-ask.sh` must check `ask_workbench.db` and wait/abort if an eval run is actively `running` before starting the inactive slot.
3. **Keep `uv.lock` clean after Artifact Registry sync:**
   On Workbench, `uv sync` may rewrite index URLs inside `app/agent-service/uv.lock`. If only index URLs changed, run `git checkout -- app/agent-service/uv.lock` after `./app/setup_mounts.sh` so future pulls stay clean.
4. **Local ext4 disk only:**
   Never run checkouts, `.venv`, `node_modules`, or `.data/*.db` on GCSFuse.
5. **VPC-SC egress boundaries (observed on `gcp-prj-genai-sbx`):**
   - **Allowed:** Private Google Access (`*.googleapis.com`, Artifact Registry `npm-sbx` / `pypi-remote`, GCS `gcs://`, Cloud Logging / Monitoring, `chat.googleapis.com`).
   - **Blocked (no internet egress):** Direct outbound connections to Docker Hub (`registry-1.docker.io`), GHCR, GitHub, Debian apt mirrors, Slack webhooks, and public Power Automate / MS Teams webhook URLs fail with `Network is unreachable` unless routed through an internal corporate proxy/relay.
   - **Do not commit secrets:** Never commit webhook URLs containing `sig=` tokens or credentials into Git; keep them only in `/home/jupyter/ask-shared/.env`.

---

## 4. IAM & Service Account Requirements (Prod Workbench)

When creating the Prod Workbench instance:
- Access mode: **Service account** (with **Root access** and **Terminal access** enabled).
- Recommended Service Account: `gcp-sa-vertex-sbx@gcp-prj-genai-sbx.iam.gserviceaccount.com` (or a dedicated Prod SA with equivalent minimal roles):
  - **Vertex AI:** `roles/aiplatform.user` (Gemini chat, LLM-as-a-Judge, and Reasoning Engine `:streamQuery`)
  - **Cloud Storage (`git-gcs`):** `roles/storage.objectViewer` (or `objectAdmin` if pushing) on `bkt-vertexai-instance-code-gcp-prj-genai-sbx`
  - **Artifact Registry:** `roles/artifactregistry.reader` (`npm-sbx`, `pypi-remote`)
  - **Cloud Logging / Monitoring:** `roles/logging.logWriter`, `roles/monitoring.metricWriter`
  - **Human access:** Grant team members `roles/iam.serviceAccountUser` on the VM SA to access the Workbench UI.

> **Endpoint note for `powerpoint-generator-v5`:**
> The `gcp-sa-vertex-sbx` Service Account is authorized to query the `gcp-prj-genai-sbx` Reasoning Engine endpoint:
> `https://asia-east2-aiplatform.googleapis.com/v1/projects/659589166552/locations/asia-east2/reasoningEngines/4241775122471452672:streamQuery?alt=sse`
> (with `judge.project_id = gcp-prj-genai-sbx`, `judge.location = global`).

---

## 5. CI & Release Workflow (Dev -> Prod)

1. **Develop & run full CI on the Dev Workbench** (do **not** run full slow `pytest` suites on the Prod machine during live traffic; if `./app/dev.sh` is running in the main checkout, run `npm run build` inside an isolated git worktree with `./app/setup_mounts.sh --mounts-only` or stop `dev.sh` first so `app/web/.next` is not overwritten):
   ```bash
   # Frontend verification (omit `npm run build` if dev.sh is running in this checkout)
   (cd app/web && npx tsc --noEmit && npm run lint && \
     node --experimental-strip-types --test src/lib/turnScrollerWindow.test.mjs && \
     npm run build)

   # Backend verification
   (cd app/agent-service && .venv/bin/pytest -q)
   ```
2. **Bump SemVer version** across all 6 manifests/lockfiles (`app/agent-service/pyproject.toml`, `app/agent-service/src/ask_workbench/__init__.py`, `app/agent-service/src/ask_workbench/main.py`, `app/agent-service/uv.lock`, `app/web/package.json`, `app/web/package-lock.json`) and create an annotated tag (`git tag -a vX.Y.Z -m "Release vX.Y.Z"`).
3. **Push to `main` (does NOT trigger Prod CD), then promote to `prod` (triggers Prod CD within 60s):**
   ```bash
   git push --follow-tags gcs main
   git push gcs main:prod
   ```
4. *(Optional)* Trigger immediately without waiting for the 60s timer:
   ```bash
   gcloud compute ssh <prod-workbench> --zone=<zone> --command="/home/jupyter/bin/deploy-ask.sh"
   ```

---

## 6. Monitoring & Zero-Downtime Verification (Prod Machine)

- **Watch live deploy & service logs:**
  ```bash
  sudo journalctl -f -n 50 -u ask-deploy.service -u ask-proxy.service -u ask-proxy.socket -u 'ask-slot@*'
  ```
- **Check timer schedule & active slot:**
  ```bash
  systemctl list-timers ask-deploy.timer
  cat /home/jupyter/ask-shared/active_port.env
  systemctl is-active ask-proxy.socket ask-proxy.service ask-slot@blue ask-slot@green
  git -C /home/jupyter/ask-blue rev-parse --short HEAD
  git -C /home/jupyter/ask-green rev-parse --short HEAD
  ```
- **Continuous zero-downtime `/api/health` probe during cutover:**
  ```bash
  while true; do
    ts="$(date '+%H:%M:%S')"
    code="$(curl -s -o /tmp/health.json -w '%{http_code}' http://127.0.0.1:3000/proxy/absolute/3000/api/health || echo 000)"
    ver="$(python3 -c 'import json; d=json.load(open("/tmp/health.json")); print((d.get("host_version") or {}).get("commit") or d.get("status"))' 2>/dev/null || echo 'err')"
    echo "$ts HTTP=$code ($ver)"
    sleep 0.5
  done
  ```
  *(Tip: exporting `HOST_APP_NAME=ask-ask-something` and `HOST_APP_COMMIT=<short-sha>` into each slot's environment makes `/api/health` report the active commit SHA under `host_version.commit`.)*
