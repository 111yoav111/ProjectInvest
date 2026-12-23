"""Rules mirrored in web/src/importRules.test.ts and web/src/local/trades.test.ts (phone)."""
import datetime as dt

import pytest

from invest.portfolio import Portfolio, build_positions
from invest.prices import QuoteCache


def _pf(db, provider, splits=None):
    provider.splits = lambda t: (splits or {}).get(t, [])
    return Portfolio(db, QuoteCache(provider))


def _t(i=1, **o):
    return {"id": i, "ticker": "AAPL", "side": "buy", "shares": 10.0, "price": 400.0, "fee": 0.0, "date": "2023-03-01",
            "cost_known": 1, "source": "trade", **o}


def test_after_selling_everything_a_new_buy_has_its_own_known_price():
    p = build_positions([_t(cost_known=0, date="2023-01-01"), _t(2, side="sell", date="2024-01-01"),
                         _t(3, shares=2.0, price=50.0, date="2025-01-01")])["AAPL"]
    assert (p.shares, p.cost, p.cost_known, p.sales[0]["profit"]) == (2, 100, True, None)


def test_selling_all_of_a_very_large_number_of_coins_leaves_nothing():
    p = build_positions([_t(shares=33333333.1, price=1e-5), _t(2, shares=11111111.2, price=1e-5),
                         _t(3, side="sell", shares=44444444.300000004, price=2e-5, date="2024-01-01")])["AAPL"]
    assert (p.shares, p.cost) == (0, 0)
    with pytest.raises(ValueError, match="only 10 held"):
        build_positions([_t(), _t(2, side="sell", shares=10.001, date="2024-01-01")])


def test_an_impossible_date_is_refused(db, provider):
    pf = _pf(db, provider)
    today = dt.date.today()
    for day in ("0202-01-06", (today + dt.timedelta(days=30)).isoformat()):
        with pytest.raises(ValueError, match="check the year"):
            pf.add_trade("AAPL", "buy", 1, 100.0, date=day)
        with pytest.raises(ValueError, match="check the year"):
            pf.set_shares("AAPL", 1, 100.0, date=day)
    pf.add_trade("AAPL", "buy", 1, 100.0, date="1990-05-01")
    pf.add_trade("AAPL", "buy", 1, 100.0, date=(today + dt.timedelta(days=1)).isoformat())     # the user's day, ahead of the server's


def test_an_import_replaces_a_stocks_trades_in_one_step(db, provider):
    pf = _pf(db, provider, {"AAPL": [("2024-06-10", 10.0)]})
    held = lambda: (pf.positions()["AAPL"].shares, pf.positions()["AAPL"].cost)      # noqa: E731
    pf.replace_trades("AAPL", [_t(), _t(side="sell", shares=50.0, price=60.0, date="2024-09-01")])     # sold after the split
    assert held() == (50, 2000)
    pf.replace_trades("AAPL", [_t(source="shares", shares=100.0, price=40.0, created_at="2025-01-01")])     # typed after it
    assert held() == (100, 4000)
    pf.replace_trades("AAPL", [_t(source="shares", created_at="2023-03-01")])                    # typed before it
    assert held() == (100, 4000)
    with pytest.raises(ValueError, match="only 100 held"):
        pf.replace_trades("AAPL", [_t(), _t(side="sell", shares=5000.0, date="2024-09-01")])
    assert held() == (100, 4000)                      # refused: nothing changed


def test_the_import_address(db, provider):
    from fastapi.testclient import TestClient
    from invest.app import create_app
    provider.splits = lambda t: []
    with TestClient(create_app(db=db, provider=provider), base_url="http://127.0.0.1") as c:
        body = {"trades": [{"side": "buy", "shares": 2, "price": 100, "date": "2024-01-02", "note": "first"}]}
        assert c.put("/api/holdings/AAPL/trades", json=body).json() == {"saved": 1}
        assert c.put("/api/holdings/AAPL/trades", json={"trades": []}).status_code == 422
        bad = c.put("/api/holdings/AAPL/trades", json={"trades": body["trades"] + [{"side": "sell", "shares": 5, "price": 1, "date": "2024-02-02"}]})
        assert bad.status_code == 400 and "only 2 held" in bad.json()["detail"]
        assert [(t["shares"], t["note"]) for t in c.get("/api/transactions").json()] == [(2, "first")]
