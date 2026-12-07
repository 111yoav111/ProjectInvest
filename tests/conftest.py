"""Offline fixtures: a fake price provider, so tests never touch the network."""
from __future__ import annotations

import time

import numpy as np
import pandas as pd
import pytest

from invest.db import DB
from invest.prices import Quote

PRICES = {  # ticker: (price, prev_close, currency)
    "AAPL": (200.0, 196.0, "USD"),
    "NVDA": (100.0, 102.0, "USD"),
    "XYZ.TA": (50.0, 49.0, "ILS"),
    "BTC-USD": (60000.0, 59000.0, "USD"),
    "ILSUSD=X": (0.25, 0.25, "USD"),
    "USDILS=X": (4.0, 4.0, "ILS"),
    "EURUSD=X": (1.1, 1.1, "USD"),
}
META = {
    "AAPL": ("Apple Inc.", "stock", "Technology"),
    "NVDA": ("NVIDIA", "stock", "Technology"),
    "XYZ.TA": ("Xyz", "stock", "Healthcare"),
    "BTC-USD": ("Bitcoin USD", "crypto", None),
}


class FakeProvider:
    name = "fake"

    def __init__(self):
        self.calls: list[list[str]] = []

    def quotes(self, tickers):
        self.calls.append(list(tickers))
        return {t: Quote(t, PRICES[t][0], PRICES[t][1], PRICES[t][2], time.time()) for t in tickers if t in PRICES}

    def history(self, tickers, start):
        idx = pd.date_range(start, periods=42)          # calendar days, like crypto
        df = pd.DataFrame({t: np.linspace(PRICES[t][0] * 0.9, PRICES[t][0], len(idx))
                           for t in tickers if t in PRICES}, index=idx)
        stocks = [t for t in df if not t.endswith("-USD")]
        df.loc[idx.dayofweek >= 5, stocks] = np.nan    # stocks don't trade on weekends
        return df

    def meta(self, ticker):
        name, kind, sector = META.get(ticker, (ticker, "other", None))
        return {"ticker": ticker, "name": name, "kind": kind, "currency": PRICES[ticker][2],
                "exchange": None, "sector": sector, "industry": None, "country": None}

    def search(self, q):
        return [{"ticker": t, "name": m[0], "exchange": None, "kind": m[1]}
                for t, m in META.items() if q.lower() in (t + m[0]).lower()]


@pytest.fixture
def db(tmp_path):
    d = DB(tmp_path / "t.db")
    yield d
    d.close()


@pytest.fixture
def provider():
    return FakeProvider()


@pytest.fixture(autouse=True)
def _no_open_dataset(monkeypatch):
    """Tests run offline: the open dataset is empty unless a test fills it."""
    from invest.disclosures import opendata
    monkeypatch.setitem(opendata._cache, "rows", [])
    monkeypatch.setitem(opendata._cache, "at", 1e12)
    monkeypatch.setitem(opendata._cache, "busy", False)


@pytest.fixture(autouse=True)
def _test_today():
    """INVEST_TEST_TODAY=YYYY-MM-DD runs the suite as if that were today (CI runs it on every weekday),
    so a test that only passes on some days of the week fails at once instead of on a random later push."""
    import os
    day = os.environ.get("INVEST_TEST_TODAY")
    if not day:
        yield
        return
    import time_machine
    with time_machine.travel(f"{day} 15:00:00+00:00", tick=True):
        yield


@pytest.fixture(autouse=True)
def _no_installed_claude(monkeypatch):
    """Tests never see an installed Claude Code (CI has none): a test that only passed on a machine with the CLI
    would fail on every push. Tests that need one name a fake with CLAUDE_BIN."""
    import shutil
    from invest import chat
    real = shutil.which
    monkeypatch.setattr(shutil, "which", lambda cmd, *a, **k: None if str(cmd).lower().startswith("claude") else real(cmd, *a, **k))
    monkeypatch.setattr(chat, "_help", {"": ""})                # and no options when none is found, as in CI


@pytest.fixture(autouse=True)
def _yfinance_route_open():
    """Each test starts with yfinance's route open (prices.YF pauses it after repeated failures)."""
    from invest import prices
    prices.YF.n, prices.YF.until = 0, 0.0
    yield
    prices.YF.n, prices.YF.until = 0, 0.0


@pytest.fixture(autouse=True)
def _shared_yahoo_reads_cleared():
    """The tools' shared Yahoo reads (tools/yahoo_cache.py) are per process: each test starts and ends with none."""
    from invest.tools import yahoo_cache
    yahoo_cache.reset()
    yield
    yahoo_cache.reset()
