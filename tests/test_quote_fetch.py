"""The quote cache's fetching: one fetch per ticker in flight, disjoint fetches side by side, the extended-hours
download beside the quotes. Timing-free: threads meet at barriers, so a serial implementation would deadlock
(and time out) instead of passing by luck."""
from __future__ import annotations

import threading

import pandas as pd
import pytest

from conftest import FakeProvider
from invest import prices
from invest.prices import QuoteCache

WAIT = 5.0


class Gate(FakeProvider):
    """quotes() for the tickers in `meet` blocks until `n` such calls are inside it at once."""

    def __init__(self, n: int, meet: set[str]):
        super().__init__()
        self.barrier = threading.Barrier(n, timeout=WAIT)
        self.meet = meet

    def quotes(self, tickers):
        if self.meet & set(tickers):
            self.barrier.wait()
        return super().quotes(tickers)


def _run(fns):
    out, errs = [None] * len(fns), []

    def go(i, f):
        try:
            out[i] = f()
        except Exception as e:       # surfaced below
            errs.append(e)
    th = [threading.Thread(target=go, args=(i, f)) for i, f in enumerate(fns)]
    [t.start() for t in th]
    [t.join(WAIT * 2) for t in th]
    assert not errs, errs
    return out


def test_disjoint_tickers_are_fetched_side_by_side(monkeypatch):
    monkeypatch.setattr(prices, "us_market_state", lambda now=None: "open")
    p = Gate(2, {"AAPL", "XYZ.TA"})
    c = QuoteCache(p)
    a, b = _run([lambda: c.get(["AAPL"]), lambda: c.get(["XYZ.TA"])])   # one waits for the other: a global lock deadlocks
    assert a["AAPL"].price == 200.0 and b["XYZ.TA"].price == 50.0


def test_one_fetch_per_ticker_in_flight(monkeypatch):
    monkeypatch.setattr(prices, "us_market_state", lambda now=None: "open")
    entered, release = threading.Event(), threading.Event()

    class Slow(FakeProvider):
        def quotes(self, tickers):
            entered.set()
            release.wait(WAIT)
            return super().quotes(tickers)
    p = Slow()
    c = QuoteCache(p)
    first = threading.Thread(target=c.get, args=(["AAPL", "NVDA"],))
    first.start()
    assert entered.wait(WAIT)
    got = {}
    second = threading.Thread(target=lambda: got.update(c.get(["AAPL", "BTC-USD"])))
    second.start()
    release.set()
    first.join(WAIT)
    second.join(WAIT)
    assert sorted(map(sorted, p.calls)) == [["AAPL", "NVDA"], ["BTC-USD"]]   # AAPL asked once, BTC-USD on its own
    assert got["AAPL"].price == 200.0 and got["BTC-USD"].price == 60000.0


def test_a_failed_fetch_releases_its_tickers(monkeypatch):
    monkeypatch.setattr(prices, "us_market_state", lambda now=None: "open")

    class Down(FakeProvider):
        def quotes(self, tickers):
            raise ConnectionError("down")
    c = QuoteCache(Down())
    with pytest.raises(ConnectionError):
        c.get(["AAPL"])
    c.provider = FakeProvider()
    assert c.get(["AAPL"])["AAPL"].price == 200.0


def test_extended_hours_download_runs_beside_the_quotes(monkeypatch):
    monkeypatch.setattr(prices, "us_market_state", lambda now=None: "post")
    idx = pd.DatetimeIndex(["2026-11-10 17:55"], tz="America/New_York")
    p = Gate(2, {"AAPL"})

    def extended(ts):
        p.barrier.wait()                 # meets quotes() inside its call: serial downloads would deadlock here
        return {"AAPL": pd.Series([210.0], index=idx), "NVDA": pd.Series([90.0], index=idx)}
    p.extended = extended
    q = QuoteCache(p).get(["AAPL", "XYZ.TA"])
    assert q["AAPL"].ext["session"] == "post" and q["AAPL"].ext["price"] == 210.0
    assert q["AAPL"].market_state == "post" and q["XYZ.TA"].ext is None and q["XYZ.TA"].market_state is None


