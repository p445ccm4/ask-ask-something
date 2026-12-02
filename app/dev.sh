#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
AG_LOG_PREFIX="[AskAsk* Workbench]"
ARTIFACT_REGISTRY_SCRIPT="$APP_DIR/vendor/antigravity-workbench/scripts/artifact_registry.sh"
if [[ ! -f "$ARTIFACT_REGISTRY_SCRIPT" ]]; then
  echo "[AskAsk* Workbench] Error: missing $ARTIFACT_REGISTRY_SCRIPT (run 'git -c protocol.gcs.allow=always submodule update --init --recursive')." >&2
  exit 1
fi
# shellcheck source=vendor/antigravity-workbench/scripts/artifact_registry.sh
source "$ARTIFACT_REGISTRY_SCRIPT"

ag_ensure_user_bin_path
"$APP_DIR/setup_mounts.sh"

AGENT_PORT="${AGENT_SERVICE_PORT:-8000}"
WEB_PORT="${PORT:-3000}"

if [[ -z "${NEXT_PUBLIC_BASE_PATH+x}" ]]; then
  if [[ "${CLOUD_SHELL:-}" == "true" ]]; then
    NEXT_PUBLIC_BASE_PATH=""
  elif is_google_cloud_workbench; then
    NEXT_PUBLIC_BASE_PATH="/proxy/absolute/${WEB_PORT}"
  else
    NEXT_PUBLIC_BASE_PATH=""
  fi
fi
NEXT_PUBLIC_BASE_PATH="${NEXT_PUBLIC_BASE_PATH%/}"
export NEXT_PUBLIC_BASE_PATH

cleanup() {
  echo ""
  echo "[AskAsk* Workbench] Shutting down services..."
  [[ -n "${AGENT_PID:-}" ]] && kill "$AGENT_PID" 2>/dev/null || true
  [[ -n "${WEB_PID:-}" ]] && kill "$WEB_PID" 2>/dev/null || true
  wait 2>/dev/null || true
}
trap cleanup EXIT INT TERM

_ask_apply_dev_node_options() {
  if [[ "${NODE_OPTIONS:-}" == *"--max-old-space-size="* ]]; then
    return 0
  fi
  local max_mb="${ASK_DEV_NODE_MAX_MB:-${AG_DEV_NODE_MAX_MB:-}}"
  if [[ -z "$max_mb" ]]; then
    local mem_kb=""
    if [[ -r /proc/meminfo ]]; then
      mem_kb="$(awk '/^MemTotal:/ {print $2}' /proc/meminfo 2>/dev/null || true)"
    fi
    if [[ "${CLOUD_SHELL:-}" == "true" ]] || { [[ "$mem_kb" =~ ^[0-9]+$ ]] && (( mem_kb <= 12582912 )); }; then
      max_mb=768
    fi
  fi
  if [[ -n "$max_mb" && "$max_mb" != "0" ]]; then
    export NODE_OPTIONS="${NODE_OPTIONS:+$NODE_OPTIONS }--max-old-space-size=${max_mb}"
  fi
}
_ask_apply_dev_node_options

echo "[AskAsk* Workbench] Starting FastAPI + Antigravity service on http://127.0.0.1:${AGENT_PORT} ..."
(
  cd "$APP_DIR/agent-service"
  exec env PYTHONPATH="$APP_DIR/agent-service/src:$APP_DIR/vendor/antigravity-workbench/backend/src${PYTHONPATH:+:$PYTHONPATH}" \
    ./.venv/bin/python -m uvicorn ask_workbench.main:app \
    --host 127.0.0.1 \
    --port "$AGENT_PORT" \
    --reload \
    --reload-dir src
) &
AGENT_PID=$!

if [[ -n "$NEXT_PUBLIC_BASE_PATH" ]]; then
  echo "[AskAsk* Workbench] Starting Next.js UI + BFF on http://0.0.0.0:${WEB_PORT}${NEXT_PUBLIC_BASE_PATH} ..."
  echo "[AskAsk* Workbench] Workbench proxy URL: https://<workbench-host>${NEXT_PUBLIC_BASE_PATH}/"
else
  echo "[AskAsk* Workbench] Starting Next.js UI + BFF on http://0.0.0.0:${WEB_PORT} ..."
fi
(
  cd "$APP_DIR/web"
  exec env AGENT_SERVICE_URL="http://127.0.0.1:${AGENT_PORT}" \
    NEXT_PUBLIC_BASE_PATH="$NEXT_PUBLIC_BASE_PATH" \
    ./node_modules/.bin/next dev --hostname 0.0.0.0 --port "$WEB_PORT"
) &
WEB_PID=$!

wait -n "$AGENT_PID" "$WEB_PID"
