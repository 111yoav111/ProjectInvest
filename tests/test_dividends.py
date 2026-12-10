"""Dividend income estimated from the trades. The same cases as web/src/local/dividends.test.ts (keep them in step)."""
import datetime as dt

import pytest
from fastapi.testclient import TestClient

from invest.portfolio import dividend_income


def tx(i, ticker, side, shares, date):
    return dict(id=i, ticker=ticker, side=side, shares=shares, price=10.0, fee=0.0, date=date, cost_known=1)


TXS = [tx(1, "AAA", "buy", 10, "2025-01-10"), tx(2, "AAA", "buy", 5, "2025-03-01"), tx(3, "AAA", "sell", 15, "2025-09-01"),
       tx(4, "BBB.L", "buy", 100, "2024-12-01"), tx(5, "CCC.T", "buy", 100, "2025-01-01")]
DIVS = {"AAA": ("USD", [("2025-01-10", 1.0), ("2025-03-01", 0.5), ("2025-06-01", 0.5), ("2025-12-01", 0.5), ("2026-06-01", 9.0)]),
        "BBB.L": ("GBP", [("2024-12-15", 0.1), ("2025-06-15", 0.2)]),
        "CCC.T": ("JPY", [("2025-05-01", 10.0)])}


def test_dividends_count_shares_held_the_day_before_each_ex_date():
    d = dividend_income(TXS, DIVS, {"GBP": 1.25, "JPY": None}, "USD", "2026-03-01")
    assert [(r["year"], r["ticker"], r["currency"], r["amount"], r["payments"]) for r in d["rows"]] == [
        ("2025", "CCC.T", "JPY", 1000.0, 1), ("2025", "BBB.L", "GBP", 20.0, 1), ("2025", "AAA", "USD", 12.5, 2),
        ("2024", "BBB.L", "GBP", 10.0, 1)]
    # a currency without a rate is left out of its year's total, and the year says so
    assert d["years"] == [{"year": "2025", "total": pytest.approx(37.5), "complete": False},
                          {"year": "2024", "total": pytest.approx(12.5), "complete": True}]
    assert "before tax" in d["note"] and "USD" in d["note"]


def test_no_trades_or_no_dividends_is_empty():
    assert dividend_income([], DIVS, {}, "USD", "2026-03-01")["rows"] == []
    assert dividend_income(TXS, {}, {}, "USD", "2026-03-01")["years"] == []


def test_dividends_endpoint_reads_each_stock_once_and_lists_what_failed(db, provider):
    from invest.app import create_app
    asked = []
    today = dt.date.today()
    bought, ex = (today - dt.timedelta(days=10)).isoformat(), (today - dt.timedelta(days=1)).isoformat()

    def dividends(t):
        asked.append(t)
        if t == "NVDA":
            raise RuntimeError("refused")
        return "USD", [(ex, 0.25)]
    provider.dividends = dividends
    app = create_app(db, provider, serve_web=False, background=False)
    with TestClient(app) as c:
        assert c.post("/api/transactions", json={"ticker": "AAPL", "side": "buy", "shares": 4, "price": 100, "date": bought}).status_code == 200
        assert c.post("/api/transactions", json={"ticker": "NVDA", "side": "buy", "shares": 1, "price": 100, "date": bought}).status_code == 200
        d = c.get("/api/dividends").json()
        c.get("/api/dividends")
    assert sorted(asked) == ["AAPL", "NVDA"]          # kept in memory: asked once
    assert d["unread"] == ["NVDA"]
    assert [(r["ticker"], r["amount"]) for r in d["rows"]] == [("AAPL", pytest.approx(1.0))]


def test_provider_dividends_in_the_major_unit(monkeypatch):
    """Yahoo lists a London stock's dividend in pence and a Tel Aviv one's in agorot: they are read in pounds and shekels."""
    import pandas as pd
    import yfinance as yf
    from invest.prices import YFinanceProvider

    class Tk:
        def __init__(self, t):
            self.t = t
            self.history_metadata = {}

        def history(self, **kw):
            assert kw.get("raise_errors") is True and kw.get("actions") is True
            if self.t == "DOWN":
                raise ConnectionError("chart request failed")
            self.history_metadata = {"currency": {"VOD.L": "GBp", "XYZ.TA": "ILA"}.get(self.t, "USD")}
            ix = pd.to_datetime(["2025-06-05", "2025-11-20"]).tz_localize("Europe/London")
            return pd.DataFrame({"Close": [70.0, 72.0], "Dividends": [4.5, 0.0]}, index=ix)
    monkeypatch.setattr(yf, "Ticker", Tk)
    p = YFinanceProvider()
    assert p.dividends("VOD.L") == ("GBP", [("2025-06-05", pytest.approx(0.045))])
    assert p.dividends("XYZ.TA") == ("ILS", [("2025-06-05", pytest.approx(0.045))])
    assert p.dividends("KO") == ("USD", [("2025-06-05", 4.5)])
    with pytest.raises(Exception):
        p.dividends("DOWN")


def test_splits_and_dividends_share_one_history_read(monkeypatch):
    import pandas as pd
    import yfinance as yf
    from invest.prices import YFinanceProvider
    reads = []

    class Tk:
        def __init__(self, t):
            self.t, self.history_metadata = t, {"currency": "USD"}

        def history(self, **kw):
            reads.append(self.t)
            ix = pd.to_datetime(["2024-06-10", "2025-06-05"])
            return pd.DataFrame({"Close": [1.0, 2.0], "Stock Splits": [10.0, 0.0], "Dividends": [0.0, 0.25]}, index=ix)
    monkeypatch.setattr(yf, "Ticker", Tk)
    p = YFinanceProvider()
    assert p.splits("NVDA") == [("2024-06-10", 10.0)]
    assert p.dividends("NVDA") == ("USD", [("2025-06-05", 0.25)])
    assert reads == ["NVDA"]
