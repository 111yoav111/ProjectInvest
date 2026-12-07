"""Scan area #1: historical pattern search, via packages/pattern_engine.

Two data modes:
  * a big store built once (`python -m invest.tools patterns-build --universe sp500`)
    in DATA_DIR/stores/<universe>.npz: searches the whole universe;
  * otherwise an on-the-fly store: the ticker + its peers + ~65 large, long-listed
    US companies from every sector + SPY, 25 years, rebuilt once a day. The wide
    core matters: more independent past periods = tighter, more honest statistics.
"""
from __future__ import annotations

import datetime as dt
import threading
import time
from pathlib import Path
from typing import Optional

from .. import config

# Liquid, long-listed names across all sectors: the default search universe when no big store was built.
CORE = ("AAPL MSFT NVDA AMZN GOOGL META TSLA AVGO ORCL ADBE CRM AMD INTC QCOM TXN CSCO IBM NFLX DIS CMCSA T VZ "
        "JPM BAC WFC GS MS C AXP V MA BRK-B UNH JNJ LLY PFE MRK ABBV TMO ABT XOM CVX COP SLB CAT DE BA HON GE UPS LMT "
        "WMT COST HD LOW MCD SBUX NKE KO PEP PG NEE DUK AMT PLD LIN").split()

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


def _frame(store):
    """A PriceStore back as a close-price frame (dates x tickers)."""
    import numpy as np
    import pandas as pd
    return pd.DataFrame(np.exp(store.log_close.astype(np.float64)).T, index=pd.DatetimeIndex(store.dates), columns=store.tickers)


def _core_frame(fresh_through):
    """CORE's 26 years of public closes, downloaded once and shared by every ticker's ad-hoc store (about
    6 s of the ~8 s download a new ticker used to wait for). Kept in DATA_DIR/stores/core.npz (~2 MB) and
    downloaded again when it is 20 hours old or a fresh download has a newer day than it."""
    from pattern_engine import PriceStore, load_from_yfinance
    path = _stores() / "core"
    npz = path.with_suffix(".npz")
    if npz.exists() and time.time() - npz.stat().st_mtime < 20 * 3600:
        try:
            core = PriceStore.load(path)
            if fresh_through is None or core.dates[-1] >= fresh_through:
                return _frame(core)
        except Exception:
            pass
    core = load_from_yfinance(list(CORE), start="2000-01-01", benchmark="SPY")
    core.save(path)
    return _frame(core)


def _adhoc_store(ticker: str) -> Path:
    from pattern_engine import PriceStore, load_from_yfinance
    import pandas as pd
    from .peers import find_peers
    # No "." in the name: with_suffix(".npz") would cut "SAP.DE" to "SAP" and share one file with the US "SAP".
    path = _stores() / f"adhoc_{ticker.replace('=', '_').replace('^', '_').replace('.', '_')}"
    npz = path.with_suffix(".npz")
    if npz.exists() and time.time() - npz.stat().st_mtime < 20 * 3600:
        return path
    try:
        peers = find_peers(ticker, n=10)["peers"]
    except Exception:
        peers = []
    own = load_from_yfinance(list(dict.fromkeys([ticker, *peers])), start="2000-01-01", benchmark="SPY")
    fresh = _frame(own)
    core = _core_frame(own.dates[-1] if len(own.dates) else None)
    close = pd.concat([fresh, core.drop(columns=[c for c in core.columns if c in fresh.columns])], axis=1)
    store = PriceStore.from_close_frame(close, benchmark="SPY")
    store.save(path)
    with _lock:
        _services.pop(str(path), None)          # a cached engine on the old file must not be reused
    _prune_adhoc()
    return path


def _prune_adhoc(days: float = 3.0, keep: int = 30) -> None:
    """Ad-hoc stores are a day's cache of public prices (~1.5 MB per ticker): drop the ones nobody used for days, and
    beyond the newest `keep` (a day of browsing many tickers stays under ~50 MB)."""
    cutoff = time.time() - days * 86400
    files = []
    for f in _stores().glob("adhoc_*"):
        try:
            files.append((f.stat().st_mtime, f))
        except OSError:
            pass
    files.sort(reverse=True)
    for i, (mt, f) in enumerate(files):
        if mt < cutoff or i >= keep:
            try:
                f.unlink()
            except OSError:
                pass


