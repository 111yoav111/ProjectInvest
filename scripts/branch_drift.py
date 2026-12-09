"""Shared web files that differ from the phone branch (a warning, never a failure).

The two apps share most of web/src (CLAUDE.md: commit on one branch, cherry-pick to the other). A shared file changed on
one branch only drifts quietly; this lists every file both branches have whose contents differ, except the ones known
to differ on purpose (KNOWN, each with its reason). Run by scripts/check.sh; on its own:

    python scripts/branch_drift.py [other-ref]      (default origin/ProjectInvest-Phone; --strict exits 1 on drift)
"""
from __future__ import annotations

import subprocess
import sys

OTHER = "origin/ProjectInvest-Phone"
ROOT = "web/src"

# Shared files that differ on purpose: one app has a part the other does not run.
KNOWN = {
    "web/src/App.tsx": "phone: offline snapshot, lock, pull to refresh; PC: advisor, chart and chat routes",
    "web/src/api.ts": "PC: advisor, chat and report endpoints; phone: offline watchlist events",
    "web/src/globals.d.ts": "phone: native app globals",
    "web/src/styles.css": "each app's own screens",
    "web/src/local/backend.ts": "the phone's own data source (the PC keeps only what import/export uses)",
    "web/src/local/http.ts": "phone: native HTTP and its user agent",
    "web/src/local/yahoo.ts": "phone: quotes, splits, dividends and night prices read on the phone",
    "web/src/local/local.test.ts": "phone: tests of its own data source",
    "web/src/local/timing.ts": "the fixture path note (the phone has its own copy of the fixture)",
    "web/src/local/timing.test.ts": "the fixture path (the phone has its own copy of the fixture)",
    "web/src/local/insiders/company.ts": "phone: company insiders read on the phone",
    "web/src/local/insiders/service.ts": "phone: memory-only readers for the stock page and the Filings card",
    "web/src/pages/Dashboard.tsx": "phone: compact layout and offline marker",
    "web/src/pages/InsidersPage.tsx": "phone: window of months and its 'load more'",
    "web/src/pages/SectorPage.tsx": "phone: notes behind an (i) instead of a subtitle",
    "web/src/pages/SettingsPage.tsx": "PC: backup and move, advisor settings; phone: its own settings page",
    "web/src/pages/StockPage.tsx": "PC: the full chart button",
    "web/src/pages/TimingPage.tsx": "PC: pattern search (server only)",
    "web/src/pages/Watchlist.tsx": "phone: offline copy of the list",
}


def git(*args: str) -> str:
    r = subprocess.run(["git", *args], capture_output=True, text=True, encoding="utf-8", errors="replace")
    if r.returncode:
        raise RuntimeError(r.stderr.strip() or f"git {' '.join(args)} failed")
    return r.stdout


def files(ref: str) -> dict[str, str]:
    """path -> blob id, for every file under ROOT at `ref`."""
    out = {}
    for line in git("ls-tree", "-r", ref, "--", ROOT).splitlines():
        meta, _, path = line.partition("\t")
        out[path] = meta.split()[2]
    return out


def main(argv: list[str]) -> int:
    strict = "--strict" in argv
    args = [a for a in argv if not a.startswith("--")]
    other = args[0] if args else OTHER
    try:
        git("rev-parse", "--verify", "-q", other)
    except RuntimeError:
        print(f"skipped: {other} is not here (git fetch origin {other.split('/', 1)[-1]})")
        return 0
    mine, theirs = files("HEAD"), files(other)
    both = sorted(set(mine) & set(theirs))
    differ = [p for p in both if mine[p] != theirs[p]]
    new = [p for p in differ if p not in KNOWN]
    same_now = [p for p in KNOWN if p in both and p not in differ]
    print(f"{len(both)} shared files, {len(differ)} differ ({len(differ) - len(new)} on purpose)")
    for p in new:
        print(f"  WARNING: {p} differs from {other}: cherry-pick the change, or add it to KNOWN with the reason")
    for p in same_now:
        print(f"  note: {p} is the same on both now; it can leave KNOWN")
    return 1 if strict and new else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
