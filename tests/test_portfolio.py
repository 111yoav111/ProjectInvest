import pytest

import datetime as dt

from invest.portfolio import Portfolio, build_positions, day_change
from invest.prices import QuoteCache, normalize_currency


def pf(db, provider):
    return Portfolio(db, QuoteCache(provider, ttl=60))


def tx(i, side, shares, price, date="2026-01-01", fee=0.0, t="AAPL"):
    return dict(id=i, ticker=t, side=side, shares=shares, price=price, fee=fee, date=date, cost_known=1)


def test_average_cost_and_realized():
    p = build_positions([tx(1, "buy", 10, 100), tx(2, "buy", 10, 200, "2026-02-01"),
                         tx(3, "sell", 5, 300, "2026-03-01", fee=1)])["AAPL"]
    assert p.shares == 15
    assert p.avg_cost == pytest.approx(150)
    assert p.realized == pytest.approx(5 * (300 - 150) - 1)


def test_cannot_oversell():
    with pytest.raises(ValueError, match="only 1 held"):
        build_positions([tx(1, "buy", 1, 10), tx(2, "sell", 2, 10, "2026-01-02")])


def test_shares_mode_and_snapshot(db, provider):
    p = pf(db, provider)
    p.set_shares("aapl", 10, avg_cost=150, date="2025-01-02")
    s = p.snapshot()
    h = s["holdings"][0]
    assert h["ticker"] == "AAPL" and h["value"] == 2000 and h["pl"] == 500
    assert h["day_change"] == pytest.approx(40)
    assert s["total_value"] == 2000 and h["weight"] == 1.0
    # simple mode replaces, it does not add
    p.set_shares("AAPL", 5)
    h = p.snapshot()["holdings"][0]
    assert h["shares"] == 5 and h["pl"] is None   # no buy price given -> P/L unknown, not faked


def test_amount_mode_converts_to_shares(db, provider):
    p = pf(db, provider)
    shares = p.set_amount("NVDA", 5000)
    assert shares == pytest.approx(50)
    assert p.snapshot()["total_value"] == pytest.approx(5000)


def test_foreign_currency_and_cash(db, provider):
    p = pf(db, provider)
    p.set_shares("XYZ.TA", 100, avg_cost=40)    # 100 * 50 ILS = 5000 ILS = 1250 USD
    p.set_cash("ILS", 400)                        # = 100 USD
    p.set_cash("USD", 900)
    s = p.snapshot()
    assert s["invested_value"] == pytest.approx(1250)
    assert s["cash_value"] == pytest.approx(1000)
    assert s["total_value"] == pytest.approx(2250)
    assert s["holdings"][0]["pl"] == pytest.approx(250)
    assert {g["name"] for g in s["by_sector"]} == {"Healthcare", "Cash"}


def test_trade_log_mode(db, provider):
    p = pf(db, provider)
    p.add_trade("BTC-USD", "buy", 0.5, 50000, "2026-01-05")
    p.add_trade("BTC-USD", "sell", 0.25, 70000, "2026-02-05")
    h = p.snapshot()["holdings"][0]
    assert h["shares"] == pytest.approx(0.25)
    assert h["realized"] == pytest.approx(5000)
    with pytest.raises(ValueError):
        p.add_trade("BTC-USD", "sell", 1, 1, "2026-03-01")
    first = p.transactions("BTC-USD")[-1]["id"]
    with pytest.raises(ValueError):   # deleting the buy would leave a sell with nothing held
        p.delete_trade(first)


def test_unknown_ticker_rejected(db, provider):
    with pytest.raises(ValueError, match="No price"):
        pf(db, provider).set_shares("ZZZZ", 1)


def test_only_held_tickers_are_fetched(db, provider):
    p = pf(db, provider)
    p.set_shares("AAPL", 1, 1)
    provider.calls.clear()
    p.snapshot(force=True)
    assert provider.calls == [["AAPL"]]


