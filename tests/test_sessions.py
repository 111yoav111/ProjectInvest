"""US sessions with the night session (Nasdaq and NYSE Arca, 21:00-04:00 New York since 2026-12-06). Pure functions on
fixed timestamps: never today's date."""
import pandas as pd
import pytest

from invest import stock
from invest.prices import ext_from_bars, session_at, us_market_state

NY = "America/New_York"


@pytest.mark.parametrize("when, want", [
    ("2026-12-06 20:59", "closed"),     # Sunday before the first night session
    ("2026-12-06 21:00", "night"),      # Sunday night = Monday's trade date
    ("2026-12-07 03:59", "night"),
    ("2026-12-07 04:00", "pre"),
    ("2026-12-07 09:30", "open"),
    ("2026-12-07 16:00", "post"),
    ("2026-12-07 20:30", "closed"),     # the daily pause
    ("2026-12-10 22:00", "night"),      # Thursday night = Friday's
    ("2026-12-11 21:30", "closed"),     # Friday night: no session until Sunday
    ("2026-12-12 12:00", "closed"),     # Saturday
    ("2027-07-14 02:00", "night"),      # summer time
    ("2027-07-14 10:00", "open"),
])
def test_the_session_at_a_new_york_time(when, want):
    t = pd.Timestamp(when, tz=NY)
    assert session_at(t) == want
    assert us_market_state(t.tz_convert("UTC")) == want


def test_a_night_trade_is_labelled_night_and_measured_from_the_last_close():
    idx = pd.DatetimeIndex([pd.Timestamp("2026-12-04 19:55", tz=NY), pd.Timestamp("2026-12-06 22:10", tz=NY)])
    e = ext_from_bars(pd.Series([100.0, 102.0], index=idx), 100.0)
    assert e["session"] == "night" and e["change_pct"] == pytest.approx(0.02)
    late = pd.Series([101.0], index=pd.DatetimeIndex([pd.Timestamp("2026-12-07 20:05", tz=NY)]))
    assert ext_from_bars(late, 100.0)["session"] == "post"            # a print in the pause still counts as after hours
    regular = pd.Series([101.0], index=pd.DatetimeIndex([pd.Timestamp("2026-12-07 11:00", tz=NY)]))
    assert ext_from_bars(regular, 100.0) is None


def test_the_stock_page_says_night_session_for_a_us_listing_yahoo_calls_closed(monkeypatch):
    monkeypatch.setattr(stock, "us_market_state", lambda: "night")
    assert stock.market_state({"marketState": "CLOSED", "quoteType": "EQUITY"}, "AAPL") == "night"
    assert stock.market_state({"marketState": "CLOSED", "quoteType": "EQUITY"}, "VOD.L") == "closed"
    assert stock.market_state({"marketState": "PRE", "quoteType": "EQUITY"}, "AAPL") == "pre"
    assert stock.market_state({"marketState": "CLOSED", "quoteType": "CRYPTOCURRENCY"}, "BTC-USD") == "24h"
