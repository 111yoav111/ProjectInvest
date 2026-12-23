"""`performance`: the app's own return against the index over the same days, and the dividends per year."""
import datetime as dt

import pandas as pd
import pytest
import time_machine

from invest.portfolio import Portfolio
from invest.prices import QuoteCache
from invest.tools.performance import INDEX, performance


@pytest.fixture(autouse=True)
def _clock():
    with time_machine.travel(dt.datetime(2026, 2, 10, 15, 0, tzinfo=dt.timezone.utc), tick=True):         # the trades are from 2025
        yield


class WithIndex:
    """The fake provider, plus an index that gains 1 point a day (its own days only: no weekends)."""
    def __init__(self, inner, index=True):
        self.inner, self.index, self.asked = inner, index, []

    def __getattr__(self, name):
        return getattr(self.inner, name)

    def history(self, tickers, start):
        if tickers != [INDEX]:
            return self.inner.history(tickers, start)
        self.asked.append(start)
        if not self.index:
            return pd.DataFrame()
        days = pd.date_range(start, periods=60)
        s = pd.Series([1000.0 + (d - pd.Timestamp("2024-01-01")).days for d in days], index=days)
        return pd.DataFrame({INDEX: s[s.index.dayofweek < 5]})


def make(db, provider, monkeypatch, index=True):
    pf = Portfolio(db, QuoteCache(WithIndex(provider, index)))
    monkeypatch.setattr(pf, "dividends", lambda: {"years": [{"year": "2025", "total": 12.346, "complete": True}], "unread": []})
    pf.ensure_asset("AAPL")
    pf.add_trade("AAPL", "buy", 10, 180.0, date="2025-03-03")
    return pf


def test_the_return_is_the_charts_and_the_index_uses_the_same_days(db, provider, monkeypatch):
    pf = make(db, provider, monkeypatch)
    out = performance(pf, "2025-03-05")["since"]
    pts = pf.history("2025-03-05")["points"]
    assert (out["from"], out["to"]) == (pts[0]["date"], pts[-1]["date"]) and out["portfolio_pct"] == round(pts[-1]["ret"] * 100, 1)

    def level(day):                                                # the index's last close up to that day
        d = pd.Timestamp(day)
        while d.dayofweek >= 5:
            d -= pd.Timedelta(days=1)
        return 1000 + (d - pd.Timestamp("2024-01-01")).days
    sp = (level(out["to"]) / level(out["from"]) - 1) * 100
    assert out["sp500_pct"] == round(sp, 1) and out["ahead_pts"] == round(pts[-1]["ret"] * 100 - sp, 1)


def test_periods_and_dividends(db, provider, monkeypatch):
    pf = make(db, provider, monkeypatch)
    out = performance(pf)
    assert out["since_first_trade"]["from"] >= "2025-03-03" and out["dividends"]["per_year"] == {"2025": 12.35}        # (rounded)
    assert list(out)[:2] == ["this_year", "since_first_trade"]
    assert performance(pf, "2020-01-01")["since"]["from"] >= "2025-03-03"         # never before the first trade
    with pytest.raises(ValueError):
        performance(pf, "last spring")


def test_what_is_missing_is_said(db, provider, monkeypatch):
    with pytest.raises(ValueError, match="no trades yet"):
        performance(Portfolio(db, QuoteCache(WithIndex(provider))))
    out = performance(make(db, provider, monkeypatch, index=False), "2025-03-03")["since"]
    assert out["sp500_pct"] == "did not load" and "ahead_pts" not in out and "portfolio_pct" in out