def test_history_modes(db, provider):
    p = pf(db, provider)
    p.set_shares("AAPL", 2, 100, date="2026-01-01")
    h = p.history("2025-12-01", "current")
    assert h["points"] and h["points"][-1]["value"] == pytest.approx(400, rel=0.01)
    # range starts on a Saturday: stocks have no price that day; must not read as 0
    h = p.history("2025-11-29", "current")
    assert min(pt["value"] for pt in h["points"]) > 150
    a = p.history("2025-12-01", "actual")
    assert a["points"][0]["date"] >= "2026-01-01"


def test_minor_currency_units():
    assert normalize_currency("ILA", 13300) == ("ILS", 133.0)
    assert normalize_currency("GBp", 250) == ("GBP", 2.5)
    assert normalize_currency("usd", 1) == ("USD", 1)


# ---------------------------------------------------------------- pre-market / after hours (PC)
def test_us_market_state_by_new_york_time():
    import pandas as pd
    from invest.prices import us_market_state
    at = lambda s: pd.Timestamp(s, tz="America/New_York")      # noqa: E731
    assert us_market_state(at("2026-11-10 03:25")) == "night"     # the 23/5 night session (21:00-04:00)
    assert us_market_state(at("2026-11-10 20:30")) == "closed"    # the hour between the two sessions
    assert us_market_state(at("2026-11-10 04:00")) == "pre"
    assert us_market_state(at("2026-11-10 09:30")) == "open"
    assert us_market_state(at("2026-11-10 16:30")) == "post"
    assert us_market_state(at("2026-11-14 10:00")) == "closed"    # Saturday


def test_ext_from_bars_takes_the_newest_bar_outside_regular_hours():
    import pandas as pd
    from invest.prices import ext_from_bars
    idx = pd.DatetimeIndex(["2026-11-09 15:55", "2026-11-09 16:40"], tz="America/New_York")
    e = ext_from_bars(pd.Series([100.0, 100.0], index=idx), 100.0)
    assert e["session"] == "post" and e["change_pct"] == 0.0          # a real trade at the close price still counts
    pre = pd.DatetimeIndex(["2026-11-10 07:50"], tz="America/New_York")
    assert ext_from_bars(pd.Series([102.0], index=pre), 100.0)["session"] == "pre"
    reg = pd.DatetimeIndex(["2026-11-10 11:00"], tz="America/New_York")
    assert ext_from_bars(pd.Series([102.0], index=reg), 100.0) is None
    assert ext_from_bars(pd.Series([], dtype=float, index=pd.DatetimeIndex([], tz="UTC")), 100.0) is None


def test_snapshot_has_extended_hours_for_traded_and_quiet_stocks(db, provider, monkeypatch):
    import pandas as pd
    from invest import prices
    monkeypatch.setattr(prices, "us_market_state", lambda now=None: "pre")
    idx = pd.DatetimeIndex(["2026-11-10 07:55"], tz="America/New_York")
    provider.extended = lambda ts: {"AAPL": pd.Series([204.0], index=idx)}     # NVDA: no pre-market trades
    p = pf(db, provider)
    p.set_shares("AAPL", 10, 100)
    p.set_shares("NVDA", 5, 100)
    p.set_shares("BTC-USD", 0.1, 100)
    hs = {h["ticker"]: h for h in p.snapshot(force=True)["holdings"]}
    assert hs["AAPL"]["ext_session"] == "pre" and hs["AAPL"]["ext_change"] == pytest.approx(40)
    assert hs["NVDA"]["ext_price"] is None and hs["NVDA"]["market_state"] in ("pre", "open", "post", "closed")
    assert hs["BTC-USD"]["market_state"] == "24h"


