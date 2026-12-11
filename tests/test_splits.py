"""Stock splits: trades entered before a split are counted in today's share units."""
import datetime as dt
import time
import pytest

from invest.portfolio import Portfolio, split_adjust, split_factor
from invest.prices import QuoteCache


def _pf(db, provider, splits):
    provider.splits = lambda t: splits.get(t, [])
    return Portfolio(db, QuoteCache(provider))


def test_trade_before_a_split_counts_in_todays_shares(db, provider):
    pf = _pf(db, provider, {"AAPL": [("2024-06-10", 10.0)]})
    pf.add_trade("AAPL", "buy", 10, 400.0, date="2023-03-01")       # as on the broker's confirmation
    pf.add_trade("AAPL", "buy", 5, 50.0, date="2024-09-01")         # after the split: unchanged
    p = pf.positions()["AAPL"]
    assert p.shares == 105 and p.cost == 10 * 400 + 5 * 50           # 100 + 5 shares; money paid is the same
    rows = {t["date"]: t for t in pf.transactions("AAPL")}
    assert rows["2023-03-01"]["shares"] == 10 and rows["2023-03-01"]["split_factor"] == 10.0     # shown as entered
    assert rows["2024-09-01"]["split_factor"] == 1.0
    pf.add_trade("AAPL", "sell", 100, 60.0, date="2024-10-01")      # selling 100 of today's shares is allowed
    assert pf.positions()["AAPL"].shares == 5


def test_typed_holding_is_only_adjusted_for_splits_after_it_was_typed(db, provider):
    pf = _pf(db, provider, {"AAPL": [("2024-06-10", 10.0)]})
    pf.set_shares("AAPL", 100, avg_cost=40.0, date="2023-01-01")    # typed today "I own 100 since 2023": already current
    assert pf.positions()["AAPL"].shares == 100
    old = {"ticker": "AAPL", "shares": 10.0, "price": 400.0, "date": "2023-01-01", "source": "shares", "created_at": "2023-01-01 10:00:00"}
    assert split_factor(old, [("2024-06-10", 10.0)]) == 10.0        # typed before the split: the count was true then
    assert split_factor({**old, "created_at": None}, [("2024-06-10", 10.0)]) == 1.0      # unknown: left alone


def test_several_splits_reverse_splits_and_the_split_day(db, provider):
    sp = [("2020-08-31", 4.0), ("2024-06-10", 10.0)]
    t = {"ticker": "X", "shares": 1.0, "price": 800.0, "date": "2019-01-01", "source": "trade"}
    assert split_adjust([t], {"X": sp})[0]["shares"] == 40 and split_adjust([t], {"X": sp})[0]["price"] == 20
    assert split_factor({**t, "date": "2024-06-10"}, sp) == 1.0     # a trade on the split day is already post-split
    assert split_factor({**t, "date": "2024-06-09"}, sp) == 10.0
    assert split_adjust([t], {"X": [("2022-01-01", 0.1)]})[0]["shares"] == 0.1       # 1-for-10 reverse split


def test_no_lookup_for_new_rows_and_failed_lookups_do_not_break(db, provider):
    calls = []

    def splits(t):
        calls.append(t)
        raise ConnectionError("offline")
    provider.splits = splits
    pf = Portfolio(db, QuoteCache(provider))
    pf.add_trade("AAPL", "buy", 1, 100.0, date=dt.date.today().isoformat())
    assert pf.positions()["AAPL"].shares == 1 and calls == []       # nothing older than yesterday: not asked
    pf.add_trade("NVDA", "buy", 2, 100.0, date="2020-01-01")
    assert pf.positions()["NVDA"].shares == 2 and calls.count("NVDA") == 1          # failed lookup: as entered, asked once


def test_history_goes_back_past_a_recent_ipo(db, provider):
    """A holding listed later neither cuts the chart nor adds a jump: before it existed, the line follows
    the other holdings' daily changes, chained back from today's value."""
    import numpy as np
    import pandas as pd
    base = provider.history
    seen = {}

    def history(tickers, start):                   # NVDA "listed" 20 days into the range
        df = base(tickers, start)
        if "NVDA" in df:
            df.loc[df.index[:20], "NVDA"] = np.nan
            seen["df"] = df
        return df
    provider.history = history
    provider.splits = lambda t: []
    pf = Portfolio(db, QuoteCache(provider))
    pf.set_shares("AAPL", 2, avg_cost=100.0)
    pf.set_shares("NVDA", 3, avg_cost=100.0)
    h = pf.history((pd.Timestamp.today() - pd.Timedelta(days=60)).strftime("%Y-%m-%d"), mode="current")
    # Expected values from the test's own data (the fake has no stock prices on weekends, so dates depend on today).
    raw = seen["df"].sort_index()
    df = raw.ffill()[raw[["AAPL", "NVDA"]].notna().any(axis=1)]       # days a stock traded (no weekend points)
    first_any = df.index[0]
    listed = df["NVDA"].first_valid_index()
    pts = {p["date"]: p["value"] for p in h["points"]}
    assert h["points"][0]["date"] == first_any.strftime("%Y-%m-%d")              # not cut at NVDA's listing
    assert h["joined"] == [{"ticker": "NVDA", "from": listed.strftime("%Y-%m-%d")}]
    last = df.index[-1]
    assert abs(pts[last.strftime("%Y-%m-%d")] - (2 * df["AAPL"][last] + 3 * df["NVDA"][last])) < 1e-6   # today's real value
    before = [d for d in df.index if first_any <= d < listed]
    a, b = before[-2], before[-1]                                                   # two days before NVDA existed
    assert abs(pts[a.strftime("%Y-%m-%d")] / pts[b.strftime("%Y-%m-%d")] - df["AAPL"][a] / df["AAPL"][b]) < 1e-9
    after = [d for d in df.index if d > listed]
    c, d_ = after[0], after[1]                                                      # both held: the whole portfolio's change
    whole = (2 * df["AAPL"][d_] + 3 * df["NVDA"][d_]) / (2 * df["AAPL"][c] + 3 * df["NVDA"][c])
    assert abs(pts[d_.strftime("%Y-%m-%d")] / pts[c.strftime("%Y-%m-%d")] - whole) < 1e-9


