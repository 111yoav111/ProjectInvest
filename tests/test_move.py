"""`move` (offline): z-score, net of market and sector, and the cause window."""
from __future__ import annotations

import datetime as dt

import numpy as np
import pandas as pd
import pytest

from invest.tools import move


def frame(n=120, jump=0.08, seed=3):
    """Weekday sessions ending on a fixed Friday; the last session jumps by `jump` while the market moves +1%."""
    idx = pd.bdate_range(end="2026-11-20", periods=n)
    rng = np.random.default_rng(seed)
    m = rng.normal(0, 0.01, n)
    m[-1] = 0.01
    s = 1.5 * m + rng.normal(0, 0.005, n)
    s[-1] = jump
    sec = m + rng.normal(0, 0.003, n)
    sec[-1] = 0.02
    def path(x): return 100 * np.cumprod(1 + x)
    close = pd.DataFrame({"NVDA": path(s), "SPY": path(m), "XLK": path(sec)}, index=idx)
    open_ = close.shift(1).fillna(close.iloc[0]) * 1.0
    open_.iloc[-1, 0] = close.iloc[-2, 0] * 1.05            # gapped up 5%
    vol = pd.DataFrame({"NVDA": [1e6] * (n - 1) + [3e6], "SPY": 1e7, "XLK": 1e6}, index=idx)
    return pd.concat({"Close": close, "Open": open_, "Volume": vol}, axis=1)


def run(df, date="2026-11-20", heads=(), fl=()):
    return move.explain("NVDA", date, prices=lambda t, a, b: df, news=lambda t: list(heads),
                        filings=lambda t, a, b: ([f for f in fl if a < f["ts"] <= b], None), sector_etf=lambda t: ("XLK", "Technology (XLK)"))


def test_move_size_and_net_of_market_and_sector():
    r = run(frame())
    assert r["session"] == "2026-11-20" and r["prev_session"] == "2026-11-19"
    assert r["move_pct"] == 8.0 and r["z"] > 4 and r["as_big_in_prior"].startswith("0 of")
    assert r["market"]["move_pct"] == 1.0 and r["market"]["net_pct"] == 7.0
    assert r["sector"]["net_pct"] == 6.0 and 1.2 < r["market"]["beta_60d"] < 1.8
    assert r["gap_pct"] == 5.0 and r["volume_vs_20d"] == 3.0
    assert r["market_index"] == "S&P 500 (SPY)" and r["sector_fund"] == "Technology (XLK)"


def test_window_is_previous_close_to_this_close_in_exchange_time():
    r = run(frame())
    assert r["window"] == {"from": "2026-11-19 16:00 America/New_York", "to": "2026-11-20 16:00 America/New_York"}


def test_a_cause_counts_only_inside_the_window():
    close_19 = dt.datetime(2026, 11, 19, 21, 0, tzinfo=dt.timezone.utc).timestamp()      # 16:00 New York
    before = {"time": close_19 - 3600, "title": "Old news", "url": "https://example.org/a"}
    inside = {"time": close_19 + 3600, "title": "Results beat", "url": "https://example.org/b"}
    after = {"time": close_19 + 86400 + 3600, "title": "After the close", "url": "https://example.org/c"}
    r = run(frame(), heads=[before, after])
    assert r["cause_status"].startswith("cause not confirmed") and "headlines" not in r.get("in_window", {})
    r = run(frame(), heads=[before, inside, after], fl=[{"form": "8-K", "ts": close_19 + 60, "url": "https://www.sec.gov/x"}])
    assert [h["title"] for h in r["in_window"]["headlines"]] == ["Results beat"]
    assert r["in_window"]["sec_filings"][0]["form"] == "8-K" and r["cause_status"] == "candidates inside the window"


def test_not_a_trading_day_is_refused():
    with pytest.raises(ValueError, match="did not trade on 2026-11-21"):
        run(frame(), date="2026-11-21")


def test_short_history_has_no_z_and_stats_is_pure():
    s = move.stats([100.0, 101.0, 99.0, 104.0], 3)
    assert s["move_pct"] == 5.05 and "z" not in {k for k, v in s.items() if v is not None} and s["z_note"]
    assert s["market"] == "not available"
    with pytest.raises(ValueError):
        move.stats([100.0], 0)


def test_an_old_day_says_the_headlines_did_not_reach_it():
    """The news feed holds only the newest headlines: for a window older than all of them, "cause not confirmed" must
    come with the gap, not read as "nothing happened"."""
    close_20 = dt.datetime(2026, 11, 20, 21, 0, tzinfo=dt.timezone.utc).timestamp()
    later = {"time": close_20 + 5 * 86400, "title": "Much later", "url": "https://example.org/z"}
    r = run(frame(), heads=[later])
    assert r["cause_status"].startswith("cause not confirmed")
    assert any(g.startswith("headlines reach back only to 2026-11-25") for g in r["data_gaps"])
    assert any("headlines not searched" in g for g in run(frame())["data_gaps"])
    before = {"time": close_20 - 3 * 86400, "title": "Old", "url": "https://example.org/a"}
    assert not any("headlines" in g for g in run(frame(), heads=[before, later]).get("data_gaps", []))