def test_prev_close_prefers_the_regular_session_close():
    """fast_info['previousClose'] is wrong outside trading hours; the regular-session close is the right one."""
    from invest.prices import prev_close
    assert prev_close({"previousClose": 160.37, "regularMarketPreviousClose": 173.73}) == 173.73
    assert prev_close({"previousClose": 101.5}) == 101.5
    assert prev_close({"regularMarketPreviousClose": float("nan"), "previousClose": 99.0}) == 99.0
    assert prev_close({}) is None


def test_extended_hours_download_is_skipped_when_it_cannot_change(db, provider, monkeypatch):
    """Regular session: nothing to show, no download. Overnight: the last after-hours price is reused."""
    import pandas as pd
    from invest import prices
    calls = []
    idx = pd.DatetimeIndex(["2026-11-10 19:55"], tz="America/New_York")
    provider.extended = lambda ts: calls.append(list(ts)) or {"AAPL": pd.Series([210.0], index=idx)}
    monkeypatch.setattr(prices, "us_market_state", lambda now=None: "open")
    p = pf(db, provider)
    p.set_shares("AAPL", 10, 100)
    h = p.snapshot(force=True)["holdings"][0]
    assert calls == [] and h["market_state"] == "open" and h["ext_price"] is None
    monkeypatch.setattr(prices, "us_market_state", lambda now=None: "closed")
    assert p.snapshot(force=True)["holdings"][0]["ext_price"] == 210.0 and len(calls) == 1
    assert p.snapshot(force=True)["holdings"][0]["ext_price"] == 210.0 and len(calls) == 1      # reused overnight
    monkeypatch.setattr(prices, "us_market_state", lambda now=None: "post")
    p.snapshot(force=True)
    assert len(calls) == 2                                                                       # after hours: always live


def test_history_reuses_downloaded_prices_when_switching_range(db, provider):
    p = pf(db, provider)
    p.set_shares("AAPL", 10, 100, "2026-01-05")
    calls = []
    orig = provider.history
    provider.history = lambda ts, start: calls.append(start) or orig(ts, start)
    wide = p.history("2025-12-01", "actual")
    narrow = p.history("2025-12-20", "current")
    assert len(calls) == 1 and narrow["points"] and wide["points"]
    assert all(pt["date"] >= "2025-12-20" for pt in narrow["points"])
    p.history("2025-06-01", "actual")                  # an older start than what is kept: fetch again
    assert len(calls) == 2


def test_history_switching_actual_and_current_with_a_sold_stock_downloads_once(db, provider):
    p = pf(db, provider)
    p.add_trade("AAPL", "buy", 10, 100.0, date="2025-12-02")
    p.add_trade("NVDA", "buy", 5, 300.0, date="2025-12-02")
    p.add_trade("NVDA", "sell", 5, 310.0, date="2025-12-10")        # sold: "actual" has NVDA, "current" does not
    asked = []
    orig = provider.history
    provider.history = lambda ts, start: asked.append(sorted(ts)) or orig(ts, start)
    cur = p.history("2025-12-01", "current")
    act = p.history("2025-12-01", "actual")
    again = p.history("2025-12-01", "current")
    assert len(asked) == 2 and again["points"] == cur["points"] and act["points"]
    p.history("2025-12-01", "actual")
    assert len(asked) == 2                                             # both sets are in memory now


def test_today_counts_todays_buys_from_their_buy_price():
    today = "2026-03-10"
    old = [tx(1, "buy", 10, 50, "2026-01-01")]
    assert day_change(old, today, 110, 100) == (100, 1000)                          # held before: from the last close
    assert day_change([tx(1, "buy", 4, 105, today, fee=2)], today, 110, 100) == (18, 422)   # bought today: from the price paid
    both = old + [tx(2, "buy", 5, 104, today)]
    assert day_change(both, today, 110, 100) == (100 + 30, 1000 + 520)
    sold = old + [tx(2, "sell", 3, 108, today, fee=1)]                               # sold today: at the sale price
    assert day_change(sold, today, 110, 100) == pytest.approx((7 * 110 + 3 * 108 - 1 - 1000, 1000))
    assert day_change([tx(1, "buy", 2, 30, today)], today, 33, None) == (6, 60)        # a new listing: no last close needed
    assert day_change(old, today, 110, None) == (None, None)


