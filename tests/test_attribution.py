"""What moved the portfolio: each holding's price and currency effect, trades as flows. The parts add up exactly.
The sample frame is the same as in web/src/local/local.test.ts ("attribution"), so the phone's port gives the same numbers."""
import datetime as dt

import pytest

from invest.portfolio import Portfolio, attribute, explain, line_parts
from invest.prices import QuoteCache

# AAA (USD) is held, then 3 more are bought on day 2 at 11.50 (fee 1). BBB (EUR, base USD) is sold on day 3 at 22.50
# (fee 0.50) while the euro falls from 1.20 to 1.00.
SAMPLE = {
    "dates": ["2026-03-02", "2026-03-03", "2026-03-04", "2026-03-05"],
    "cols": {
        "AAA": {"px": [10.0, 11.0, 12.0, 11.0], "fx": [1.0, 1.0, 1.0, 1.0], "sh": [5.0, 5.0, 8.0, 8.0],
                "tr": [(2, 3.0, 11.5, 1.0)], "cur": "USD", "fx_known": True},
        "BBB": {"px": [20.0, 20.0, 21.0, 22.0], "fx": [1.1, 1.2, 1.2, 1.0], "sh": [2.0, 2.0, 2.0, 0.0],
                "tr": [(3, -2.0, 22.5, 0.5)], "cur": "EUR", "fx_known": True},
    },
    "line": [94.0, 103.0, 146.4, 88.0], "scale": None, "from_empty": False, "missing": [],
}


def test_each_day_price_plus_currency_plus_flow_is_the_value_change():
    p = attribute(SAMPLE["cols"], 4)
    assert p["AAA"]["price"] == pytest.approx([0, 5, 10.5, 2.5])        # day 2: 5 x +1, plus 3 x (12 - 11.50) - 1 fee
    assert p["AAA"]["fx"] == [0, 0, 0, 0] and p["AAA"]["flow"] == pytest.approx([0, 0, 35.5, 35.5])
    assert p["BBB"]["price"] == pytest.approx([0, 0, 2.4, 5.3])         # day 3: 2 x +1 at 1.20, plus 2 x (22.50 - 22) + 0.50 fee
    assert p["BBB"]["fx"] == pytest.approx([0, 4, 4, -4.8])              # 2 x 20 x +0.10, then 2 x 22 x -0.20
    assert p["BBB"]["flow"] == pytest.approx([0, 0, 0, -44.5])           # the sale: money out, not a loss
    for i in range(4):
        got = sum(x["price"][i] + x["fx"][i] + x["flow"][i] for x in p.values())
        assert got == pytest.approx(SAMPLE["line"][i] - SAMPLE["line"][0])


def test_explain_ranks_holdings_and_adds_up():
    a = explain(SAMPLE, "USD")
    assert a["exact"] and a["from"] == "2026-03-02" and a["to"] == "2026-03-05"
    assert [r["ticker"] for r in a["rows"]] == ["AAA", "BBB"]
    aaa, bbb = a["rows"]
    assert aaa["gain"] == pytest.approx(2.5) and aaa["fx"] is None and aaa["flow"] == pytest.approx(35.5)
    assert aaa["pct"] == pytest.approx(2.5 / (50 + 35.5))               # on what was at work: start value + money put in
    assert bbb["gain"] == pytest.approx(0.5) and bbb["price"] == pytest.approx(5.3) and bbb["fx"] == pytest.approx(-4.8)
    assert bbb["pct"] == pytest.approx(0.5 / 44)
    assert a["gain"] == pytest.approx(3.0) and a["flows"] == pytest.approx(-9.0)
    assert a["start_value"] + a["gain"] + a["flows"] == pytest.approx(a["end_value"])
    assert a["pct"] == pytest.approx(3.0 / (94 + 35.5))


def test_parts_that_do_not_add_up_show_nothing():
    broken = {**SAMPLE, "line": [94.0, 103.0, 146.4, 90.0]}               # a day the line moved for a reason not in the parts
    a = explain(broken, "USD")
    assert not a["exact"] and a["rows"] == [] and a["gain"] is None
    assert line_parts(broken) is None


def test_line_parts_are_running_totals_per_point():
    lp = line_parts(SAMPLE)
    assert lp["tickers"] == ["AAA", "BBB"]
    assert lp["gain"] == [[0, 5, 10.5, 2.5], [0, 4, 6.4, 0.5]]
    assert lp["flow"] == [0, 0, 35.5, -9.0]


def test_from_nothing_the_first_days_buys_are_flows():
    f = {"dates": ["d0", "d1"], "cols": {"AAA": {"px": [10.0, 12.0], "fx": [1.0, 1.0], "sh": [4.0, 4.0],
                                                 "tr": [(0, 4.0, 9.0, 0.0)], "cur": "USD", "fx_known": True}},
         "line": [40.0, 48.0], "scale": None, "from_empty": True, "missing": []}
    a = explain(f, "USD")
    assert a["start_value"] == 0 and a["flows"] == pytest.approx(36) and a["gain"] == pytest.approx(12)   # 4 x (12 - 9)


