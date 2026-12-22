"""OHLC candles for the pro chart (stock.ohlc and /api/stock/{t}/ohlc), offline: yfinance and Yahoo are faked."""
from __future__ import annotations

import sys
import time
import types

import numpy as np
import pandas as pd
import pytest
from fastapi.testclient import TestClient

from invest import stock, yahoo_direct
from invest.app import create_app

T0 = 1_600_000_000            # a fixed day in 2020; the fake returns its own dates, never "today"


def rows(r: dict) -> list[dict]:
    """The response's columns ({t: [...], o: [...], ...}) as one dict per bar, for readable checks."""
    b = r["bars"]
    assert len({len(v) for v in b.values()}) == 1              # every column has one value per bar
    return [dict(zip("tohlcv", x)) for x in zip(b["t"], b["o"], b["h"], b["l"], b["c"], b["v"])]


def frame(n=5, step=86400, tz="America/New_York", **cols) -> pd.DataFrame:
    idx = pd.to_datetime([T0 + i * step for i in range(n)], unit="s", utc=True).tz_convert(tz)
    base = np.arange(1, n + 1, dtype=float) * 10
    data = {"Open": base, "High": base + 2, "Low": base - 1, "Close": base + 1,
            "Volume": np.arange(n) * 100.0, "Dividends": np.zeros(n), "Stock Splits": np.zeros(n)}
    data.update(cols)
    return pd.DataFrame(data, index=idx)


class FakeTicker:
    df = pd.DataFrame()
    currency = "USD"
    calls: list = []

    def __init__(self, sym):
        self.sym = sym
        self.fast_info = {"currency": self.currency, "regularMarketPreviousClose": 9.0}

    def history(self, **kw):
        FakeTicker.calls.append(kw)
        return FakeTicker.df


@pytest.fixture
def yf(monkeypatch):
    FakeTicker.df, FakeTicker.currency, FakeTicker.calls = pd.DataFrame(), "USD", []
    monkeypatch.setitem(sys.modules, "yfinance", types.SimpleNamespace(Ticker=FakeTicker))
    monkeypatch.setattr(yahoo_direct, "chart", lambda *a, **k: (_ for _ in ()).throw(KeyError("unexpected")))
    return FakeTicker


def test_daily_bars_and_events(yf):
    yf.df = frame(5, **{"Dividends": np.array([0, 0.24, 0, 0, 0]), "Stock Splits": np.array([0, 0, 0, 4.0, 0])})
    r = stock.ohlc("AAPL", "1d", "1Y")
    assert r["ticker"] == "AAPL" and r["currency"] == "USD" and r["interval"] == "1d" and r["range"] == "1Y"
    assert not r["clamped"] and r["days"] == 365 and r["prev_close"] is None
    assert [b["t"] for b in rows(r)] == [T0 + i * 86400 for i in range(5)]
    assert rows(r)[0] == {"t": T0, "o": 10.0, "h": 12.0, "l": 9.0, "c": 11.0, "v": 0}
    assert all(isinstance(b["t"], int) and isinstance(b["v"], int) for b in rows(r))
    assert r["events"] == {"dividends": [{"t": T0 + 86400, "amount": 0.24}], "splits": [{"t": T0 + 3 * 86400, "ratio": "4:1"}]}
    assert r["tz"] == "America/New_York"
    newest = pd.Timestamp(T0 + 4 * 86400, unit="s", tz="UTC").tz_convert("America/New_York")
    assert r["gmtoffset"] == int(newest.utcoffset().total_seconds()) == -4 * 3600
    kw = yf.calls[0]
    assert kw["interval"] == "1d" and kw["auto_adjust"] and kw["actions"] and "start" in kw


def test_nan_rows_dropped_and_volume_none(yf):
    yf.df = frame(4, Close=np.array([11, np.nan, 31, 41.0]), Volume=np.array([1, 2, np.nan, 4.0]))
    bars = rows(stock.ohlc("AAPL", "1d", "6M"))
    assert [b["t"] for b in bars] == [T0, T0 + 2 * 86400, T0 + 3 * 86400]
    assert bars[1]["v"] == 0


def test_minor_units_divided(yf):
    yf.currency = "GBp"
    yf.df = frame(2, **{"Dividends": np.array([0, 5.0]), "Stock Splits": np.array([0, 2.0])})
    r = stock.ohlc("VOD.L", "1d", "1M")
    assert r["currency"] == "GBP"
    assert rows(r)[0]["o"] == pytest.approx(0.10) and rows(r)[0]["v"] == 0 and rows(r)[1]["v"] == 100
    assert r["events"]["dividends"][0]["amount"] == pytest.approx(0.05)
    assert r["events"]["splits"][0]["ratio"] == "2:1"


