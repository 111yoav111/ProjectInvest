"""One Yahoo read per process for data several tools need. `brief` runs its blocks side by side, and before this each
block made its own yfinance Ticker and its own price download: the analysts' earnings trend came twice (street and
financials), the price targets twice, and the stock's daily closes three times (tape, peers, price stats).

- `ticker(sym)`: one shared yfinance Ticker per symbol (kept TTL seconds). yfinance keeps every answer on the object, so
  a second block asking for the same data gets it without a request. Reads of the same Yahoo data are taken one at a
  time (a lock per symbol and data group), so two blocks asking at the same moment make one request, while different
  data still loads side by side.
- `closes(tickers)`: two years of daily closes (auto-adjusted, as the tools used), each symbol downloaded once; the
  symbols nobody has asked for yet come in one bulk download, and a block asking for a symbol another block is
  downloading waits for it instead of downloading it again.

Memory only, per process (a CLI run ends with its command; the server keeps at most MAX symbols).
"""
from __future__ import annotations

import threading
import time
from typing import Any, Callable, Optional

import pandas as pd

TTL = 15 * 60
MAX = 400
WAIT = 120.0
# yfinance properties that read the same Yahoo module: one lock for each group, so they never fetch it twice at once.
GROUP = {**{k: "trend" for k in ("earnings_estimate", "eps_trend", "eps_revisions", "revenue_estimate", "growth_estimates",
                                  "get_earnings_estimate", "get_eps_trend", "get_eps_revisions")},
         **{k: "statements" for k in ("financials", "cashflow", "balance_sheet", "quarterly_financials",
                                      "quarterly_cashflow", "quarterly_balance_sheet", "income_stmt", "quarterly_income_stmt")}}

_lock = threading.Lock()
_tickers: dict[str, tuple[float, Any]] = {}
_locks: dict[tuple[str, str], threading.Lock] = {}
_closes: dict[str, tuple[float, pd.Series]] = {}
_inflight: dict[str, threading.Event] = {}
_make: list[Optional[Callable[[str], Any]]] = [None]          # tests put a fake Ticker maker here
_download: list[Optional[Callable[[list[str]], pd.DataFrame]]] = [None]


def _new_ticker(sym: str):
    if _make[0]:
        return _make[0](sym)
    import yfinance as yf
    return yf.Ticker(sym)


def _evict(d: dict, now: float) -> None:
    if len(d) > MAX:
        for k in sorted(d, key=lambda k: d[k][0])[:len(d) - MAX]:
            del d[k]


def ticker(sym: str):
    """The shared yfinance Ticker for `sym`, wrapped so reads of one data group are never fetched twice at once."""
    now = time.time()
    with _lock:
        hit = _tickers.get(sym)
        if not hit or now - hit[0] >= TTL:
            hit = _tickers[sym] = (now, _new_ticker(sym))
            for k in [k for k in _locks if k[0] == sym]:
                del _locks[k]
            _evict(_tickers, now)
    return Shared(sym, hit[1])


class Shared:
    """Attribute reads go to the shared Ticker under that data group's lock (a method is returned as is)."""
    __slots__ = ("_sym", "_t")

    def __init__(self, sym: str, t: Any):
        self._sym, self._t = sym, t

    def __getattr__(self, name: str):
        key = (self._sym, GROUP.get(name, name))
        with _lock:
            lk = _locks.setdefault(key, threading.Lock())
        with lk:
            return getattr(self._t, name)


def _bulk(tickers: list[str]) -> pd.DataFrame:
    if _download[0]:
        return _download[0](tickers)
    import yfinance as yf
    df = yf.download(tickers, period="2y", auto_adjust=True, progress=False)["Close"]
    return df.to_frame(tickers[0]) if isinstance(df, pd.Series) else df


def closes(tickers: list[str]) -> pd.DataFrame:
    """Two years of daily closes for `tickers` (columns; a symbol Yahoo had nothing for is left out). Never raises for a
    failed download: the missing symbols are just not there (callers have their own fallback)."""
    tickers = list(dict.fromkeys(tickers))
    now = time.time()
    need: list[str] = []
    wait: list[threading.Event] = []
    with _lock:
        for t in tickers:
            hit = _closes.get(t)
            if hit and now - hit[0] < TTL:
                continue
            ev = _inflight.get(t)
            if ev:
                wait.append(ev)
            else:
                _inflight[t] = threading.Event()
                need.append(t)
    if need:
        got: dict[str, pd.Series] = {}
        try:
            df = _bulk(need)
            df.index = pd.to_datetime(df.index).tz_localize(None).normalize() if getattr(df.index, "tz", None) \
                else pd.to_datetime(df.index).normalize()
            got = {t: df[t].dropna() for t in need if t in df.columns and df[t].notna().any()}
        except Exception:
            got = {}
        finally:
            with _lock:
                at = time.time()
                for t, s in got.items():
                    _closes[t] = (at, s)
                _evict(_closes, at)
                for t in need:
                    ev = _inflight.pop(t, None)
                    if ev:
                        ev.set()
    for ev in wait:
        ev.wait(WAIT)
    with _lock:
        cols = {t: _closes[t][1] for t in tickers if t in _closes}
    return pd.DataFrame(cols) if cols else pd.DataFrame()


def reset() -> None:
    with _lock:
        _tickers.clear()
        _locks.clear()
        _closes.clear()
        _inflight.clear()