def search(ticker: str, window: str = "3m", end: Optional[str] = None, universe: str = "auto",
           horizons: tuple[str, ...] = ("1m", "3m", "6m", "1y")) -> dict:
    """window: 1m | 2m | 3m | 6m | 1y (calendar span ending at `end`, default today)."""
    days = {"1m": 31, "2m": 62, "3m": 92, "6m": 183, "1y": 366}.get(window)
    if days is None:
        raise ValueError("window must be one of 1m, 2m, 3m, 6m, 1y")
    end_d = dt.date.fromisoformat(end) if end else dt.date.today()
    start_d = end_d - dt.timedelta(days=days)

    svc, scope = _resolve(ticker, universe)
    res = svc.summary(ticker=ticker, start=start_d.isoformat(), end=end_d.isoformat(),
                      universe="all", horizons=list(horizons), top_k=6)
    return _stamp(res, svc, scope)


def _resolve(ticker: str, universe: str = "auto"):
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
        path, scope = _adhoc_store(ticker), "ticker + peers + 65 large US companies (build a full store for a wider search)"
    return _service_for(path), scope


def _stamp(res: dict, svc, scope: str) -> dict:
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


_page_cache: dict[tuple, tuple[float, dict]] = {}


def page(ticker: str, window: str = "3m") -> dict:
    """Everything the Patterns page draws: the verdict table (same as the advisor sees)
    plus the shapes: the current window, each top match and what followed, and the
    spread of what followed all matches (cone). Cached 30 minutes."""
    from pattern_engine.agent import summarize
    from pattern_engine.models import PatternQuery
    days = {"1m": 31, "2m": 62, "3m": 92, "6m": 183, "1y": 366}.get(window)
    if days is None:
        raise ValueError("window must be one of 1m, 2m, 3m, 6m, 1y")
    key = (ticker, window, dt.date.today().isoformat())
    hit = _page_cache.get(key)
    if hit and time.time() - hit[0] < 1800:
        return hit[1]
    t0 = time.time()
    end_d = dt.date.today()
    start_d = end_d - dt.timedelta(days=days)
    svc, scope = _resolve(ticker)
    eng = svc.engine
    result = eng.search(PatternQuery(ticker=ticker, start=start_d.isoformat(), end=end_d.isoformat(), universe="all",
                                     horizons=("1m", "3m", "6m", "1y"), top_k=8, include_paths=True))
    out = _stamp(summarize(result, max_matches=8), svc, scope)
    rnd = lambda xs, nd=2: [None if x is None or x != x else round(float(x), nd) for x in xs]
    pct = lambda xs: rnd([None if x is None or x != x else float(x) * 100 for x in xs])     # engine paths are fractions
    step = lambda xs, n=140: xs[::max(1, len(xs) // n)]              # thin long paths: the chart needs ~140 points
    out["matches"] = [{"ticker": m.ticker, "start": m.start, "end": m.end, "similarity": round(m.correlation, 3),
                       "window_path": pct(step(m.window_path or [])), "forward_path": pct(step(m.forward_path or [], 130)),
                       "forward_days": len(m.forward_path or []),
                       "after": {str(f.horizon): None if f.ret is None else round(f.ret * 100, 1) for f in m.forward}}
                      for m in result.matches]
    try:                                    # the shape being searched for, as % from its first day
        import numpy as np
        d = eng.daily
        row = np.exp(d.log_close[d.index_of(ticker)])
        dates = np.asarray(d.dates).astype("datetime64[D]")
        sel = (dates >= np.datetime64(start_d)) & (dates <= np.datetime64(end_d)) & np.isfinite(row)
        px = row[sel]
        out["query_path"] = rnd(step(((px / px[0] - 1) * 100).tolist()))
        out["query_dates"] = [str(dates[sel][0]), str(dates[sel][-1])]
    except Exception:
        out["query_path"] = None
    c = result.cone
    if c:
        k = max(1, len(c["p50"]) // 130)
        out["cone"] = {q: pct(c[q][::k]) for q in ("p10", "p25", "p50", "p75", "p90")}
        out["cone_days"] = len(c["p50"])
    out["seconds"] = round(time.time() - t0, 1)
    _page_cache[key] = (time.time(), out)
    return out
