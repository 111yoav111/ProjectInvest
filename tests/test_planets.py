import datetime as dt
import threading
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

# a title row above the header, "Corporation" for the name, a link to another language, a stock listed elsewhere
TA = """<table class="wikitable"><tr><th colspan="3">TA-35 Components</th></tr>
<tr><th>Corporation</th><th>Ticker</th><th>Industry</th></tr>
<tr><td>OPC Energy Ltd [he]</td><td>OPCE</td><td>Energy</td></tr>
<tr><td>Airbus</td><td>AIR.PA</td><td>Aerospace &amp; Defence</td></tr>
<tr><td>Bank Leumi</td><td>LUMI</td><td>Banking</td></tr></table>"""
NDX = """<table class="wikitable"><tr><th>Ticker</th><th>Company</th><th>ICB Industry</th><th>ICB Subsector</th></tr>
<tr><td>AMD</td><td>Advanced Micro Devices</td><td>Technology</td><td>Semiconductors</td></tr>
<tr><td>ABNB</td><td>Airbnb</td><td>Consumer Discretionary</td><td>Diversified Commercial Services</td></tr></table>"""


def test_reads_a_member_table_with_its_sectors():
    rows = planets.parse_members(SP, "")
    assert rows == [{"t": "MMM", "n": "3M", "s": "Industrials"}, {"t": "BRK-B", "n": "Berkshire Hathaway", "s": "Financial Services"},
                    {"t": "AAPL", "n": "Apple Inc.", "s": "Technology"}]
    ftse = planets.parse_members(FTSE, ".L")
    assert [(r["t"], r["s"]) for r in ftse] == [("BT-A.L", "Communication Services"), ("SHEL.L", "Energy"), ("BARC.L", "Financial Services")]
    assert planets.parse_members(TA, ".TA") == [{"t": "OPCE.TA", "n": "OPC Energy Ltd", "s": "Energy"},
                                                {"t": "AIR.PA", "n": "Airbus", "s": "Industrials"},
                                                {"t": "LUMI.TA", "n": "Bank Leumi", "s": "Financial Services"}]
    assert [(r["t"], r["s"]) for r in planets.parse_members(NDX, "")] == [("AMD", "Technology"), ("ABNB", "Consumer Cyclical")]


def test_member_list_moves_to_its_own_page(monkeypatch):
    monkeypatch.setattr(planets, "_lists", {})
    asked = []

    def fetch(page):
        asked.append(page)
        if page == "List of NASDAQ-100 companies":
            raise LookupError("gone")
        return SP.replace("</tbody>", "".join(f"<tr><td>T{i}</td><td>Co {i}</td><td>Energy</td></tr>" for i in range(10)) + "</tbody>")
    rows = planets.market_members("ndx", fetch)
    assert asked == ["List of NASDAQ-100 companies", "Nasdaq-100"] and len(rows) == 13
    with pytest.raises(ValueError, match="member table was not found"):
        planets.market_members("dow", lambda page: "<p>no table</p>")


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


def test_a_return_spans_a_day_the_stock_did_not_trade():
    # a holiday on its own exchange (a planet that mixes markets) or a bad print taken out: the move is kept, not lost
    r = planets.log_returns(pd.DataFrame({"A": [100.0, np.nan, 110.0, 121.0], "B": [50.0, 50.0, 0.0, 55.0]}))
    assert np.isnan(r[:2, 0]).all() and r[2, 0] == pytest.approx(np.log(1.1)) and r[3, 0] == pytest.approx(np.log(1.1))
    assert r[1, 1] == 0 and np.isnan(r[2, 1]) and r[3, 1] == pytest.approx(np.log(1.1))     # a zero close is no price


def test_pair_correlation_matches_pairwise_complete_pearson():
    rng = np.random.default_rng(4)
    x = rng.normal(0, 0.01, (200, 12))
    x[rng.random(x.shape) < 0.1] = np.nan
    x[:90, 3] = np.nan                               # too few shared days with everyone
    x[:, 5] = 0.0                                    # a flat line correlates with nothing
    want = pd.DataFrame(x).corr(min_periods=100).to_numpy()
    got = planets.pair_corr(x, 100)
    assert np.array_equal(np.isnan(got), np.isnan(want)) and np.nanmax(np.abs(got - want)) < 1e-12
    full = rng.normal(0, 0.01, (200, 6))
    assert np.allclose(planets.pair_corr(full, 100), np.corrcoef(full.T))


def test_links_survive_holidays_on_one_exchange():
    c = _closes()
    c.iloc[::12, [0, 1]] = np.nan                    # A and B trade elsewhere: their exchange closes now and then
    st, _ = planets.links(c, {"A": "Tech", "B": "Tech", "C": "Energy", "D": "Energy"})
    assert st[0][:2] == ["A", "B"] and st[0][2] > 0.9


