"""Stock splits: trades entered before a split are counted in today's share units."""
import datetime as dt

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


def test_history_says_which_holding_made_it_start_late(db, provider):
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
    # The fake has no stock prices on weekends, so the first NVDA price can land a day or two after day 20
    # depending on today's weekday: take the expected start from the data, never from a fixed count.
    df = seen["df"]
    first = df["NVDA"].first_valid_index()
    assert h["started_by"] == ["NVDA"]
    assert h["points"][0]["date"] == first.strftime("%Y-%m-%d") and len(h["points"]) == len(df.loc[first:])
