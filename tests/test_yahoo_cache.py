"""tools/yahoo_cache.py: blocks of one run share Yahoo reads (offline: fake Ticker and fake download)."""
import threading

import pandas as pd

from invest.tools import yahoo_cache


class FakeTicker:
    calls: list = []

    def __init__(self, sym):
        self.sym = sym
        self._trend = None

    @property
    def eps_trend(self):              # yfinance: one earningsTrend read, kept on the object
        if self._trend is None:
            FakeTicker.calls.append((self.sym, "trend"))
            FakeTicker.hold.wait(10)              # a slow read: held until the test lets it go
            self._trend = {"t": self.sym}
        return self._trend

    @property
    def earnings_estimate(self):
        return self.eps_trend

    @property
    def news(self):
        FakeTicker.calls.append((self.sym, "news"))
        FakeTicker.news_read.set()
        return []


def test_blocks_asking_for_the_same_yahoo_data_at_once_make_one_read(monkeypatch):
    FakeTicker.calls, FakeTicker.hold, FakeTicker.news_read = [], threading.Event(), threading.Event()
    monkeypatch.setattr(yahoo_cache, "_make", [FakeTicker])
    ts = [threading.Thread(target=lambda a=a: getattr(yahoo_cache.ticker("AMD"), a))
          for a in ("eps_trend", "earnings_estimate", "eps_trend", "news")]
    for t in ts:
        t.start()
    assert FakeTicker.news_read.wait(10)                            # other data is not held up behind the slow read
    FakeTicker.hold.set()
    for t in ts:
        t.join()
    assert FakeTicker.calls.count(("AMD", "trend")) == 1           # street + financials: one earnings-trend read
    assert yahoo_cache.ticker("AMD")._t is yahoo_cache.ticker("AMD")._t


def _series(n=600, v=10.0):
    return pd.Series([v + i * 0.01 for i in range(n)], index=pd.bdate_range("2024-01-01", periods=n))


def test_closes_download_each_symbol_once_even_when_asked_side_by_side(monkeypatch):
    asked: list[list[str]] = []
    gate = threading.Event()

    def bulk(tickers):
        asked.append(sorted(tickers))
        gate.wait(1)
        return pd.DataFrame({t: _series() for t in tickers})

    monkeypatch.setattr(yahoo_cache, "_download", [bulk])
    out: dict = {}
    together = threading.Barrier(4)                  # the three asks start together (each symbol is still downloaded
                                                     # once whichever comes first: the asserts do not need the timing)

    def ask(k, x):
        together.wait()
        out[k] = yahoo_cache.closes(x)
    ts = [threading.Thread(target=ask, args=(k, x))
          for k, x in (("tape", ["AMD", "SPY", "XLK"]), ("price", ["AMD", "SPY"]), ("peers", ["AMD", "NVDA", "INTC"]))]
    for t in ts:
        t.start()
    together.wait()
    gate.set()
    for t in ts:
        t.join()
    flat = [x for a in asked for x in a]
    assert sorted(flat) == ["AMD", "INTC", "NVDA", "SPY", "XLK"]   # every symbol downloaded exactly once
    assert list(out["price"].columns) == ["AMD", "SPY"] and len(out["peers"].columns) == 3
    assert yahoo_cache.closes(["AMD"])["AMD"].equals(out["tape"]["AMD"])   # later asks: no download
    assert len(asked) == len({tuple(a) for a in asked})


def test_a_failed_download_is_not_kept(monkeypatch):
    n = [0]

    def bulk(tickers):
        n[0] += 1
        if n[0] == 1:
            raise RuntimeError("no answer from Yahoo")
        return pd.DataFrame({t: _series() for t in tickers})

    monkeypatch.setattr(yahoo_cache, "_download", [bulk])
    assert yahoo_cache.closes(["AMD"]).empty                              # the caller's fallback takes over
    assert "AMD" in yahoo_cache.closes(["AMD"]).columns                   # and the next ask tries again