def test_dashboard_today_for_a_holding_bought_today(db, provider):
    p = pf(db, provider)
    p.add_trade("AAPL", "buy", 10, 150, date="2025-01-02")
    p.add_trade("AAPL", "buy", 10, 195, date=dt.date.today().isoformat())
    h = p.snapshot()["holdings"][0]
    assert h["day_change"] == pytest.approx(10 * (200 - 196) + 10 * (200 - 195))
    assert h["day_change_pct"] == pytest.approx(90 / (10 * 196 + 10 * 195))


def test_today_with_a_sale_today_is_measured_against_the_last_close(db, provider):
    """The portfolio's Today %: each holding's change over what it was measured against (last close, plus today's buys),
    not over today's value less the change (that is off by the money a sale today took out)."""
    p = pf(db, provider)
    today = dt.date.today().isoformat()
    p.add_trade("AAPL", "buy", 20, 150, date="2025-01-02")
    p.add_trade("AAPL", "sell", 10, 199, date=today)
    s = p.snapshot()
    day = 10 * 200 + 10 * 199 - 20 * 196
    assert s["holdings"][0]["day_change"] == pytest.approx(day)
    assert s["day_change"] == pytest.approx(day)
    assert s["day_change_pct"] == pytest.approx(day / (20 * 196))


def test_today_counts_a_holding_sold_out_today(db, provider):
    """A whole holding sold today is no longer a row, but its move from the last close to the sale price is part of
    today's change (as in the attribution since the last close)."""
    p = pf(db, provider)
    today = dt.date.today().isoformat()
    p.add_trade("AAPL", "buy", 10, 150, date="2025-01-02")
    p.add_trade("NVDA", "buy", 5, 90, date="2025-01-02")
    p.add_trade("NVDA", "sell", 5, 101, date=today, fee=1)
    s = p.snapshot()
    assert [h["ticker"] for h in s["holdings"]] == ["AAPL"]
    nvda = 5 * 101 - 1 - 5 * 102
    assert s["day_change"] == pytest.approx(10 * (200 - 196) + nvda)
    assert s["day_change_pct"] == pytest.approx((10 * (200 - 196) + nvda) / (10 * 196 + 5 * 102))
    assert s["missing_quotes"] == []
    live = p.attribution(None)
    assert live["exact"] and live["end_value"] - live["start_value"] - live["flows"] == pytest.approx(s["day_change"])


def test_a_holding_typed_today_counts_from_the_last_close(db, provider):
    """"I own 10 AAPL at an average of $100", typed today: not a purchase made today at $100. Today's change is the move
    since the last close (not the whole gain since the purchase), on the dashboard and in the 1D attribution."""
    p = pf(db, provider)
    p.set_shares("AAPL", 10, 100)
    s = p.snapshot()
    assert s["holdings"][0]["day_change"] == pytest.approx(10 * (200 - 196))
    assert s["day_change_pct"] == pytest.approx(4 / 196)
    assert s["total_pl"] == pytest.approx(1000)                     # the whole gain is the P/L, not today's change
    live = p.attribution(None)
    assert live["exact"] and live["gain"] == pytest.approx(40) and live["flows"] == pytest.approx(0)
    assert day_change([dict(tx(1, "buy", 10, 100, "2026-03-10"), source="amount")], "2026-03-10", 200, 196) == (40, 1960)


def _session(provider, monkeypatch, price, prev, session, low=None, high=None):
    from invest.prices import Quote
    monkeypatch.setattr(provider, "quotes", lambda ts: {t: Quote(t, price, prev, "USD", 0.0, session=session, day_low=low or price,
                                                                 day_high=high or price) for t in ts})


