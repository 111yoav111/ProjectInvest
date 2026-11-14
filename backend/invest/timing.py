"""Time-of-day page: intraday bars from the price source -> packages/intraday_timing.

Shape of the result = web/src/api.ts `Timing` (the phone computes the same thing
on-device with the TypeScript port in web/src/local/timing.ts)."""
from __future__ import annotations

import threading
import time
from collections import Counter
from typing import Optional

import numpy as np

# view -> (history to ask for, bar size, minutes per bar)
VIEWS = {"15m": ("60d", "15m", 15), "30m": ("60d", "30m", 30), "1h": ("730d", "60m", 60)}
TTL = 600.0
_cache: dict[tuple[str, str], tuple[float, dict]] = {}
_daily: dict[str, tuple[float, dict]] = {}        # 5y daily bars per ticker: shared by all three views
_lock = threading.Lock()


def fetch_bars(ticker: str, view: str) -> dict:
    """Raw bars as plain lists: {"t": [epoch...], "minute": [...], "date": [...], "o","h","l","c", "close_min", "tz"}."""
    import yfinance as yf
    period, interval, _ = VIEWS[view]
    tk = yf.Ticker(ticker)
    df = tk.history(period=period, interval=interval, prepost=False, auto_adjust=True)
    if df.empty:
        raise KeyError(f"No intraday history for {ticker}")
    df = df.dropna(subset=["Open", "High", "Low", "Close"])
    if df.empty:       # every bar was empty: a readable "no data" instead of a crash further on
        raise KeyError(f"No intraday prices for {ticker} (every bar was empty)")
    close_min = None
    try:
        end = tk.get_history_metadata()["currentTradingPeriod"]["regular"]["end"]
        end = end.tz_convert(df.index.tz) if hasattr(end, "tz_convert") else None
        close_min = (end.hour * 60 + end.minute) or 1440 if end is not None else None
    except Exception:
        pass
    idx = df.index
    return {"t": [int(x.timestamp()) for x in idx], "minute": list(idx.hour * 60 + idx.minute), "date": [str(d) for d in idx.date],
            "o": df["Open"].tolist(), "h": df["High"].tolist(), "l": df["Low"].tolist(), "c": df["Close"].tolist(),
            "close_min": close_min, "tz": str(idx.tz)}


def fetch_daily(ticker: str) -> dict:
    """Five years of daily opens and closes (for the close-vs-next-open comparison)."""
    import yfinance as yf
    df = yf.Ticker(ticker).history(period="5y", interval="1d", auto_adjust=True).dropna(subset=["Open", "Close"])
    return {"dates": [str(d)[:10] for d in df.index], "open": df["Open"].tolist(), "close": df["Close"].tolist()}


def to_days(b: dict, step: int, now: Optional[float] = None) -> dict:
    """Group bars into full trading days (same bar times every day). Half days and
    days with missing bars are left out; an unfinished last day becomes `today`."""
    by: dict[str, list[int]] = {}
    for i, d in enumerate(b["date"]):
        by.setdefault(d, []).append(i)
    if not by:
        raise KeyError("No intraday bars to group into days")
    shape = Counter(tuple(b["minute"][i] for i in ix) for ix in by.values()).most_common(1)[0][0]
    S = len(shape)
    close_min = b.get("close_min")
    if not close_min or close_min <= shape[-1]:
        close_min = min(shape[-1] + step, 1440)
    dates = sorted(by)
    last = dates[-1]
    now = now or time.time()
    last_ix = by[last]
    # The newest day is "today" while its session is still running (its last bar is recent) or incomplete.
    live = now - b["t"][last_ix[-1]] < step * 60 * 1.5
    full = [d for d in dates if tuple(b["minute"][i] for i in by[d]) == shape and not (d == last and live)]
    grid = lambda k: [[b[k][i] for i in by[d]] for d in full]
    today = None
    # Keep today's bars that sit on the usual grid (the source may append one odd "right now" bar).
    k = 0
    while k < min(len(last_ix), S) and b["minute"][last_ix[k]] == shape[k]:
        k += 1
    last_ix = last_ix[:k]
    if last not in full and last_ix and now - b["t"][last_ix[-1]] < 36 * 3600:
        today = {"date": last, **{name: [b[k][i] for i in last_ix] for name, k in (("open", "o"), ("high", "h"), ("low", "l"), ("close", "c"))}}
    return {"open": grid("o"), "high": grid("h"), "low": grid("l"), "close": grid("c"), "dates": full,
            "slot_starts": list(shape), "close_min": int(close_min), "today": today,
            "dropped_days": len(dates) - len(full) - (1 if today else 0)}


def timing(ticker: str, view: str = "30m", force: bool = False) -> dict:
    from intraday_timing import analyze, overnight
    if view not in VIEWS:
        raise ValueError(f"view must be one of {list(VIEWS)}")
    key = (ticker, view)
    with _lock:
        hit = _cache.get(key)
    if hit and not force and time.time() - hit[0] < TTL:
        return hit[1]
    t0 = time.perf_counter()
    from concurrent.futures import ThreadPoolExecutor
    with _lock:
        dh = _daily.get(ticker)
    with ThreadPoolExecutor(2) as ex:        # intraday bars and the 5y daily bars download side by side
        daily_f = None if dh and time.time() - dh[0] < 6 * 3600 else ex.submit(fetch_daily, ticker)
        raw = fetch_bars(ticker, view)
        t1 = time.perf_counter()
        try:
            dd = dh[1] if daily_f is None else daily_f.result()
            if daily_f is not None:
                with _lock:
                    _daily[ticker] = (time.time(), dd)
            daily_err = None
        except Exception as e:
            dd, daily_err = None, e
    d = to_days(raw, VIEWS[view][2])
    if len(d["dates"]) < 1:
        raise KeyError(f"No complete trading days for {ticker}")
    res = analyze(np.array(d["open"]), np.array(d["high"]), np.array(d["low"]), np.array(d["close"]), dates=d["dates"],
                  slot_starts=d["slot_starts"], close_min=d["close_min"], today=d["today"])
    if dd is not None:
        res["overnight"] = overnight(dd["open"], dd["close"], dd["dates"])
    else:                       # the time-of-day result stands on its own
        res["overnight"] = None
        res["overnight_error"] = f"{type(daily_err).__name__}: {str(daily_err)[:120]}"
    res.update(ticker=ticker, view=view, timezone=raw.get("tz"), dropped_days=d["dropped_days"], source="Yahoo Finance",
               fetched_at=time.time(), ms={"fetch": round((t1 - t0) * 1000), "compute": round((time.perf_counter() - t1) * 1000)})
    with _lock:
        _cache[key] = (time.time(), res)
    return res