def test_intraday_range_clamped(yf):
    yf.df = frame(3, step=60)
    before = time.time()
    r = stock.ohlc("AAPL", "1m", "1Y")
    assert r["clamped"] and r["days"] == 7
    start = yf.calls[0]["start"].timestamp()
    assert before - 7 * 86400 <= start <= time.time() - 6 * 86400
    r = stock.ohlc("AAPL", "1h", "MAX")
    assert r["clamped"] and r["days"] == 730
    assert not stock.ohlc("AAPL", "5m", "1M")["clamped"]


def test_max_uses_period_and_bar_cap(yf, monkeypatch):
    monkeypatch.setattr(stock, "OHLC_MAX_BARS", 3)
    yf.df = frame(6, step=30 * 86400)
    r = stock.ohlc("AAPL", "1mo", "MAX")
    assert yf.calls[0]["period"] == "max" and r["days"] is None and not r["clamped"]
    assert [b["t"] for b in rows(r)] == [T0 + i * 30 * 86400 for i in (3, 4, 5)]


def test_one_day_prev_close(yf):
    yf.df = frame(3, step=300)
    r = stock.ohlc("AAPL", "5m", "1D")
    assert yf.calls[0]["period"] == "1d" and r["prev_close"] == 9.0


def test_bad_values():
    with pytest.raises(ValueError):
        stock.ohlc("AAPL", "2m", "1Y")
    with pytest.raises(ValueError):
        stock.ohlc("AAPL", "1d", "forever")


def test_fallback_to_yahoo_direct(yf, monkeypatch):
    seen = {}
    ts = [T0 + 120, T0, T0 + 60, T0 + 60, T0 + 180]     # unsorted, one duplicate

    def chart(ticker, rng="1d", interval="5m", prepost=False, period1=None, period2=None):
        seen.update(ticker=ticker, interval=interval, period1=period1, period2=period2)
        return {"meta": {"currency": "ILA", "exchangeTimezoneName": "Asia/Jerusalem", "gmtoffset": 7200},
                "timestamp": ts,
                "indicators": {"quote": [{"open": [3, 1, 2, 2, None], "high": [3, 1, 2, 2, 4],
                                          "low": [3, 1, 2, 2, 4], "close": [3, 1, 2, 2, 4],
                                          "volume": [30, 10, None, None, 40]}]},
                "events": {"dividends": {str(T0): {"amount": 50, "date": T0}}}}
    monkeypatch.setattr(yahoo_direct, "chart", chart)
    r = stock.ohlc("XYZ.TA", "1h", "1M")
    assert seen["interval"] == "60m" and seen["period1"] < seen["period2"]
    assert r["currency"] == "ILS" and r["tz"] == "Asia/Jerusalem" and r["gmtoffset"] == 7200
    assert [b["t"] for b in rows(r)] == [T0, T0 + 60, T0 + 120]          # sorted, unique, None open dropped
    assert rows(r)[0] == {"t": T0, "o": 0.01, "h": 0.01, "l": 0.01, "c": 0.01, "v": 10}
    assert rows(r)[1]["v"] == 0
    assert r["events"]["dividends"] == [{"t": T0, "amount": 0.5}]


def test_fallback_empty_is_key_error(yf, monkeypatch):
    monkeypatch.setattr(yahoo_direct, "chart", lambda *a, **k: {"meta": {}, "timestamp": [], "indicators": {"quote": [{}]}})
    with pytest.raises(KeyError):
        stock.ohlc("NOPE", "1d", "1Y")


def test_endpoint(db, provider, yf):
    yf.df = frame(2)
    c = TestClient(create_app(db, provider, serve_web=False, background=False))
    r = c.get("/api/stock/aapl/ohlc?interval=1d&range=1y")
    assert r.status_code == 200
    j = r.json()
    assert j["ticker"] == "AAPL" and j["range"] == "1Y" and len(j["bars"]["t"]) == 2 and set(j["bars"]) == set("tohlcv") and j["gmtoffset"] == -4 * 3600
    assert c.get("/api/stock/AAPL/ohlc?interval=2m").status_code == 400
    assert c.get("/api/stock/AAPL/ohlc?range=forever").status_code == 400


class EarnTicker:
    def __init__(self, sym):
        self.sym = sym

    def get_earnings_dates(self, limit=24):
        idx = pd.to_datetime(["2020-01-28 16:30", "2020-04-30 16:30", "2020-07-30 16:30"]).tz_localize("America/New_York")
        return pd.DataFrame({"EPS Estimate": [1.0, 1.1, 1.2]}, index=idx)

    @property
    def calendar(self):
        return {"Earnings Date": [pd.Timestamp("2020-07-30").date()]}


