import pytest

from invest.portfolio import Portfolio, build_positions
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
    p.set_shares("aapl", 10, avg_cost=150)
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
    p.set_shares("TEVA.TA", 100, avg_cost=40)    # 100 * 50 ILS = 5000 ILS = 1250 USD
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
