"""Fail when the web app's first load grows past its budget (run after `npm run build`).

The first load is what web/dist/index.html fetches before anything shows: its entry script, the modules it
preloads and its stylesheets, counted gzipped (what the browser downloads). Pages load on their own when
opened, so they are not counted. Raise BUDGET_KB only on purpose, with the reason in the commit.
"""
from __future__ import annotations

import gzip
import re
import sys
from pathlib import Path

BUDGET_KB = 140
DIST = Path(__file__).resolve().parent.parent / "web" / "dist"


def first_load(dist: Path) -> list[Path]:
    html = (dist / "index.html").read_text(encoding="utf-8")
    refs = re.findall(r'<(?:script[^>]*\bsrc|link[^>]*\bhref)="/?(assets/[^"]+\.(?:js|css))"', html)
    return [dist / r for r in dict.fromkeys(refs)]


def main() -> int:
    files = first_load(DIST)
    if not files:
        print(f"bundle size: no build in {DIST.name}/ (run npm run build first)")
        return 1
    sizes = {f.name: len(gzip.compress(f.read_bytes(), 9)) / 1024 for f in files}
    total = sum(sizes.values())
    for name, kb in sorted(sizes.items(), key=lambda x: -x[1]):
        print(f"  {kb:7.1f} kB  {name}")
    print(f"first load: {total:.1f} kB gzipped (budget {BUDGET_KB} kB)")
    if total > BUDGET_KB:
        print("Over budget: load the new code with lazy()/import() where it is used, or raise BUDGET_KB on purpose.")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
