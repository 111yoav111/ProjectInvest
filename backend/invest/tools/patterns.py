"""Scan area #1: historical pattern search, via packages/pattern_engine.

Two data modes:
  * a big store built once (`python -m invest.tools patterns-build --universe sp500`)
    in DATA_DIR/stores/<universe>.npz: searches the whole universe;
  * otherwise an on-the-fly small store (the ticker + its peers + SPY, 25y),
    cached for a week, so the first question works with no setup.
"""
from __future__ import annotations

import datetime as dt
import threading
import time
from pathlib import Path
from typing import Optional

from .. import config

_services: dict[str, object] = {}
_lock = threading.Lock()


def _stores() -> Path:
    p = config.data_dir() / "stores"
    p.mkdir(parents=True, exist_ok=True)
    return p


def build_store(universe: str = "sp500", start: str = "1995-01-01") -> dict:
    from pattern_engine import load_from_yfinance
    from .universe import load
    rows = load(universe)
    meta = {r["ticker"]: {k: r[k] for k in ("sector", "industry") if r.get(k)} for r in rows}
    t0 = time.time()
    store = load_from_yfinance([r["ticker"] for r in rows], start=start, meta=meta)
    store.save(_stores() / universe)
    return {"universe": universe, "tickers": store.n, "from": str(store.dates[0]), "to": str(store.dates[-1]),
            "seconds": round(time.time() - t0)}


def _service_for(path: Path):
    from pattern_engine import PatternService
    key = str(path)
    with _lock:
        svc = _services.get(key)
        if svc is None:
            svc = PatternService(data_path=key, threads=None)
            _services[key] = svc
    return svc


def _adhoc_store(ticker: str) -> Path:
    from pattern_engine import load_from_yfinance
    from .peers import find_peers
    path = _stores() / f"adhoc_{ticker.replace('=', '_').replace('^', '_')}"
    npz = path.with_suffix(".npz")
    if npz.exists() and time.time() - npz.stat().st_mtime < 20 * 3600:
        return path
    try:
        peers = find_peers(ticker, n=10)["peers"]
    except Exception:
        peers = []
    store = load_from_yfinance([ticker, *peers], start="2000-01-01", benchmark="SPY")
    store.save(path)
    return path


def search(ticker: str, window: str = "3m", end: Optional[str] = None, universe: str = "auto",
           horizons: tuple[str, ...] = ("1m", "3m", "6m", "1y")) -> dict:
    """window: 1m | 2m | 3m | 6m | 1y (calendar span ending at `end`, default today)."""
    days = {"1m": 31, "2m": 62, "3m": 92, "6m": 183, "1y": 366}.get(window)
    if days is None:
        raise ValueError("window must be one of 1m, 2m, 3m, 6m, 1y")
    end_d = dt.date.fromisoformat(end) if end else dt.date.today()
    start_d = end_d - dt.timedelta(days=days)

    path, scope = None, None
    if universe in ("auto", "sp500", "nasdaq100", "us_all"):
        for name in ([universe] if universe != "auto" else ["us_all", "sp500", "nasdaq100"]):
            p = _stores() / name
            if p.with_suffix(".npz").exists():
                svc = _service_for(p)
                try:
                    svc.engine.daily.index_of(ticker)
                    path, scope = p, name
                    break
                except KeyError:
                    continue
    if path is None:
        path, scope = _adhoc_store(ticker), "ticker + peers (build a full store for wider search)"
    svc = _service_for(path)
    res = svc.summary(ticker=ticker, start=start_d.isoformat(), end=end_d.isoformat(),
                      universe="all", horizons=list(horizons), top_k=6)
    res["searched"] = scope
    try:        # how recent the price history behind this search is
        through = str(svc.engine.daily.dates[-1])[:10]
        res["data_through"] = through
        if (dt.date.today() - dt.date.fromisoformat(through)).days > 7:
            res["stale"] = (f"This price store ends {through}: the recent weeks are missing, so the 'current' shape is old. "
                            "Refresh with `patterns-build` before relying on it.")
    except Exception:
        pass
    res["how_to_read"] = ("verdict per horizon: above/below_baseline = matches did better/worse than random "
                          "windows; no_clear_edge = NOT a forecast. Use news_lookup_window to explain past moves.")
    return res
