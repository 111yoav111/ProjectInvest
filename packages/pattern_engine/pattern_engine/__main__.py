"""Command line:

  python -m pattern_engine build  --tickers tickers.txt --out data/us_stocks [--start 1995-01-01] [--meta meta.csv]
  python -m pattern_engine search --data data/us_stocks NVDA 2026-09-01 2026-11-06 [--universe sector]
  python -m pattern_engine serve  --data data/us_stocks [--port 8000]
  python -m pattern_engine check  --data data/us_stocks       # walk-forward honesty check

tickers.txt: one symbol per line (or a CSV with a 'ticker'/'symbol' column).
meta.csv:    columns ticker,sector,industry (optional, enables universe=sector/industry).
"""
from __future__ import annotations

import argparse
import json
import sys


def _read_tickers(path: str) -> list[str]:
    import pandas as pd
    if path.endswith(".csv"):
        df = pd.read_csv(path)
        col = next(c for c in df.columns if c.lower() in ("ticker", "symbol"))
        return df[col].astype(str).str.strip().tolist()
    return [ln.strip() for ln in open(path, encoding="utf-8") if ln.strip() and not ln.startswith("#")]


def _read_meta(path: str | None) -> dict:
    if not path:
        return {}
    import pandas as pd
    df = pd.read_csv(path)
    key = next(c for c in df.columns if c.lower() in ("ticker", "symbol"))
    return {str(r[key]): {k.lower(): r[k] for k in df.columns if k != key and isinstance(r[k], str)}
            for _, r in df.iterrows()}


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog="pattern_engine")
    sub = ap.add_subparsers(dest="cmd", required=True)

    b = sub.add_parser("build", help="download prices (yfinance) and save a PriceStore")
    b.add_argument("--tickers", required=True)
    b.add_argument("--out", required=True)
    b.add_argument("--start", default="1995-01-01")
    b.add_argument("--benchmark", default="SPY")
    b.add_argument("--meta")

    s = sub.add_parser("search")
    s.add_argument("--data", required=True)
    s.add_argument("ticker"); s.add_argument("start"); s.add_argument("end")
    s.add_argument("--universe", default="all")
    s.add_argument("--full", action="store_true", help="print the full result instead of the summary")

    v = sub.add_parser("serve", help="HTTP API (needs fastapi + uvicorn)")
    v.add_argument("--data", required=True)
    v.add_argument("--host", default="0.0.0.0")
    v.add_argument("--port", type=int, default=8000)

    c = sub.add_parser("check", help="walk-forward test: do matches predict anything?")
    c.add_argument("--data", required=True)
    c.add_argument("--n", type=int, default=300)
    c.add_argument("--window", type=int, default=60)
    c.add_argument("--horizon", type=int, default=63)

    a = ap.parse_args(argv)

    if a.cmd == "build":
        from .store import load_from_yfinance
        store = load_from_yfinance(_read_tickers(a.tickers), start=a.start, benchmark=a.benchmark,
                                   meta=_read_meta(a.meta))
        store.save(a.out)
        print(f"saved {store.n} tickers, {store.dates[0]}..{store.dates[-1]} -> {a.out}.npz")
        return 0

    from .service import PatternService
    svc = PatternService(a.data).start()

    if a.cmd == "search":
        args = dict(ticker=a.ticker, start=a.start, end=a.end, universe=a.universe)
        print(json.dumps(svc.search(**args) if a.full else svc.summary(**args), indent=2, default=str))
    elif a.cmd == "serve":
        import uvicorn
        from fastapi import FastAPI
        from .api import create_router
        app = FastAPI(title="pattern_engine")
        app.include_router(create_router(svc), prefix="/patterns")
        uvicorn.run(app, host=a.host, port=a.port)
    elif a.cmd == "check":
        from .backtest import walk_forward
        print(json.dumps(walk_forward(svc.engine, n_queries=a.n, window=a.window, horizon=a.horizon), indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