def test_extended_failure_keeps_the_quotes(monkeypatch):
    monkeypatch.setattr(prices, "us_market_state", lambda now=None: "pre")
    p = FakeProvider()

    def extended(ts):
        raise ConnectionError("down")
    p.extended = extended
    q = QuoteCache(p).get(["AAPL"])
    assert q["AAPL"].price == 200.0 and q["AAPL"].ext is None and q["AAPL"].market_state == "pre"


def test_snapshot_fetches_known_exchange_rates_with_the_prices(db, monkeypatch):
    from invest.portfolio import Portfolio
    monkeypatch.setattr(prices, "us_market_state", lambda now=None: "open")
    p = FakeProvider()
    pf = Portfolio(db, QuoteCache(p))
    pf.set_shares("XYZ.TA", 10, 40.0)
    pf.set_shares("AAPL", 1, 100.0)
    pf.set_cash("EUR", 100.0)
    p.calls.clear()
    s = pf.snapshot(force=True)
    assert [sorted(c) for c in p.calls] == [["AAPL", "EURUSD=X", "ILSUSD=X", "XYZ.TA"]]      # one round, not two
    assert s["total_value"] == pytest.approx(10 * 50 * 0.25 + 200 + 100 * 1.1)
    assert sorted(h["ticker"] for h in s["holdings"]) == ["AAPL", "XYZ.TA"]


def test_snapshot_still_converts_a_currency_first_seen_in_the_prices(db, monkeypatch):
    from invest.portfolio import Portfolio
    monkeypatch.setattr(prices, "us_market_state", lambda now=None: "open")
    p = FakeProvider()
    pf = Portfolio(db, QuoteCache(p))
    pf.set_shares("XYZ.TA", 10, 40.0)
    with db.tx() as c:
        c.execute("UPDATE assets SET currency=NULL")
    pf.quotes = QuoteCache(p)
    p.calls.clear()
    s = pf.snapshot()
    assert p.calls == [["XYZ.TA"], ["ILSUSD=X"]] and s["total_value"] == pytest.approx(10 * 50 * 0.25)


def test_trade_time_comes_with_the_quote_and_is_not_asked_again(monkeypatch):
    """`quote` used to ask for every symbol's last trade time in a second request; the quote's own answer has it."""
    import yfinance as yf
    from invest import yahoo_direct
    from invest.tools import fresh

    class Yf:
        fast_info = {"currency": "USD", "lastPrice": 200.0, "regularMarketPreviousClose": 196.0, "open": 197.0}

        def get_history_metadata(self):
            return {"regularMarketTime": pd.Timestamp(1_700_000_000, unit="s", tz="UTC")}

    class Broken:
        @property
        def fast_info(self):
            raise KeyError("currency")
    monkeypatch.setattr(prices.YF, "until", 0.0)
    monkeypatch.setattr(prices.YFinanceProvider, "_cur_cache", {})
    monkeypatch.setattr(yf, "Ticker", lambda t: Yf() if t == "AAPL" else Broken())
    monkeypatch.setattr(yahoo_direct, "quote", lambda t: {"price": 14060.0, "prev_close": 13970.0, "currency": "ILA",
                                                          "time": 1_700_000_300})
    monkeypatch.setattr(prices, "us_market_state", lambda now=None: "open")
    monkeypatch.setattr(fresh, "_provider", lambda: prices.YFinanceProvider())
    asked = []
    out = fresh.quote(["AAPL", "XYZ.TA"], trade_time=lambda t: asked.append(t))
    assert asked == []
    assert out["quotes"]["AAPL"]["last_trade"] == fresh._ny(1_700_000_000).strftime("%Y-%m-%d %H:%M ET")
    assert out["quotes"]["XYZ.TA"]["last_trade"] == fresh._ny(1_700_000_300).strftime("%Y-%m-%d %H:%M ET")
    assert out["quotes"]["XYZ.TA"]["price"] == 140.6


