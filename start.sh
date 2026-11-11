#!/usr/bin/env bash
# ProjectInvest: one-command local start (Linux; tested on Ubuntu, works on Arch).
#   ./start.sh            install what's missing, build the web app, serve on http://127.0.0.1:8765
#   ./start.sh --dev      also run the Vite dev server with hot reload on :5173
set -euo pipefail
cd "$(dirname "$0")"

PORT="${INVEST_PORT:-8765}"
PY="${PYTHON:-python3}"

if [ ! -d .venv ]; then
  echo "→ creating .venv"
  "$PY" -m venv .venv
fi
# shellcheck disable=SC1091
source .venv/bin/activate

STAMP=.venv/.installed
if [ ! -f "$STAMP" ] || [ pyproject.toml -nt "$STAMP" ] || [ packages/pattern_engine/pyproject.toml -nt "$STAMP" ] || [ packages/intraday_timing/pyproject.toml -nt "$STAMP" ]; then
  echo "→ installing Python packages"
  pip install -q --upgrade pip
  pip install -q -e ".[dev]"
  pip install -q -e packages/intraday_timing
  # The pattern engine (advisor scan #1) uses numba; if no wheel exists for your
  # Python yet, it still works in pure-numpy mode.
  pip install -q -e "packages/pattern_engine[api]" || {
    echo "! numba not available for this Python; installing pattern_engine without it (slower)"
    pip install -q numpy scipy pandas && pip install -q --no-deps -e packages/pattern_engine
  }
  touch "$STAMP"
fi

if ! command -v npm >/dev/null; then
  echo "! npm not found. Install Node.js 20+ (Arch: sudo pacman -S nodejs npm)"; exit 1
fi
if [ ! -d web/node_modules ] || [ web/package-lock.json -nt web/node_modules ]; then
  echo "→ installing web packages"
  (cd web && npm ci --silent)
fi
if [ ! -f web/dist/index.html ] || [ -n "$(find web/src web/index.html -newer web/dist/index.html -print -quit)" ]; then
  echo "→ building web app"
  (cd web && npm run build --silent)
fi

if [ "${1:-}" = "--dev" ]; then
  (cd web && npm run dev) &
  trap 'kill 0' EXIT
fi

echo "→ ProjectInvest on http://127.0.0.1:${PORT}  (Ctrl+C to stop)"
( sleep 1.5; command -v xdg-open >/dev/null && xdg-open "http://127.0.0.1:${PORT}" >/dev/null 2>&1 || true ) &
exec python -m invest serve --port "$PORT"