def test_a_failed_split_lookup_raises_so_it_is_retried_soon(monkeypatch):
    """yfinance's .splits hides a failed read as "no splits"; that must not be kept for a day."""
    import pandas as pd
    import yfinance as yf
    from invest.prices import YFinanceProvider

    class Tk:
        def __init__(self, t):
            self.t = t

        def history(self, **kw):
            assert kw.get("raise_errors") is True and kw.get("actions") is True
            if self.t == "DOWN":
                raise ConnectionError("chart request failed")
            if self.t == "EMPTY":
                return pd.DataFrame()
            ix = pd.to_datetime(["2024-06-07", "2024-06-10", "2024-06-11"]).tz_localize("America/New_York")
            return pd.DataFrame({"Close": [1200.0, 121.0, 122.0], "Stock Splits": [0.0, 10.0, 0.0]}, index=ix)
    monkeypatch.setattr(yf, "Ticker", Tk)
    p = YFinanceProvider()
    assert p.splits("NVDA") == [("2024-06-10", 10.0)]
    for t in ("DOWN", "EMPTY"):
        with pytest.raises(Exception):
            p.splits(t)


@pytest.mark.skipif(not hasattr(time, "tzset"), reason="the process time zone can only be changed this way on Unix")
def test_a_typed_holding_is_dated_by_the_local_clock(db, provider, monkeypatch):
    """At 01:00 local time in a zone ahead of UTC (still yesterday in UTC), the count is today's: a split that takes
    effect today must not multiply it. SQLite's own clock is UTC; the row is written with the local time."""
    import time_machine
    pf = _pf(db, provider, {})
    with time_machine.travel(dt.datetime(2026, 6, 10, 1, 0, tzinfo=dt.timezone(dt.timedelta(hours=3))), tick=False):
        monkeypatch.setenv("TZ", "Asia/Jerusalem")
        time.tzset()
        try:
            pf.set_shares("AAPL", 100, avg_cost=40.0)
            row = db.one("SELECT created_at FROM transactions WHERE ticker='AAPL'")
        finally:
            monkeypatch.undo()                                  # the original TZ (or none) back, then re-read
            time.tzset()
    assert row["created_at"].startswith("2026-06-10 01:00")


def test_a_failed_re_read_keeps_the_splits_read_before():
    from conftest import FakeProvider
    from invest.prices import QuoteCache

    class P(FakeProvider):
        ok = True

        def splits(self, t):
            if not self.ok:
                raise ConnectionError("down")
            return [("2024-06-10", 10.0)]

    p = P()
    qc = QuoteCache(p)
    assert qc.splits(["AAPL"])["AAPL"] == [("2024-06-10", 10.0)]
    p.ok = False
    qc._splits["AAPL"] = (0.0, *qc._splits["AAPL"][1:])     # the day's entry ran out
    assert qc.splits(["AAPL"])["AAPL"] == [("2024-06-10", 10.0)]


def test_splits_yahoo_never_told_give_an_honest_answer_not_a_sell_error(db):
    """After a restart while Yahoo is down, a sale after a split looks bigger than the buy: the page says why."""
    from fastapi.testclient import TestClient
    from conftest import FakeProvider
    from invest.app import create_app

    class P(FakeProvider):
        ok = True

        def splits(self, t):
            if not P.ok:
                raise ConnectionError("down")
            return [("2024-06-10", 10.0)] if t == "AAPL" else []

    app = create_app(db, P(), serve_web=False, background=False)
    pf = app.state.portfolio
    pf.add_trade("AAPL", "buy", 10, 1000, "2024-01-02")
    pf.add_trade("AAPL", "sell", 50, 100, "2024-07-01")
    pf.add_trade("NVDA", "buy", 1, 100, "2024-01-02")
    P.ok = False
    c = TestClient(create_app(db, P(), serve_web=False, background=False))     # a restart: nothing read yet
    r = c.get("/api/portfolio")
    assert r.status_code == 503 and "AAPL's stock splits" in r.json()["detail"]
    P.ok = True
    c = TestClient(create_app(db, P(), serve_web=False, background=False))
    s = c.get("/api/portfolio").json()
    assert s["splits_unread"] is None and {h["ticker"]: h["shares"] for h in s["holdings"]}["AAPL"] == 50


def test_a_list_from_yesterday_is_not_known_today_when_the_reread_fails(monkeypatch):
    import datetime as dt
    from invest import prices as P
    calls = {"n": 0}

    class Prov:
        def splits(self, t):
            calls["n"] += 1
            if calls["n"] > 1:
                raise RuntimeError("Yahoo down")
            return [("2020-01-02", 4.0)]
    q = P.QuoteCache(Prov())
    assert q.splits(["AAA"]) == {"AAA": [("2020-01-02", 4.0)]} and q.splits_unread(["AAA"]) == []
    t, sp = q._splits["AAA"][0], q._splits["AAA"][2]
    q._splits["AAA"] = (t, (dt.date.today() - dt.timedelta(days=1)).isoformat(), sp)   # read yesterday
    assert q.splits(["AAA"]) == {"AAA": [("2020-01-02", 4.0)]}                       # the old list is kept...
    assert q.splits_unread(["AAA"]) == ["AAA"]                                        # ...but said to be unread today
