"""Command line.

  python -m invest serve [--port 8765] [--host 127.0.0.1]
  python -m invest portfolio            # JSON snapshot (used by the Claude Code advisor)
  python -m invest settings             # JSON settings incl. the investor profile
"""
from __future__ import annotations

import argparse
import json
import logging
import sys


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog="invest")
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("serve", help="run the local web app")
    s.add_argument("--host", default="127.0.0.1")
    s.add_argument("--port", type=int, default=8765)
    sub.add_parser("portfolio", help="print the valued portfolio as JSON")
    sub.add_parser("settings", help="print settings as JSON")
    a = ap.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")

    if a.cmd == "serve":
        import uvicorn
        from .app import create_app
        if a.host not in ("127.0.0.1", "localhost", "::1"):
            print("WARNING: serving beyond localhost exposes your portfolio to your network.", file=sys.stderr)
        uvicorn.run(create_app(), host=a.host, port=a.port, log_level="warning")
        return 0

    from . import config
    from .db import DB
    db = DB(config.db_path())
    if a.cmd == "settings":
        from .settings import get_settings
        print(json.dumps(get_settings(db), indent=2))
    elif a.cmd == "portfolio":
        from .portfolio import Portfolio
        from .prices import QuoteCache, YFinanceProvider
        print(json.dumps(Portfolio(db, QuoteCache(YFinanceProvider())).snapshot(), indent=2, default=str))
    return 0


if __name__ == "__main__":
    sys.exit(main())