def test_build_merges_markets_and_converts_caps():
    today = dt.date(2026, 3, 2)
    lists = {"sp500": [{"t": "A", "n": "A Co", "s": "Technology"}, {"t": "B", "n": "B Co", "s": "Technology"}],
             "ftse100": [{"t": "C", "n": "C plc", "s": "Energy"}, {"t": "A", "n": "A Co", "s": "Technology"}]}
    soon = dt.datetime(2026, 3, 5, 21, tzinfo=dt.timezone.utc).timestamp()
    quotes = [{"symbol": "A", "currency": "USD", "marketCap": 2e9, "regularMarketChangePercent": 1.5, "averageAnalystRating": "2.0 - Buy",
               "earningsTimestamp": soon - 80 * 86400, "earningsTimestampStart": soon},      # as Yahoo sends it: the last report, then the next
              {"symbol": "C", "currency": "GBp", "marketCap": 1e11, "regularMarketChangePercent": -0.4}]
    stages = []
    d = planets.build({"markets": ["sp500", "ftse100"], "tickers": []}, holdings=[], progress=lambda s, p: stages.append(s),
                      members_of=lambda m: lists[m], quotes_of=lambda s: quotes, closes_of=lambda s: _closes(),
                      fx_of=lambda c: {"USD": 1.0, "GBP": 1.25}, today=today)
    by = {m["t"]: m for m in d["members"]}
    assert by["A"]["mk"] == ["sp500", "ftse100"]
    assert by["C"]["cur"] == "GBP" and by["C"]["cap"] == 125_000_000_000 and by["A"]["earn"] == "2026-03-05"   # Yahoo's cap: pounds
    # no quote for B: its trend and day's move come from the closes (4 stocks: too few for a momentum median)
    b = _closes()["B"]
    assert by["B"]["cap"] is None and by["B"]["chg"] == pytest.approx((b.iloc[-1] / b.iloc[-2] - 1) * 100)
    assert [p["k"] for p in by["B"]["parts"]] == ["trend"]
    assert d["series"]["dates"] and len(d["series"]["c"]["A"]) == 130
    assert stages[0] == "members" and stages[-1] == "done"


def test_closes_shared_between_planets_come_from_memory(monkeypatch):
    monkeypatch.setattr(planets, "_closes_memo", {})
    c = _closes()
    asked = []

    def fetch(syms):
        asked.append(list(syms))
        return c[[t for t in syms if t in c.columns]]
    first = planets._yahoo_closes(["A", "B", "C"], fetch, now=1000.0)
    again = planets._yahoo_closes(["B", "C", "D"], fetch, now=1000.0 + 60)
    assert asked == [["A", "B", "C"], ["D"]]                  # the second planet downloads only the new stock
    assert list(again.columns) == ["B", "C", "D"] and again["B"].equals(first["B"]) and again["D"].equals(c["D"])
    planets._yahoo_closes(["A"], fetch, now=1000.0 + planets.CLOSES_TTL + 1)
    assert asked[-1] == ["A"]                                 # after 15 minutes: read again


def test_build_keeps_one_list_failing_as_an_error():
    def members_of(m):
        raise ValueError("no answer")
    d = planets.build({"markets": ["dax"], "portfolio": True}, holdings=[{"ticker": "AAPL", "name": "Apple", "sector": "Technology", "value": 1234.5}],
                      members_of=members_of, quotes_of=lambda s: [], closes_of=lambda s: None, fx_of=lambda c: {"USD": 1.0})
    assert d["errors"] == ["DAX 40: no answer"]
    assert [(m["t"], m["s"], m["mk"], m["pos"]) for m in d["members"]] == [("AAPL", "Technology", ["portfolio"], 1234.5)]


def test_jobs_report_progress_then_the_data():
    jobs = planets.Jobs()

    gate = threading.Event()

    def run(spec, prog):
        prog("quotes", 0.2)
        gate.wait(10)
        return {"members": [], "as_of": time.time()}
    first = jobs.get({"markets": ["sp500"]}, run)
    assert first["state"] == "loading"
    gate.set()
    end = time.monotonic() + 10                     # a deadline for the build thread, not a sleep the result depends on
    while (r := jobs.get({"markets": ["sp500"]}, run))["state"] != "ready" and time.monotonic() < end:
        threading.Event().wait(0.01)
    assert r["state"] == "ready" and r["members"] == []
    key = planets.spec_key({"markets": ["sp500"]})
    jobs.jobs[key]["data"].update(errors=["S&P 500: busy"], as_of=time.time() - planets.RETRY - 1)
    assert jobs.get({"markets": ["sp500"]}, run)["refreshing"] is True       # a part missing: built again soon, not in 20 min


def _build(spec, **kw):
    args = dict(holdings=[], members_of=lambda m: [], quotes_of=lambda s: [], closes_of=lambda s: None,
                fx_of=lambda c: {"USD": 1.0}, sector_of=lambda t: {"sector": "Technology"})
    return planets.build(spec, **{**args, **kw})


