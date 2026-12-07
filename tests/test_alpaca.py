"""The optional night-session prices from Alpaca (alpaca.py; web/src/local/alpaca.test.ts mirrors these cases).
Offline: Alpaca's answers are written here; every time is fixed, never today's."""
from __future__ import annotations

import datetime as dt
from zoneinfo import ZoneInfo

import pytest

from invest import alpaca, prices
from invest.portfolio import ext_via
from invest.prices import QuoteCache
from invest.settings import MASK, get_settings, public_settings, update_settings

NY = ZoneInfo("America/New_York")
NOW = dt.datetime(2026, 12, 8, 3, 0, tzinfo=NY)          # a Tuesday, 03:00 New York: the night session
SNAPS = {
    "AAPL": {"latestTrade": {"t": "2026-12-08T07:45:12.123456789Z", "p": 201.5},
             "latestQuote": {"t": "2026-12-08T07:59:00Z", "ap": 201.7, "bp": 201.3}},
    "BRK.B": {"latestTrade": {"t": "2026-12-07T20:59:00Z", "p": 480.0},          # yesterday's regular session: too old
              "latestQuote": {"t": "2026-12-08T07:58:00Z", "ap": 481.0, "bp": 479.0}},
    "WIDE": {"latestQuote": {"t": "2026-12-08T07:58:00Z", "ap": 12.0, "bp": 10.0}},  # spread 18%: says nothing
    "OLD": {"latestTrade": {"t": "2026-12-07T23:59:00Z", "p": 5.0}},               # 18:59 New York: before tonight
}


class Resp:
    def __init__(self, status, data=None):
        self.status_code, self._data = status, data

    def json(self):
        return self._data


def test_night_starts_at_20_new_york():
    assert alpaca.night_start(NOW) == dt.datetime(2026, 12, 7, 20, 0, tzinfo=NY)
    assert alpaca.night_start(NOW.replace(hour=22)) == dt.datetime(2026, 12, 8, 20, 0, tzinfo=NY)
    summer = dt.datetime(2026, 7, 7, 1, 0, tzinfo=NY)
    assert alpaca.night_start(summer) == dt.datetime(2026, 7, 6, 20, 0, tzinfo=NY)


def test_tonights_trade_else_the_bid_ask_middle_marked_as_an_estimate():
    got = alpaca.parse(SNAPS, NOW)
    assert got["AAPL"] == {"price": 201.5, "time": int(dt.datetime(2026, 12, 8, 7, 45, 12, tzinfo=dt.timezone.utc).timestamp()),
                           "estimate": False}
    assert got["BRK.B"]["price"] == 480.0 and got["BRK.B"]["estimate"] is True
    assert "WIDE" not in got and "OLD" not in got


def test_fetch_sends_the_users_key_and_maps_symbols_back():
    seen = {}

    def get(url, params, headers, timeout):
        seen.update(params=params, headers=headers)
        return Resp(200, SNAPS)
    got = alpaca.fetch(["AAPL", "BRK-B"], ("KEYID1234", "SECRET5678"), NOW, get)
    assert set(got) == {"AAPL", "BRK-B"}
    assert seen["params"] == {"symbols": "AAPL,BRK.B", "feed": "overnight"}
    assert seen["headers"]["APCA-API-KEY-ID"] == "KEYID1234" and seen["headers"]["APCA-API-SECRET-KEY"] == "SECRET5678"


def test_no_key_no_request_and_a_refused_key_pauses():
    calls = []

    def get(*a, **k):
        calls.append(1)
        return Resp(403)
    night = alpaca.Night(lambda: {"sources": {}}, get)
    assert night(["AAPL"], NOW) == {} and not calls
    night = alpaca.Night(lambda: {"sources": {"alpaca_key_id": "KEYID1234", "alpaca_secret": "SECRET5678"}}, get)
    assert night(["AAPL"], NOW) == {} and len(calls) == 1 and "refused" in night.last_error
    assert night(["AAPL"], NOW) == {} and len(calls) == 1             # paused: not asked again right away
    assert alpaca.check({"sources": {}}, get)["ok"] is False


def test_the_quote_cache_asks_only_in_the_night_and_only_without_a_yahoo_night_price(provider, monkeypatch):
    provider.extended = lambda ts: {}
    asked = []

    def night(ts):
        asked.append(list(ts))
        return {t: {"price": 101.0, "time": 1, "estimate": True} for t in ts}
    cache = QuoteCache(provider, night=night)
    monkeypatch.setattr(prices, "us_market_state", lambda: "post")
    q = cache.get(["AAPL"])["AAPL"]
    assert not asked and (q.ext is None or q.ext.get("source") is None)
    monkeypatch.setattr(prices, "us_market_state", lambda: "night")
    q = cache.get(["AAPL", "BTC-USD"], force=True)["AAPL"]
    assert asked == [["AAPL"]]
    assert q.ext["session"] == "night" and q.ext["source"] == "Alpaca" and q.ext["change_pct"] == pytest.approx(101.0 / q.price - 1)
    assert ext_via(q.ext) == "Alpaca, estimate"

    def broken(ts):
        raise RuntimeError("down")
    cache = QuoteCache(provider, night=broken)                         # a failing add-on never breaks prices
    assert cache.get(["AAPL"])["AAPL"].price


def test_the_secret_is_shown_masked_and_a_masked_one_keeps_the_saved_key(db):
    update_settings(db, {"sources": {"alpaca_key_id": "PKTESTKEY1", "alpaca_secret": "abcdefghij1234"}})
    pub = public_settings(get_settings(db))["sources"]
    assert pub["alpaca_key_id"] == "PKTESTKEY1" and pub["alpaca_secret"] == MASK + "1234"
    update_settings(db, {"sources": pub})
    assert get_settings(db)["sources"]["alpaca_secret"] == "abcdefghij1234"
    with pytest.raises(ValueError):
        update_settings(db, {"sources": {"alpaca_secret": "not a key!"}})
