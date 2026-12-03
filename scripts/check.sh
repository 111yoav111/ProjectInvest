#!/usr/bin/env bash
# Everything CI checks on the Phone branch, in one command. CI runs this same script, so a green run here
# means a green CI. Run it before every push:   scripts/check.sh
# Needs web/node_modules (cd web && npm ci). This branch is the phone app only: the PC app, its server and
# its Python tests are on the ProjectInvest-PC branch.
set -euo pipefail
cd "$(dirname "$0")/.."
step() { printf '\n== %s\n' "$*"; }

# No test may depend on the date: the suites also run as if today were each day of one week, a year
# end and a leap day (web/src/testToday.ts reads INVEST_TEST_TODAY).
DATES="2026-11-16 2026-11-17 2026-11-18 2026-11-19 2026-11-20 2026-11-21 2026-11-22 2026-12-31 2027-01-01 2028-02-29"
if [ "${CHECK_DATES:-1}" = 0 ]; then DATES=""; fi

step "privacy check"
"${PYTHON:-python3}" scripts/privacy_check.py

step "web tests + strict build"
(cd web && npm test --silent && npm run build --silent)
step "first-load size"
"${PYTHON:-python3}" scripts/bundle_size.py
for d in $DATES; do
  step "web tests as if today were $d"
  (cd web && INVEST_TEST_TODAY=$d npx vitest run --silent)
done

printf '\nAll checks passed.\n'
