#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

SKIP_BUILD=false
for arg in "$@"; do
  case "$arg" in
    --no-build)
      SKIP_BUILD=true
      ;;
    -h|--help)
      echo "Usage: $(basename "$0") [--no-build]"
      echo ""
      echo "Start AskAsk* Workbench in production mode (no hot-reload)."
      echo "  --no-build   Skip 'npm run build' if app/web/.next is already built."
      echo ""
      echo "Environment overrides:"
      echo "  PORT                 Next.js port (default: 3000)"
      echo "  AGENT_SERVICE_PORT   FastAPI backend port (default: 8000)"
      echo "  AG_SKIP_PORT_CHECK   Set to 1/true to skip preflight port availability check"
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      echo "Run '$(basename "$0") --help' for usage." >&2
      exit 1
      ;;
  esac
done

AG_LOG_PREFIX="[AskAsk* Workbench]"
ARTIFACT_REGISTRY_SCRIPT="$APP_DIR/vendor/antigravity-workbench/scripts/artifact_registry.sh"
if [[ ! -f "$ARTIFACT_REGISTRY_SCRIPT" ]]; then
  echo "[AskAsk* Workbench] Error: missing $ARTIFACT_REGISTRY_SCRIPT (run 'git -c protocol.gcs.allow=always submodule update --init --recursive')." >&2
  exit 1
fi
# shellcheck source=vendor/antigravity-workbench/scripts/artifact_registry.sh
source "$ARTIFACT_REGISTRY_SCRIPT"

_ask_validate_port() {
  local name="$1"
  local value="$2"
  if [[ ! "$value" =~ ^[0-9]+$ ]] || (( value < 1 || value > 65535 )); then
    echo "${AG_LOG_PREFIX} Error: invalid ${name}='${value}' (expected integer 1-65535)." >&2
    exit 1
  fi
}

_ask_port_in_use() {
  local host="$1"
  local port="$2"
  local py_bin=""
  if command -v python3 >/dev/null 2>&1; then
    py_bin="python3"
  elif command -v python >/dev/null 2>&1; then
    py_bin="python"
  fi

  if [[ -n "$py_bin" ]]; then
    local rc=0
    "$py_bin" - "$host" "$port" <<'PY' || rc=$?
import errno, socket, sys

host = sys.argv[1]
port = int(sys.argv[2])
s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
try:
    s.bind((host, port))
except OSError as exc:
    sys.exit(0 if exc.errno == errno.EADDRINUSE else 2)
finally:
    s.close()
sys.exit(1)
PY
    if (( rc == 0 )); then
      return 0
    elif (( rc == 1 )); then
      return 1
    fi
  fi

  if command -v ss >/dev/null 2>&1; then
    if ss -Htln "sport = :${port}" 2>/dev/null | grep -q .; then
      return 0
    fi
  fi
  return 1
}

_ask_port_owner_hint() {
  local port="$1"
  if command -v ss >/dev/null 2>&1; then
    local line=""
    line="$(ss -Htlpn "sport = :${port}" 2>/dev/null | head -n 1 || true)"
    if [[ -n "$line" ]]; then
      printf '%s\n' "$line" | sed -E 's/[[:space:]]+/ /g; s/^ //; s/ $//'
      return 0
    fi
  fi
  return 1
}