def test_spy_as_a_member_is_read_once():
    asked = []
    _build({"tickers": ["SPY", "AAPL", "AAPL"]}, closes_of=lambda s: asked.append(s))
    assert asked == [["SPY", "AAPL"]]
    c = _closes().rename(columns={"A": "SPY"})
    got = planets._yahoo_closes(["SPY", "B", "SPY"], lambda syms: c[[t for t in syms if t in c.columns]], now=5.0)
    assert list(got.columns) == ["SPY", "B"]


def test_duplicate_tickers_and_markets_count_once():
    d = _build({"markets": ["dow", "dow"], "tickers": ["X", "X"]}, members_of=lambda m: [{"t": "A", "n": "A Co", "s": "Energy"}])
    assert {m["t"]: m["mk"] for m in d["members"]} == {"A": ["dow"], "X": ["added"]}


def test_sector_filter_waits_for_the_sector_of_added_stocks():
    secs = {"AAPL": "Technology", "XOM": "Energy"}
    d = _build({"tickers": ["AAPL", "XOM"], "sectors": ["Technology"]}, sector_of=lambda t: {"sector": secs[t]})
    assert [(m["t"], m["s"]) for m in d["members"]] == [("AAPL", "Technology")]


def test_past_the_limit_the_users_own_stocks_stay(monkeypatch):
    monkeypatch.setattr(planets, "MAX_MEMBERS", 3)
    big = [{"t": f"M{i}", "n": f"M{i}", "s": "Energy"} for i in range(5)]
    d = _build({"markets": ["sp500"], "tickers": ["MINE"]}, members_of=lambda m: big)
    assert [m["t"] for m in d["members"]] == ["MINE", "M0", "M1"] and d["truncated"] is True


def test_one_failed_quote_batch_keeps_the_others_and_says_so():
    got = {"rows": [{"symbol": "A", "currency": "USD", "marketCap": 1e9}], "missed": 100, "error": "ReadTimeout"}
    d = _build({"tickers": ["A", "B"]}, quotes_of=lambda s: got)
    assert next(m for m in d["members"] if m["t"] == "A")["cap"] == 1_000_000_000
    assert d["errors"] == ["Ratings and market caps (Yahoo) did not load for 100 of 2 stocks (ReadTimeout)"]


def test_trend_text_at_a_new_52_week_high():
    up = planets.score({"regularMarketPrice": 110, "twoHundredDayAverage": 100, "fiftyTwoWeekHigh": 105}, None, None)
    assert up["parts"][0]["text"] == "Price +10% vs its 200-day average, at a new 52-week high"
    down = planets.score({"regularMarketPrice": 90, "twoHundredDayAverage": 100, "fiftyTwoWeekHigh": 100}, None, None)
    assert down["parts"][0]["text"] == "Price -10% vs its 200-day average, 10% below its 52-week high"


def test_jobs_never_drop_a_running_build():
    jobs = planets.Jobs()
    for i in range(13):                                  # 13 builds, the first still running
        jobs.jobs[f"k{i}"] = {"running": i == 0, "at": float(i), "data": {"as_of": time.time()}}
    jobs.get({"markets": ["sp500"]}, lambda s, prog: {"members": [], "as_of": time.time()})
    assert "k0" in jobs.jobs and not {"k1", "k2"} & set(jobs.jobs) and len(jobs.jobs) == 12   # the oldest idle ones went
    jobs._run("gone", {}, lambda s, prog: prog("quotes", 0.5) or {"as_of": 0})   # a job no longer listed: no error


@pytest.fixture
def client(db, provider):
    return TestClient(create_app(db, provider, serve_web=False, background=False))


def test_planet_api_lists_markets_saves_planets_and_refuses_bad_specs(client):
    m = client.get("/api/planets/markets").json()
    assert m["presets"] == ["sp500", "ndx"] and any(x["id"] == "ta35" for x in m["markets"])
    assert all(x["page"] for x in m["markets"]) and next(x for x in m["markets"] if x["id"] == "sp500")["page"] == "List of S&P 500 companies"
    assert client.post("/api/planets/load", json={"markets": ["sp500"], "sectors": ["Oil, Gas"]}).status_code == 422
    mine = [{"id": "p1", "name": "My mix", "spec": {"markets": ["sp500"], "tickers": ["NVDA"], "portfolio": False, "sectors": []}}]
    assert client.put("/api/planets/saved", json=mine).status_code == 200
    assert client.get("/api/planets/saved").json() == mine
    assert client.post("/api/planets/load", json={}).status_code == 400
    assert client.post("/api/planets/load", json={"markets": ["nope"]}).status_code == 400


def test_score_tie_rounds_to_the_even_digit():
    # analysts 2.5 (0), trend 15% over the 200-day average at the high (+1), momentum at the median (0), losses (-0.75): 0.25 / 4
    s = planets.score({"averageAnalystRating": "2.5", "regularMarketPrice": 115, "twoHundredDayAverage": 100, "fiftyTwoWeekHigh": 115,
                       "epsTrailingTwelveMonths": -1, "epsForward": -1}, 0.1, 0.1)
    assert s["score"] == 0.062
