"""The advisor's pictures: every number and sentence is made by code from the data, adds up, and is said the right way round."""
from __future__ import annotations

import pandas as pd
import pytest

from invest import fundamentals, pictures as pic
from invest.chat import ChatRunner
from invest.tools import yahoo


def row(t, **v):
    return {"t": t, "name": t, "size": 1e9, "v": v}


def test_race_picks_winners_the_right_way_round():
    s = pic.race([row("A", growth=20, price=30, calm=1.0, cash=None), row("B", growth=5, price=12, calm=1.1, cash=2)])
    r = {x["key"]: x for x in s["rounds"]}
    assert r["growth"]["win"] == 0 and r["price"]["win"] == 1            # growth: more is better; price: less is better
    assert r["calm"]["win"] is None and "Too close" in r["calm"]["say"]
    assert "cash" not in r and any("cash against its debt" in n for n in s["notes"])      # one side has no figure: no round
    assert [x["wins"] for x in s["stocks"]] == [1, 1] and s["answer"].startswith("It's a tie")
    assert r["growth"]["pos"] == [1.0, 0.25]                             # places are true to the numbers (from zero)


def test_race_of_funds_compares_funds_and_makes_no_claims_about_profit():
    s = pic.race([{**row("F1", cost=0.03, year=8.3, calm=1.4), "kind": "fund"}, {**row("F2", cost=0.2, year=9.1, calm=2.1, price=25), "kind": "fund"}])
    r = {x["key"]: x for x in s["rounds"]}
    assert list(r) == ["year", "cost", "calm"] and r["cost"]["win"] == 0 and r["cost"]["vals"][0] == "$0.03 a year for each $100 you hold"
    assert r["calm"]["win"] == 0                                         # 1.4% against 2.1% a day is no near tie
    assert not any("Not enough data" in n or "no profit" in n for n in s["notes"])
    same = pic.race([{**row("F1", year=8.3), "kind": "fund"}, {**row("F2", year=8.4), "kind": "fund"}])
    assert same["answer"] == "No clear winner on 1 check."
    mixed = pic.race([{**row("BTC-USD", year=5), "kind": "crypto"}, row("A", year=9, growth=3, profit=4)])
    assert [x["key"] for x in mixed["rounds"]] == ["year"] and any("BTC-USD: a fund or a coin" in n for n in mixed["notes"])


def test_race_reads_what_each_ticker_is(monkeypatch):
    from invest.tools import compare
    info = {"F1": {"quoteType": "ETF", "netExpenseRatio": 0.03}, "F2": {"quoteType": "ETF", "netExpenseRatio": 0.2}, "S": {"quoteType": "EQUITY"}}
    monkeypatch.setattr(compare, "_fetch", lambda t: {"info": info[t], "q": [], "a": []})
    monkeypatch.setattr(yahoo, "_closes_2y", lambda ts: pd.DataFrame({t: [100.0 + i % (2 + n) for i in range(300)] for n, t in enumerate(ts)}))
    s, _ = pic._race(["F1", "F2"])
    assert "cost" in [r["key"] for r in s["rounds"]] and not any("no profit expected" in n for n in s["notes"])
    s, _ = pic._race(["F1", "S"])
    assert [n for n in s["notes"] if "no profit expected" in n] == ["S: no profit expected next year, or no estimate, so it sits out the price round."]


def test_race_shows_losses_as_losses():
    s = pic.race([row("A", profit=-131.6), row("B", profit=10)])
    assert s["rounds"][0]["vals"] == ["loses $131.60 of every $100 sold", "keeps $10 of every $100 sold"] and s["rounds"][0]["win"] == 1
    with pytest.raises(ValueError, match="nothing to race"):
        pic.race([row("A", growth=1), row("B", profit=2)])


def test_push_parts_add_up_and_name_the_real_cause():
    m = {"ticker": "T", "move_pct": -6.0, "z": -2.5, "market": {"move_pct": -1.0}, "sector": {"move_pct": -1.5}, "session": "2026-11-20", "in_window": {}}
    s = pic.push(m)
    assert [p["v"] for p in s["parts"]] == [-1.0, -0.5, -4.5] and sum(p["v"] for p in s["parts"]) == s["total"]
    assert "mostly T itself" in s["answer"] and "a rare day" in s["answer"]
    assert any("not confirmed" in n for n in s["notes"])
    split = pic.push({**m, "market": {"move_pct": -3.0}, "sector": "not available"})
    assert [p["k"] for p in split["parts"]] == ["market", "own"] and "partly the whole market and partly T itself" in split["answer"]
    against = pic.push({**m, "move_pct": 1.0, "market": {"move_pct": -3.0}, "sector": "not available"})
    assert "partly" not in against["answer"] and "mostly T itself" in against["answer"]        # it rose against the market