@pytest.mark.parametrize("days_later", [0, 1, 3])
def test_today_follows_the_session_not_the_computers_date(db, provider, monkeypatch, days_later):
    """Bought in the last session, looked at after midnight, on the weekend or before the next open: the price is still that
    session's, so the shares still count from the price paid. The next session counts them from the close."""
    p = pf(db, provider)
    now = dt.date.today()
    day = (now - dt.timedelta(days=days_later)).isoformat()
    p.add_trade("AAPL", "buy", 10, 195, date=day)
    _session(provider, monkeypatch, 200, 190, day)
    s = p.snapshot(force=True)
    assert s["day_change"] == pytest.approx(50) and s["day_change_pct"] == pytest.approx(50 / 1950)
    assert p.attribution(None)["gain"] == pytest.approx(50)
    p.add_trade("AAPL", "sell", 10, 198, date=day)                      # and sold in it: 198 - 195
    assert p.snapshot()["day_change"] == pytest.approx(30)
    _session(provider, monkeypatch, 205, 200, (now + dt.timedelta(days=1)).isoformat())     # an exchange a day ahead: never past today
    assert p.snapshot(force=True)["day_change"] == pytest.approx(30 if days_later == 0 else 0)


def test_a_holding_typed_the_day_it_was_bought_counts_from_its_price(db, provider, monkeypatch):
    """"I own 10 at $202" typed today, and the stock traded at 202 today: bought today, so Today is measured from 202. At a
    price it did not trade at since the last close it is an older holding: from the last close."""
    p = pf(db, provider)
    _session(provider, monkeypatch, 200, 190, dt.date.today().isoformat(), 192, 204)
    p.set_shares("AAPL", 10, 202)
    assert p.snapshot(force=True)["day_change"] == pytest.approx(-20)
    assert p.attribution(None)["gain"] == pytest.approx(-20)
    p.set_shares("AAPL", 10, 150)
    assert p.snapshot()["day_change"] == pytest.approx(100)
    p.set_shares("AAPL", 10)                                            # no buy price known
    assert p.snapshot()["day_change"] == pytest.approx(100)
    _session(provider, monkeypatch, 200, 190, dt.date.today().isoformat(), 19200, 20400)     # a range in agorot is not used
    p.set_shares("AAPL", 10, 150)
    assert p.snapshot(force=True)["day_change"] == pytest.approx(100)


def test_the_session_comes_with_the_quote():
    from invest.prices import session_fields
    # Dec 21 2026 21:00 UTC is 16:00 in New York (-5 h) and already Dec 22 in Tokyo; prices in agorot come back in shekels
    m = {"regularMarketTime": 1797886800, "gmtoffset": -18000, "regularMarketDayLow": 9000, "regularMarketDayHigh": 9100}
    assert session_fields(m, "ILA") == {"trade_time": 1797886800.0, "session": "2026-12-21", "day_low": 90.0, "day_high": 91.0}
    assert session_fields({**m, "gmtoffset": 32400}, "JPY")["session"] == "2026-12-22"
    assert session_fields({}, "USD") == {"trade_time": None, "session": None, "day_low": None, "day_high": None}


def test_two_sells_at_once_cannot_sell_more_than_held(db, provider):
    """The check and the write are one step, also across two connections (the tools CLI is another process)."""
    import threading
    from invest.db import DB
    pf = Portfolio(db, QuoteCache(provider))
    pf.add_trade("AAPL", "buy", 10, 100.0, date="2024-01-02")
    other = Portfolio(DB(db.path), QuoteCache(provider))
    start, out = threading.Barrier(2), []

    def sell(p):
        start.wait()
        try:
            p.add_trade("AAPL", "sell", 10, 120.0, date="2024-02-01")
            out.append("ok")
        except ValueError:
            out.append("refused")
    ts = [threading.Thread(target=sell, args=(p,)) for p in (pf, other)]
    for t in ts:
        t.start()
    for t in ts:
        t.join()
    assert sorted(out) == ["ok", "refused"]
    assert [t["side"] for t in pf.transactions("AAPL")].count("sell") == 1
    pf.snapshot()                                                    # still readable


