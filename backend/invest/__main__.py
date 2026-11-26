"""Command line.

  python -m invest serve [--port 8765] [--host 127.0.0.1]
  python -m invest serve --host 0.0.0.0 --token TOKEN     # reachable by the phone app (PC mode)
  python -m invest portfolio            # JSON snapshot (used by the Claude Code advisor)
  python -m invest settings             # JSON settings incl. the investor profile
  python -m invest ai setup             # connect the advisor's AI (start.py runs it; asks only when none is ready)
  python -m invest ai status            # which AI providers are ready
"""
from __future__ import annotations

import argparse
import json
import logging
import sys

MIN_TOKEN = 16


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog="invest")
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("serve", help="run the local web app")
    s.add_argument("--host", default="127.0.0.1")
    s.add_argument("--port", type=int, default=8765)
    s.add_argument("--token", help="access token required for /api (needed when not on localhost, 16+ characters); "
                                   "or set INVEST_API_TOKEN (better: a command line is visible to other programs)")
    sub.add_parser("portfolio", help="print the valued portfolio as JSON")
    sub.add_parser("settings", help="print settings as JSON")
    ai = sub.add_parser("ai", help="the advisor's AI provider")
    ai.add_argument("action", choices=["setup", "status"])
    a = ap.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    # yfinance logs every failed download ("possibly delisted") although the app then gets the price another way,
    # and httpx logs every request: both only drown the app's own messages.
    logging.getLogger("yfinance").setLevel(logging.CRITICAL)
    logging.getLogger("httpx").setLevel(logging.WARNING)

    if a.cmd == "serve":
        import uvicorn
        from .app import create_app
        import os
        import secrets
        token = a.token or os.environ.get("INVEST_API_TOKEN")
        if a.host not in ("127.0.0.1", "localhost", "::1") and not token:
            print("Refusing to serve beyond localhost without an access token: anyone on the network could\n"
                  "read your portfolio. Run again with a token, for example:\n"
                  f"  python -m invest serve --host {a.host} --port {a.port} --token {secrets.token_urlsafe(24)}\n"
                  "and paste the same token into the phone app (Settings > Data source).", file=sys.stderr)
            return 2
        if token and len(token) < MIN_TOKEN:
            print(f"The access token is too short (at least {MIN_TOKEN} characters, so it cannot be guessed). For example:\n"
                  f"  --token {secrets.token_urlsafe(24)}", file=sys.stderr)
            return 2
        # proxy_headers off: the client's address is the real one (token mode limits wrong tries per address)
        uvicorn.run(create_app(api_token=token), host=a.host, port=a.port, log_level="warning",
                    proxy_headers=False, server_header=False)
        return 0

    from . import config
    from .db import DB
    db = DB(config.db_path())
    if a.cmd == "ai":
        from . import agents, ai_setup
        from .settings import get_settings
        if a.action == "setup":
            if not sys.stdin.isatty():
                return 0
            return ai_setup.setup(db)
        print(json.dumps({"active": agents.active(get_settings(db)), "providers": agents.all_status(get_settings(db))}, indent=2))
        return 0
    if a.cmd == "settings":
        from .settings import get_settings, public_settings
        print(json.dumps(public_settings(get_settings(db)), indent=2))
    elif a.cmd == "portfolio":
        from .portfolio import Portfolio
        from .prices import QuoteCache, YFinanceProvider
        print(json.dumps(Portfolio(db, QuoteCache(YFinanceProvider())).snapshot(), indent=2, default=str))
    return 0


if __name__ == "__main__":
    sys.exit(main())