def quarter(period, gross, op, net, growth=None):
    return {"period": period, "revenue": "1.00B", "gross_margin_pct": gross, "op_margin_pct": op, "net_margin_pct": net, "revenue_growth_pct": growth}


def test_money_splits_exactly_100_dollars():
    qs = [quarter("2026-07-31", 75.0, 66.2, 62.0, 10.0)] + [quarter("x", 1, 1, 1)] * 3 + [quarter("2025-07-31", 70, 60, 50)]
    s = pic.money("T", qs, [{"quarter": "2026-10-31", "actual": 2, "estimate": 1}])
    assert round(sum(p["v"] for p in s["parts"]) + s["net"], 1) == 100.0 and s["was"]["net"] == 50
    assert any("A newer quarter (2026-10)" in n for n in s["notes"])
    loss = pic.money("T", [quarter("2026-09-30", 20.0, -100.0, -90.0)], [{"quarter": "2026-09-30", "actual": -0.63, "estimate": -0.73}])
    assert loss["marks_say"] == "It did better than analysts expected in 1 of its last 1 report."        # it lost less: nothing was earned
    assert "loses $90" in loss["answer"] and [p["v"] for p in loss["parts"]] == [80.0, 120.0, -10.0]
    bank = pic.money("B", [{"period": "2026-09-30", "net_margin_pct": 30.5}])
    assert [p["label"] for p in bank["parts"]] == ["All its costs"]
    with pytest.raises(ValueError):
        pic.money("T", [])


def test_hill_says_where_the_price_is():
    s = pic.hill("T", "USD", 95.0, 50.0, 100.0, 80.0, {"mean": 90.0, "n": 5}, 100.0)
    m = {x["k"]: x for x in s["marks"]}
    assert "near the top" in s["answer"] and "5% below its high" in s["answer"]
    assert "-5% on it" in m["paid"]["say"] and "-5.3% from here" in m["target"]["say"] and "18.8% above" in m["avg"]["say"]
    assert "highest price of the year" in pic.hill("T", "USD", 101.0, 50.0, 100.0)["answer"]


def snap(**over):
    h = [{"ticker": "A", "name": "Aaa", "sector": "Tech", "value": 700.0, "day_change": 7.0, "day_change_pct": 0.01},
         {"ticker": "B", "name": "Bbb", "sector": "Tech", "value": 200.0, "day_change": -20.0, "day_change_pct": -0.1}]
    return {"holdings": h, "total_value": 1000.0, "cash_value": 100.0, "invested_value": 900.0, "day_change": -13.0, "day_change_pct": -13 / 913, **over}


def test_tug_adds_up_to_the_day_even_after_a_sale():
    s = pic.tug_portfolio(snap())
    assert [r["t"] for r in s["down"]] == ["B"] and "B pulled the hardest, down" in s["answer"]
    s = pic.tug_portfolio(snap(day_change=-50.0, day_change_pct=-0.05))
    assert any(r["t"] == "Sold today" for r in s["down"]) and "Sold today" not in s["tickers"]
    assert abs(sum(r["v"] for r in s["up"] + s["down"]) - s["total"]) < 0.02


def test_hundred_is_always_100_coins():
    s = pic.hundred(snap())
    assert sum(r["coins"] for r in s["rows"]) == 100 and s["sectors"][0] == {"name": "Tech", "w": 90.0}
    many = [{"ticker": f"T{i}", "value": v, "sector": None} for i, v in enumerate([33.3, 33.3, 33.3, 0.05, 0.05])]
    assert sum(r["coins"] for r in pic.hundred(snap(holdings=many, total_value=100.0, cash_value=0))["rows"]) == 100
    with pytest.raises(ValueError):
        pic.hundred(snap(total_value=0))


def test_clock_calls_a_pattern_only_at_tendency_level():
    slots = [{"label": "09:30", "low_share": 0.6, "low_chance": 0.5}, {"label": "10:30", "low_share": 0.4, "low_chance": 0.5}]
    r = {"slots": slots, "headline": {"start": "09:30", "end": "10:30", "share": 0.6, "chance": 0.5}, "verdict": {"level": "weak"}, "days": 60}
    s = pic.clock(r, "T")
    assert s["win"] is None and "no reliable" in s["answer"] and all("chance" in x["say"] for x in s["slots"])
    assert "tendency" in pic.clock({**r, "verdict": {"level": "tendency"}}, "T")["answer"]


