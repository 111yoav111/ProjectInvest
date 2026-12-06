import datetime as dt
import time

import numpy as np
import pandas as pd
import pytest
from fastapi.testclient import TestClient

from invest import planets
from invest.app import create_app

SP = """<div><table class="wikitable sortable" id="constituents"><tbody>
<tr><th>Symbol</th><th>Security</th><th>GICS Sector</th><th>GICS Sub-Industry</th></tr>
<tr><td><a href="#">MMM</a></td><td>3M</td><td>Industrials</td><td>Industrial Conglomerates</td></tr>
<tr><td>BRK.B</td><td>Berkshire Hathaway<sup>[5]</sup></td><td>Financials</td><td>Multi-Sector Holdings</td></tr>
<tr><td>AAPL</td><td>Apple Inc.</td><td>Information Technology</td><td>Technology Hardware</td></tr>
<tr><td>AAPL</td><td>Apple again</td><td>Information Technology</td><td>x</td></tr>
</tbody></table>
<table class="wikitable"><tr><th>Date</th><th>Ticker</th></tr><tr><td>2025</td><td>XYZ</td></tr></table></div>"""

FTSE = """<table class="wikitable"><tr><th>Company</th><th>EPIC</th><th>FTSE industry classification benchmark sector</th></tr>
<tr><td>BT Group</td><td>BT.A</td><td>Telecommunications</td></tr>
<tr><td>Shell</td><td>SHEL</td><td>Oil &amp; Gas Producers</td></tr>
<tr><td>Barclays</td><td>BARC</td><td>Banks</td></tr></table>"""


def test_reads_a_member_table_with_its_sectors():
    rows = planets.parse_members(SP, "")
    assert rows == [{"t": "MMM", "n": "3M", "s": "Industrials"}, {"t": "BRK-B", "n": "Berkshire Hathaway", "s": "Financial Services"},
                    {"t": "AAPL", "n": "Apple Inc.", "s": "Technology"}]
    ftse = planets.parse_members(FTSE, ".L")
    assert [(r["t"], r["s"]) for r in ftse] == [("BT-A.L", "Communication Services"), ("SHEL.L", "Energy"), ("BARC.L", "Financial Services")]


def test_yahoo_symbols():
    assert planets.yahoo_symbol("NYSE: XOM", "") == "XOM"
    assert planets.yahoo_symbol("AI.PA", ".PA") == "AI.PA"
    assert planets.yahoo_symbol("TEVA", ".TA") == "TEVA.TA"
    assert planets.yahoo_symbol("—", "") is None


def test_score_explains_each_check_and_needs_two():
    q = {"averageAnalystRating": "1.8 - Buy", "regularMarketPrice": 110, "twoHundredDayAverage": 100, "fiftyTwoWeekHigh": 115,
         "epsTrailingTwelveMonths": 4.0, "epsForward": 5.0}
    s = planets.score(q, 0.30, 0.10, {"bull": 4, "bear": 1, "stance": "Hold", "date": "2026-11-28", "id": 7})
    assert [p["k"] for p in s["parts"]] == ["analysts", "trend", "momentum", "outlook", "scan"]
    assert s["parts"][0]["text"] == "Analysts' mean rating 1.8 (Buy)"
    assert s["parts"][2]["text"] == "12-month return +30% (this planet's median +10%)"
    assert s["parts"][3]["s"] == 1.0 and s["parts"][4]["s"] == 0.6
    assert 0 < s["score"] <= 1
    assert planets.score({"averageAnalystRating": "4.6 - Sell"}, None, None)["score"] is None      # one check: no place
    bear = planets.score({"averageAnalystRating": "4.0 - Underperform", "epsTrailingTwelveMonths": -1, "epsForward": -0.5}, None, None)
    assert bear["score"] < -0.5


def _closes(n=300, seed=1):
    rng = np.random.default_rng(seed)
    mkt = rng.normal(0, 0.01, n)
    pair = rng.normal(0, 0.01, n)
    r = {"A": mkt + pair, "B": mkt + pair + rng.normal(0, 0.002, n), "C": mkt + rng.normal(0, 0.01, n), "D": mkt + rng.normal(0, 0.01, n)}
    idx = pd.bdate_range("2025-01-01", periods=n)
    return pd.DataFrame({k: 100 * np.exp(np.cumsum(v)) for k, v in r.items()}, index=idx)


