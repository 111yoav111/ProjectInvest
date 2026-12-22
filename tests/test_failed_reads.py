"""A download that failed is said and asked again soon; it is never kept for hours as "there is none"."""
from __future__ import annotations

import datetime as dt
import sys
import time
import types

import numpy as np
import pandas as pd

from invest import stock
from invest.disclosures import insiders
from invest.portfolio import Portfolio
from invest.prices import QuoteCache


def test_history_names_a_holding_whose_prices_did_not_load(db, provider, monkeypatch):
    pf = Portfolio(db, QuoteCache(provider))
    for t in ("AAPL", "NVDA"):
        pf.add_trade(t, "buy", 1, 100, date="2020-01-02")
    real, down = provider.history, {"NVDA"}
    monkeypatch.setattr(provider, "history", lambda ts, start: real([t for t in ts if t not in down], start))
    start = (dt.date.today() - dt.timedelta(days=41)).isoformat()
    for mode in ("actual", "current"):
        assert pf.history(start, mode)["missing"] == ["NVDA"]
    down.clear()
    later = time.time() + 61                     # a minute later it is asked again, not after ten
    monkeypatch.setattr("invest.portfolio.time.time", lambda: later)
    assert pf.history(start, "actual")["missing"] == []


def test_a_dead_symbol_is_not_asked_on_every_load(provider):
    q = QuoteCache(provider)
    for _ in range(3):
        assert set(q.get(["AAPL", "GONE"])) == {"AAPL"}
    assert sum("GONE" in c for c in provider.calls) == 1
    q.get(["GONE"], retry=True)                  # the user is typing it: always asked
    assert sum("GONE" in c for c in provider.calls) == 2


def test_failed_calendar_is_asked_again_soon(monkeypatch):
    class Down:
        def __init__(self, sym):
            pass

        def get_earnings_dates(self, limit=24):
            raise OSError("network")

        @property
        def calendar(self):
            raise OSError("network")

        info = calendar
    monkeypatch.setitem(sys.modules, "yfinance", types.SimpleNamespace(Ticker=Down))
    monkeypatch.setattr(stock, "_earn_cache", {})
    monkeypatch.setattr(stock, "_cal_cache", {})
    day = dt.date(2020, 5, 1)
    assert stock.calendar("KO", today=day)["failed"]
    for cache in (stock._earn_cache, stock._cal_cache):
        assert cache[("KO", day)][0] - time.time() <= stock.CAL_TTL_FAILED


def test_incomplete_insider_answer_is_not_kept(monkeypatch):
    monkeypatch.setattr(insiders, "_hits", {})
    monkeypatch.setattr(insiders, "_yahoo_fetch", lambda t: {"gaps": ["Insider trades did not load."], "insider_trades": [], "institutions": [{"holder": "X"}]})
    insiders._yahoo("KO")
    assert insiders._hits == {}


def test_before_the_open_every_bar_is_pre_market(monkeypatch):
    idx = pd.date_range("2020-06-01 04:00", periods=10, freq="5min", tz="America/New_York")

    class T:
        fast_info = {"currency": "USD", "regularMarketPreviousClose": 100.0}

        def __init__(self, sym):
            pass

        def history(self, **kw):
            return pd.DataFrame({"Close": np.full(10, 112.0)}, index=idx)
    monkeypatch.setitem(sys.modules, "yfinance", types.SimpleNamespace(Ticker=T))
    monkeypatch.setattr(stock.time, "time", lambda: idx[-1].timestamp() + 60)
    pts = stock.series("AAPL", "1D")["points"]
    assert pts and all(p.get("ext") for p in pts)