def test_market_insiders_and_deals():
    s = pic.tug_market({"Tech": {"t": "XLK", "pct": -2.0}, "Energy": {"t": "XLE", "pct": 1.0}}, -0.4)
    assert "1 of 2 parts" in s["answer"] and "Best: Energy" in s["answer"]
    side = {"count": 2, "people": 1, "value": "1.50M"}
    s = pic.insiders({"ticker": "T", "insider_trades_6m": {"open_market_buys": side, "open_market_sales": {"count": 0, "people": 0, "value": "0"}}})
    assert "only bought: $1.50M" in s["answer"] and s["buy"]["value"] == 1.5e6
    s = pic.deals({"style": "dip", "scanned": 500, "results": [{"ticker": "T", "off_high_pct": -20.0, "fundamental_pts": 4.0, "why": ["-20% from 52w high", "positive FCF"]}]})
    assert s["dots"][0]["off"] == 20.0 and s["dots"][0]["why"] == ["positive FCF"]


def test_a_report_takes_saved_pictures_only(db):
    p = pic.Pictures(db)
    pid = p.add(pic.hundred(snap()), "run1")
    body = p.embed({"summary": "", "pictures": [pid], "scenes": [{"kind": "race", "answer": "made up"}]})
    assert [s["kind"] for s in body["scenes"]] == ["hundred"] and "pictures" not in body
    assert "scenes" not in p.embed({"summary": "", "scenes": [{"kind": "race"}]})
    for bad in ([999], ["1"], pid, [True]):
        with pytest.raises(ValueError):
            p.embed({"pictures": bad})


def test_a_drawn_picture_is_shown_even_when_the_answer_forgets_it(db):
    import asyncio
    pid = pic.Pictures(db).add(pic.hundred(snap()), "r")

    def ask(mode, said):
        r = ChatRunner(db)

        async def fake(*_a, **_k):
            yield {"type": "text", "text": said}
            yield {"type": "pictures", "run": "r"}
            yield {"type": "done"}
        r._run = fake

        async def go():
            return [e async for e in r.run("q", mode=mode)]
        return [e["text"] for e in asyncio.run(go()) if e["type"] == "text"]
    assert ask("quick", "Here it is.") == ["Here it is.", f"[[picture {pid}]]"]
    assert ask("quick", f"[[picture {pid}]]") == [f"[[picture {pid}]]"]
    assert ask("map", "Here it is.") == ["Here it is."]


def test_revenue_is_read_when_yahoo_leaves_its_total_out():
    cols = pd.to_datetime(["2026-07-31", "2025-07-31"])
    inc = pd.DataFrame([[24.0, 13.0], [72.0, 34.0], [59.0, 26.0]], index=["Cost Of Revenue", "Gross Profit", "Net Income"], columns=cols)
    r = yahoo.statement_table(inc, pd.DataFrame(), pd.DataFrame(), 1)[0]
    assert r["revenue"] == "96" and r["gross_margin_pct"] == 75.0 and r["revenue_growth_pct"] == 104.3
    only = pd.DataFrame([[10.0, 8.0]], index=["Operating Revenue"], columns=cols)
    assert yahoo.statement_table(only, pd.DataFrame(), pd.DataFrame(), 1)[0]["revenue"] == "10"
    val = {"asOfDate": "2026-01-31", "periodType": "12M", "currencyCode": "USD", "reportedValue": {"raw": 5.0}}
    doc = {"timeseries": {"result": [{"meta": {"type": ["annualTotalRevenue"]}},
                                     {"meta": {"type": ["annualOperatingRevenue"]}, "annualOperatingRevenue": [val]}]}}
    assert fundamentals.parse_yahoo(doc)["figures"]["revenue"]["points"][0]["value"] == 5.0


def test_half_a_company_answer_is_not_kept_for_hours(monkeypatch):
    calls = []
    monkeypatch.setattr(yahoo, "cached", lambda key, ttl, fn: calls.append(ttl) or {"quoteType": "EQUITY", **({"sector": "Tech"} if len(calls) > 1 else {})})
    assert yahoo._info("T")["sector"] == "Tech" and calls == [6 * 3600, 60]


def test_picture_command_and_routes(db, provider, monkeypatch, capsys):
    from fastapi.testclient import TestClient
    from invest.app import create_app
    from invest.tools import __main__ as cli
    monkeypatch.setattr(cli, "_db", lambda: db)
    monkeypatch.setattr(pic, "draw", lambda kind, args, *_: (pic.race([row(a, growth=i * 9) for i, a in enumerate(args)]), {}))
    keep = cli.sys.stdout
    try:
        assert cli.main(["picture", "race", "aaa", "bbb"]) == 0
    finally:
        cli.sys.stdout = keep
    c = TestClient(create_app(db, provider, serve_web=False, background=False))
    assert c.get("/api/pictures/1").json()["tickers"] == ["AAA", "BBB"] and c.get("/api/pictures/2").status_code == 404
    assert c.get("/api/picture/race?tickers=A,B").json()["answer"].startswith("B wins 1 of 1 round")
    assert c.get("/api/picture/race?tickers=A").status_code == 400