def test_links_find_stocks_that_move_together_beyond_the_market():
    st, sec = planets.links(_closes(), {"A": "Tech", "B": "Tech", "C": "Energy", "D": "Energy"})
    assert st[0][:2] == ["A", "B"] and st[0][2] > 0.9
    assert all({a, b} != {"C", "D"} or r < 0.45 for a, b, r in st)


def test_build_merges_markets_and_converts_caps():
    today = dt.date(2026, 3, 2)
    lists = {"sp500": [{"t": "A", "n": "A Co", "s": "Technology"}, {"t": "B", "n": "B Co", "s": "Technology"}],
             "ftse100": [{"t": "C", "n": "C plc", "s": "Energy"}, {"t": "A", "n": "A Co", "s": "Technology"}]}
    soon = dt.datetime(2026, 3, 5, 21, tzinfo=dt.timezone.utc).timestamp()
    quotes = [{"symbol": "A", "currency": "USD", "marketCap": 2e9, "regularMarketChangePercent": 1.5, "averageAnalystRating": "2.0 - Buy",
               "earningsTimestamp": soon},
              {"symbol": "C", "currency": "GBp", "marketCap": 1e11, "regularMarketChangePercent": -0.4}]
    stages = []
    d = planets.build({"markets": ["sp500", "ftse100"], "tickers": []}, holdings=[], progress=lambda s, p: stages.append(s),
                      members_of=lambda m: lists[m], quotes_of=lambda s: quotes, closes_of=lambda s: _closes(),
                      fx_of=lambda c: {"USD": 1.0, "GBP": 1.25}, today=today)
    by = {m["t"]: m for m in d["members"]}
    assert by["A"]["mk"] == ["sp500", "ftse100"]
    assert by["C"]["cap"] == 1_250_000_000 and by["A"]["earn"] == "2026-03-05"
    assert by["B"]["cap"] is None and by["B"]["chg"] is None
    assert d["series"]["dates"] and len(d["series"]["c"]["A"]) == 130
    assert stages[0] == "members" and stages[-1] == "done"


def test_build_keeps_one_list_failing_as_an_error():
    def members_of(m):
        raise ValueError("no answer")
    d = planets.build({"markets": ["dax"], "portfolio": True}, holdings=[{"ticker": "AAPL", "name": "Apple", "sector": "Technology"}],
                      members_of=members_of, quotes_of=lambda s: [], closes_of=lambda s: None, fx_of=lambda c: {"USD": 1.0})
    assert d["errors"] == ["DAX 40: no answer"]
    assert [(m["t"], m["s"], m["mk"]) for m in d["members"]] == [("AAPL", "Technology", ["portfolio"])]


def test_jobs_report_progress_then_the_data():
    jobs = planets.Jobs()

    def run(spec, prog):
        prog("quotes", 0.2)
        time.sleep(0.05)
        return {"members": [], "as_of": time.time()}
    first = jobs.get({"markets": ["sp500"]}, run)
    assert first["state"] == "loading"
    for _ in range(100):
        r = jobs.get({"markets": ["sp500"]}, run)
        if r["state"] == "ready":
            break
        time.sleep(0.02)
    assert r["state"] == "ready" and r["members"] == []


@pytest.fixture
def client(db, provider):
    return TestClient(create_app(db, provider, serve_web=False, background=False))


def test_planet_api_lists_markets_saves_planets_and_refuses_bad_specs(client):
    m = client.get("/api/planets/markets").json()
    assert m["presets"] == ["sp500", "ndx"] and any(x["id"] == "ta35" for x in m["markets"])
    mine = [{"id": "p1", "name": "My mix", "spec": {"markets": ["sp500"], "tickers": ["NVDA"], "portfolio": False, "sectors": []}}]
    assert client.put("/api/planets/saved", json=mine).status_code == 200
    assert client.get("/api/planets/saved").json() == mine
    assert client.post("/api/planets/load", json={}).status_code == 400
    assert client.post("/api/planets/load", json={"markets": ["nope"]}).status_code == 400