def _pf(db, provider):
    provider.splits = lambda t: []
    return Portfolio(db, QuoteCache(provider))


def test_portfolio_attribution_adds_up_with_trades_and_currencies(db, provider):
    pf = _pf(db, provider)
    today = dt.date.today()
    day = lambda n: (today - dt.timedelta(days=n)).isoformat()      # noqa: E731
    pf.add_trade("AAPL", "buy", 10, 150, date=day(60))
    pf.add_trade("XYZ.TA", "buy", 100, 40, date=day(50))
    pf.add_trade("AAPL", "sell", 4, 190, date=day(40), fee=1)
    h = pf.history(day(60), "actual")
    a = pf.attribution(day(45))
    assert a["exact"] and {r["ticker"] for r in a["rows"]} == {"AAPL", "XYZ.TA"}
    assert a["start_value"] + a["gain"] + a["flows"] == pytest.approx(a["end_value"])
    aapl = next(r for r in a["rows"] if r["ticker"] == "AAPL")
    xyz = next(r for r in a["rows"] if r["ticker"] == "XYZ.TA")
    assert aapl["flow"] == pytest.approx(-(4 * 190 - 1))                # the sale is money out, not a loss
    assert aapl["fx"] is None and xyz["fx"] is not None and xyz["price"] + xyz["fx"] == pytest.approx(xyz["gain"])
    assert h["parts"]["tickers"] == ["AAPL", "XYZ.TA"]
    pts = [p["value"] for p in h["points"]]
    whole = sum(g[-1] - g[0] for g in h["parts"]["gain"]) + h["parts"]["flow"][-1] - h["parts"]["flow"][0]
    assert whole == pytest.approx(pts[-1] - pts[0], abs=0.05)


def test_since_the_last_close_uses_live_prices_and_todays_trades(db, provider):
    pf = _pf(db, provider)
    pf.add_trade("AAPL", "buy", 10, 150, date="2024-01-02")
    pf.add_trade("NVDA", "buy", 5, 95, date=dt.date.today().isoformat())
    a = pf.attribution(None)
    rows = {r["ticker"]: r for r in a["rows"]}
    assert rows["AAPL"]["gain"] == pytest.approx(10 * (200 - 196))          # the dashboard's Today for a held stock
    assert rows["NVDA"]["gain"] == pytest.approx(5 * (100 - 95)) and rows["NVDA"]["flow"] == pytest.approx(475)
    assert a["start_value"] == pytest.approx(1960) and a["end_value"] == pytest.approx(2000 + 500)


def test_chart_parts_follow_the_chained_line_past_a_recent_ipo(db, provider):
    import numpy as np
    base = provider.history

    def history(tickers, start):                   # NVDA "listed" 20 days into the range
        df = base(tickers, start)
        if "NVDA" in df:
            df.loc[df.index[:20], "NVDA"] = np.nan
        return df
    provider.history = history
    pf = _pf(db, provider)
    pf.set_shares("AAPL", 2, avg_cost=100.0)
    pf.set_shares("NVDA", 3, avg_cost=100.0)
    h = pf.history((dt.date.today() - dt.timedelta(days=60)).isoformat(), mode="current")
    pts = [p["value"] for p in h["points"]]
    lp = h["parts"]
    for i in range(1, len(pts)):
        moved = sum(g[i] - g[0] for g in lp["gain"])
        assert moved == pytest.approx(pts[i] - pts[0], abs=0.05)
    assert lp["flow"] == [0] * len(pts)                                    # today's holdings, valued back: no trades


def test_api_attribution(db, provider):
    from fastapi.testclient import TestClient
    from invest.app import create_app
    c = TestClient(create_app(db, provider, serve_web=False, background=False))
    assert c.get("/api/attribution?range=forever").status_code == 400
    r = c.get("/api/attribution?range=1W")
    assert r.status_code == 200 and r.json()["range"] == "1W" and r.json()["rows"] == []
    assert c.get("/api/attribution?range=1d").json()["range"] == "1D"


def test_a_holding_typed_without_a_date_does_not_jump_this_week(db, provider, monkeypatch):
    """"I own 12 at an average of 100": its whole past gain is not the week's gain; since the start (MAX) it is."""
    pf = _pf(db, provider)
    today = dt.date.today()
    day = lambda n: (today - dt.timedelta(days=n)).isoformat()      # noqa: E731
    pf.add_trade("NVDA", "buy", 1, 90, date=day(60))
    pf.set_shares("AAPL", 12, 100)
    with db.tx() as c:
        c.execute("UPDATE transactions SET date=?, created_at=? WHERE ticker='AAPL'", (day(20), day(20) + " 10:00:00"))
    gain = lambda **kw: next(r for r in pf.attribution(day(41), **kw)["rows"] if r["ticker"] == "AAPL")["gain"]      # noqa: E731
    assert abs(gain()) < 12 * 20                    # what the price did since (the fake's whole range is 180 to 200)
    assert gain(whole=True) > 12 * 75               # from the 100 paid