def test_a_quote_without_its_trade_time_still_gets_one(monkeypatch):
    from invest.tools import fresh
    monkeypatch.setattr(prices, "us_market_state", lambda now=None: "open")
    monkeypatch.setattr(fresh, "_provider", FakeProvider)
    asked = []
    out = fresh.quote(["AAPL"], trade_time=lambda t: asked.append(t) or 1_700_000_000.0)
    assert asked == ["AAPL"] and out["quotes"]["AAPL"]["last_trade"]


def test_epoch_reads_both_kinds_of_trade_time():
    assert prices._epoch(pd.Timestamp(1_700_000_000, unit="s", tz="UTC")) == 1_700_000_000.0
    assert prices._epoch(1_700_000_000) == 1_700_000_000.0
    assert prices._epoch(None) is None and prices._epoch("x") is None and prices._epoch(float("nan")) is None


def _bdays(n):
    return pd.bdate_range("2024-01-01", periods=n)


def test_price_stats_drops_a_bad_print(monkeypatch):
    """One close 100x off was the 52-week high: the stock read as 99% below its high, with a huge drawdown."""
    import sys
    import types

    import numpy as np
    from invest.tools import yahoo
    idx = _bdays(300)
    x = pd.Series(np.linspace(40, 50, 300), index=idx)
    x.iloc[250] *= 100
    df = pd.DataFrame({"XYZ": x, "SPY": np.linspace(500, 600, 300)}, index=idx)
    monkeypatch.setitem(sys.modules, "yfinance", types.SimpleNamespace(download=lambda *a, **k: pd.concat({"Close": df}, axis=1)))
    monkeypatch.setattr(yahoo, "_info", lambda t, ttl_s=0: {"currency": "USD"})
    s = yahoo.price_stats("XYZ")
    assert s["last"] == 50.0 and s["off_52w_high_pct"] == 0.0 and s["max_drawdown_1y_pct"] > -1


def test_price_stats_falls_back_to_the_direct_route(monkeypatch):
    import sys
    import types

    import numpy as np
    from invest import prices as pr
    from invest.tools import yahoo
    idx = _bdays(300)

    def down(*a, **k):
        raise ConnectionError("no answer")
    monkeypatch.setitem(sys.modules, "yfinance", types.SimpleNamespace(download=down))
    monkeypatch.setattr(yahoo, "_info", lambda t, ttl_s=0: {"currency": "ILA"})
    series = {"XYZ.TA": pd.Series(np.linspace(4000, 5000, 300), index=idx), "SPY": pd.Series(np.linspace(500, 600, 300), index=idx)}
    monkeypatch.setattr(pr, "_direct_closes", lambda t, start: series[t])
    s = yahoo.price_stats("XYZ.TA")
    assert s["last"] == 50.0 and s["currency"] == "ILS" and s["vs_market_1y_pct"] is not None


def test_direct_history_keeps_the_currency_it_came_with(monkeypatch):
    """The chart answer names its units: agorot closes are converted without another lookup."""
    from invest import yahoo_direct
    monkeypatch.setattr(prices.YFinanceProvider, "_cur_cache", {})
    monkeypatch.setattr(prices.YF, "until", 1e18)                    # yfinance paused: the direct route only
    ts = [int(pd.Timestamp(d).timestamp()) + 25000 for d in ("2024-03-04", "2024-03-05", "2024-03-06")]
    monkeypatch.setattr(yahoo_direct, "chart", lambda *a, **k: {"meta": {"currency": "ILA", "gmtoffset": 7200},
                                                                "timestamp": ts, "indicators": {"quote": [{"close": [4000.0, 4100.0, 4050.0]}]}})

    def no_lookup(t):
        raise AssertionError("currency asked again")
    monkeypatch.setattr(yahoo_direct, "quote", no_lookup)
    df = prices.YFinanceProvider().history(["XYZ.TA"], "2024-03-01")
    assert list(df["XYZ.TA"]) == [40.0, 41.0, 40.5]