def test_deleting_a_buy_a_sell_needs_is_refused(db, provider):
    pf = Portfolio(db, QuoteCache(provider))
    b = pf.add_trade("AAPL", "buy", 10, 100.0, date="2024-01-02")
    pf.add_trade("AAPL", "sell", 10, 120.0, date="2024-02-01")
    with pytest.raises(ValueError):
        pf.delete_trade(b)
    assert len(pf.transactions("AAPL")) == 2


# The same days as web/src/local/local.test.ts "your return (time-weighted)": a buy, a buy, a fall, sold out, a pause, back in.
TWR_PX = [100.0, 110.0, 110.0, 99.0, 100.0, 120.0, 130.0, 143.0]
TWR_SH = [10.0, 10.0, 20.0, 20.0, 0.0, 0.0, 5.0, 5.0]
TWR_RET = [0.0, 0.1, 0.1, -0.01, 0.0, 0.0, 0.0, 0.1]


def test_your_return_leaves_out_your_own_buys_and_sells():
    import numpy as np
    import pandas as pd
    from invest.portfolio import _twr
    idx = pd.date_range("2026-03-02", periods=len(TWR_PX), freq="D")
    p, sh = pd.Series(TWR_PX, index=idx), pd.Series(TWR_SH, index=idx)
    rate = pd.Series(np.ones(len(idx)), index=idx)
    ret = _twr(p * sh, {"AAA": (p, rate, sh, "USD")})
    assert ret.tolist() == pytest.approx(TWR_RET, abs=1e-12)


def test_history_actual_points_carry_your_return(db, provider):
    p = pf(db, provider)
    p.set_shares("AAPL", 2, 100, date="2025-12-03")
    pts = p.history("2025-12-01", "actual")["points"]
    assert pts and pts[0]["ret"] == 0.0
    # with one holding and no trade after the first day, your return is the price's own change
    assert pts[-1]["ret"] == pytest.approx(pts[-1]["value"] / pts[0]["value"] - 1, rel=1e-9)


def test_every_sale_keeps_its_profit_even_when_sold_out(db, provider):
    p = pf(db, provider)
    p.add_trade("AAPL", "buy", 10, 100, date="2025-01-02")
    p.add_trade("AAPL", "sell", 4, 150, date="2025-02-03", fee=1)
    p.add_trade("NVDA", "buy", 5, 80, date="2025-01-02")
    p.add_trade("NVDA", "sell", 5, 70, date="2025-03-04")      # sold out at a loss
    s = p.snapshot()
    assert [h["ticker"] for h in s["holdings"]] == ["AAPL"]
    assert [(x["ticker"], x["date"]) for x in s["sales"]] == [("NVDA", "2025-03-04"), ("AAPL", "2025-02-03")]
    assert s["sales"][0]["profit"] == pytest.approx(-50)
    assert s["sales"][1]["profit"] == pytest.approx(4 * 50 - 1)
    assert s["sales_pl"] == pytest.approx(149)


def test_no_sales_no_sales_profit(db, provider):
    p = pf(db, provider)
    p.add_trade("AAPL", "buy", 10, 100, date="2025-01-02")
    s = p.snapshot()
    assert s["sales"] == [] and s["sales_pl"] is None


def test_a_sale_without_a_buy_price_has_no_profit(db, provider):
    p = pf(db, provider)
    p.set_shares("AAPL", 10, date="2025-01-02")                # no buy price
    p.add_trade("AAPL", "sell", 2, 150, date="2025-02-03")
    s = p.snapshot()
    assert s["sales"][0]["profit"] is None and s["sales_pl"] is None
