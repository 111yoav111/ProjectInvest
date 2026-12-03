#!/usr/bin/env bash
# Everything CI checks, in one command. CI runs this same script, so a green run here means a green CI.
# Run it before every push:   scripts/check.sh
# Needs the Python packages (python3 start.py installs them into .venv) and web/node_modules (npm ci).
set -euo pipefail
cd "$(dirname "$0")/.."

# The project's .venv (Linux/macOS: bin/, Windows: Scripts/), else $PYTHON, else python3 / python.
if [ -z "${CI:-}" ] && [ -x .venv/bin/python ]; then PY="$PWD/.venv/bin/python"
elif [ -z "${CI:-}" ] && [ -x .venv/Scripts/python.exe ]; then PY="$PWD/.venv/Scripts/python.exe"
elif [ -n "${PYTHON:-}" ]; then PY="$PYTHON"
elif command -v python3 >/dev/null 2>&1; then PY=python3
else PY=python; fi
export PYTHONUTF8=1
step() { printf '\n== %s\n' "$*"; }

# No test may depend on the date: the suites also run as if today were each day of one week, a year
# end and a leap day (tests/conftest.py and web/src/testToday.ts read INVEST_TEST_TODAY).
DATES="2026-11-16 2026-11-17 2026-11-18 2026-11-19 2026-11-20 2026-11-21 2026-11-22 2026-12-31 2027-01-01 2028-02-29"
# CHECK_DATES=0 runs each suite once (the Windows CI job: the date runs do not depend on the system, Linux covers them).
if [ "${CHECK_DATES:-1}" = 0 ]; then DATES=""; fi

step "privacy check"
"$PY" scripts/privacy_check.py

step "backend tests"
"$PY" -m pytest -q tests
for d in $DATES; do
  step "backend tests as if today were $d"
  INVEST_TEST_TODAY=$d "$PY" -m pytest -q -p no:cacheprovider tests
done

step "pattern engine tests"
(cd packages/pattern_engine && "$PY" -m pytest -q)
step "intraday timing tests"
(cd packages/intraday_timing && "$PY" -m pytest -q)

step "web tests + strict build"
(cd web && npm test --silent && npm run build --silent)
step "first-load size"
"$PY" scripts/bundle_size.py
for d in $DATES; do
  step "web tests as if today were $d"
  (cd web && INVEST_TEST_TODAY=$d npx vitest run --silent)
done

printf '\nAll checks passed.\n'