def test_earnings_dates_and_next(monkeypatch):
    import datetime as dt
    monkeypatch.setitem(sys.modules, "yfinance", types.SimpleNamespace(Ticker=EarnTicker))
    stock._earn_cache.clear()
    r = stock.earnings("AAPL", today=dt.date(2020, 5, 1))         # the day is given: nothing depends on today
    assert r["dates"] == ["2020-01-28", "2020-04-30", "2020-07-30"]
    assert r["next"] == "2020-07-30" and r["in_days"] == 90


def test_earnings_missing_is_empty(monkeypatch):
    import datetime as dt

    class NoEarn:
        def __init__(self, sym):
            pass

        def get_earnings_dates(self, limit=24):
            raise KeyError("no earnings for an ETF")
        calendar = {}
    monkeypatch.setitem(sys.modules, "yfinance", types.SimpleNamespace(Ticker=NoEarn))
    stock._earn_cache.clear()
    r = stock.earnings("SPY", today=dt.date(2020, 5, 1))
    assert r["dates"] == [] and r["next"] is None and r["in_days"] is None


def test_stock_calendar_earnings_and_dividends(monkeypatch):
    import datetime as dt

    class DivTicker(EarnTicker):
        info = {"currency": "USD", "dividendRate": 1.04, "dividendYield": 0.42, "exDividendDate": 1596153600,   # 2020-07-31
                "dividendDate": 1597276800, "lastDividendValue": 0.26, "lastDividendDate": 1588896000}
    monkeypatch.setitem(sys.modules, "yfinance", types.SimpleNamespace(Ticker=DivTicker))
    stock._earn_cache.clear(); stock._cal_cache.clear()
    r = stock.calendar("AAPL", today=dt.date(2020, 5, 1))
    assert r["earnings"] == {"next": "2020-07-30", "in_days": 90, "last": "2020-04-30"}
    assert r["dividends"] == {"yield_pct": 0.42, "rate": 1.04, "ex_date": "2020-07-31", "pay_date": "2020-08-13",
                              "last": {"date": "2020-05-08", "amount": 0.26}}

    class NoDiv(EarnTicker):
        info = {"currency": "ILA"}
    monkeypatch.setitem(sys.modules, "yfinance", types.SimpleNamespace(Ticker=NoDiv))
    stock._earn_cache.clear(); stock._cal_cache.clear()
    assert stock.calendar("XYZ.TA", today=dt.date(2020, 5, 1))["dividends"] is None


def test_prices_rounded_and_small_prices_keep_digits(yf):
    yf.df = frame(3, Open=np.array([270.8299865722656] * 3), Close=np.array([270.83000183105469] * 3))
    b = rows(stock.ohlc("AAPL", "1d", "1Y"))[0]
    assert b["o"] == 270.83 and b["c"] == 270.83            # Yahoo's float noise is gone
    yf.df = frame(3, Open=np.full(3, 0.000123456789), High=np.full(3, 0.0002), Low=np.full(3, 0.0001), Close=np.full(3, 0.00012345678))
    b = rows(stock.ohlc("SHIB-USD", "1d", "1Y"))[0]
    assert b["o"] == 0.00012346 and b["c"] == 0.00012346    # sub-dollar prices keep 8 decimals


def test_fast_json_and_its_fallback(monkeypatch):
    import json as std
    from invest import app as app_mod
    obj = {"bars": {"t": [1, 2], "c": [1.5, 270.83]}, "tz": None, "name": "Café"}
    fast = app_mod._dumps(obj)
    monkeypatch.setitem(sys.modules, "orjson", None)           # as if orjson were not installed
    slow = app_mod._dumps(obj)
    assert std.loads(fast) == std.loads(slow) == obj


def test_a_bar_priced_100x_off_is_not_drawn(yf):
    close = np.array([20.0, 20.5, 2050.0, 2060.0, 20.6, 20.7])       # two days in the wrong unit, then back
    f = frame(6, Open=close, High=close * 1.01, Low=close * 0.99, Close=close)
    f.iloc[5, f.columns.get_loc("High")] = 2070.0                    # and one day where only the high is wrong
    yf.df = f
    r = stock.ohlc("AAPL", "1d", "1Y")
    assert max(r["bars"]["h"]) < 22 and r["bars"]["c"] == [20.0, 20.5, 20.5, 20.6, 20.6, 20.7]