_ask_assert_ports_available() {
  local agent_port="$1"
  local web_port="$2"

  _ask_validate_port "AGENT_SERVICE_PORT" "$agent_port"
  _ask_validate_port "PORT" "$web_port"

  if [[ "$agent_port" == "$web_port" ]]; then
    echo "${AG_LOG_PREFIX} Error: AGENT_SERVICE_PORT and PORT cannot both be ${agent_port}." >&2
    exit 1
  fi

  if [[ "${AG_SKIP_PORT_CHECK:-}" == "1" || "${AG_SKIP_PORT_CHECK:-}" == "true" ]]; then
    return 0
  fi

  local busy_lines=()
  local hint=""
  if _ask_port_in_use "127.0.0.1" "$agent_port"; then
    hint="$(_ask_port_owner_hint "$agent_port" || true)"
    busy_lines+=("  - Backend port ${agent_port} (127.0.0.1:${agent_port})${hint:+: ${hint}}")
  fi
  if _ask_port_in_use "0.0.0.0" "$web_port"; then
    hint="$(_ask_port_owner_hint "$web_port" || true)"
    busy_lines+=("  - Web port ${web_port} (0.0.0.0:${web_port})${hint:+: ${hint}}")
  fi

  if (( ${#busy_lines[@]} > 0 )); then
    echo "${AG_LOG_PREFIX} Error: target port(s) already in use:" >&2
    printf '%s\n' "${busy_lines[@]}" >&2
    echo "${AG_LOG_PREFIX} Stop the existing process(es) or override with AGENT_SERVICE_PORT=<port> PORT=<port>." >&2
    exit 1
  fi
}

ag_ensure_user_bin_path

AGENT_PORT="${AGENT_SERVICE_PORT:-8000}"
WEB_PORT="${PORT:-3000}"
_ask_assert_ports_available "$AGENT_PORT" "$WEB_PORT"

"$APP_DIR/setup_mounts.sh"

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

if [[ "$SKIP_BUILD" == "false" ]]; then
  echo "[AskAsk* Workbench] Building Next.js production bundle (basePath: ${NEXT_PUBLIC_BASE_PATH:-/})..."
  (
    cd "$APP_DIR/web"
    NEXT_PUBLIC_BASE_PATH="$NEXT_PUBLIC_BASE_PATH" npm run build
  )
elif [[ ! -f "$APP_DIR/web/.next/BUILD_ID" ]]; then
  echo "[AskAsk* Workbench] Error: --no-build specified, but web/.next/BUILD_ID was not found." >&2
  echo "Run ./app/prod.sh without --no-build first." >&2
  exit 1
fi

cleanup() {
  echo ""
  echo "[AskAsk* Workbench] Shutting down services..."
  [[ -n "${AGENT_PID:-}" ]] && kill "$AGENT_PID" 2>/dev/null || true
  [[ -n "${WEB_PID:-}" ]] && kill "$WEB_PID" 2>/dev/null || true
  wait 2>/dev/null || true
}
trap cleanup EXIT INT TERM

echo "[AskAsk* Workbench] Starting FastAPI + Antigravity service (prod) on http://127.0.0.1:${AGENT_PORT} ..."
(
  cd "$APP_DIR/agent-service"
  exec env PYTHONPATH="$APP_DIR/agent-service/src:$APP_DIR/vendor/antigravity-workbench/backend/src${PYTHONPATH:+:$PYTHONPATH}" \
    ./.venv/bin/python -m uvicorn ask_workbench.main:app \
    --host 127.0.0.1 \
    --port "$AGENT_PORT"
) &
AGENT_PID=$!

if [[ -n "$NEXT_PUBLIC_BASE_PATH" ]]; then
  echo "[AskAsk* Workbench] Starting Next.js UI + BFF (prod) on http://0.0.0.0:${WEB_PORT}${NEXT_PUBLIC_BASE_PATH} ..."
  echo "[AskAsk* Workbench] Workbench proxy URL: https://<workbench-host>${NEXT_PUBLIC_BASE_PATH}/"
else
  echo "[AskAsk* Workbench] Starting Next.js UI + BFF (prod) on http://0.0.0.0:${WEB_PORT} ..."
fi
(
  cd "$APP_DIR/web"
  exec env AGENT_SERVICE_URL="http://127.0.0.1:${AGENT_PORT}" \
    NEXT_PUBLIC_BASE_PATH="$NEXT_PUBLIC_BASE_PATH" \
    ./node_modules/.bin/next start --hostname 0.0.0.0 --port "$WEB_PORT"
) &
WEB_PID=$!

wait -n "$AGENT_PID" "$WEB_PID"
