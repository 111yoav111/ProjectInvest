"""Offline tests for the advisor data tools (pure computation only; no network)."""
import datetime as dt
import io
import json

import numpy as np
import pandas as pd
import pytest

from invest.tools import gov, scan, yahoo
from invest.tools._util import big, clean, pct


def test_util_formatting():
    assert big(1_234_567_890) == "1.23B" and big(-2_500_000) == "-2.50M" and big(None) is None
    assert pct(0.1234) == 12.3 and pct(float("nan")) is None
    assert clean({"a": None, "b": [], "c": float("inf"), "d": np.float64(1.23456), "e": pd.Timestamp("2026-01-02")}) == \
        {"d": 1.2346, "e": "2026-01-02"}


def test_gov_lens_follows_the_company_country():
    il = gov.lens("Israel", "Banks - Regional")
    assert il["home"] == "Israel" and "Israel government" in il["look_for"][0]
    assert any("US units" in x for x in il["look_for"])          # US money only through US units
    us = gov.lens("United States")
    assert not any("US units" in x for x in us["look_for"])


def test_gov_name_matching():
    assert gov.core_name("NVIDIA Corporation") == "nvidia"
    assert gov.core_name("Lockheed Martin Corp.") == "lockheed martin"
    assert gov.core_name("Alphabet Inc. Class A") == "alphabet"
    assert gov.name_matches("lockheed martin", "LOCKHEED MARTIN SERVICES, LLC")
    assert not gov.name_matches("apple", "PINEAPPLE EXPRESS LLC")
    assert gov.fiscal_year(dt.date(2026, 10, 1)) == 2027 and gov.fiscal_year(dt.date(2026, 9, 30)) == 2026


def test_insider_summary_separates_grants_from_buys():
    now = pd.Timestamp.now()
    tx = pd.DataFrame({
        "Start Date": [now - pd.Timedelta(days=d) for d in (5, 10, 20, 400)],
        "Text": ["Purchase at price 10.00 per share.", "Sale at price 12.00 per share.",
                 "Stock Award(Grant) at price 0.00 per share.", "Purchase at price 5.00 per share."],
        "Insider": ["A", "B", "C", "D"], "Position": ["CEO", "CFO", "Officer", "Director"],
        "Value": [100_000, 2_000_000, 0, 50_000],
    })
    s = yahoo.summarize_insiders(tx)
    assert s["open_market_buys"]["count"] == 1          # the 400-day-old buy is outside the window
    assert s["open_market_sales"]["value"] == "2.00M"
    assert s["buyers"][0].startswith("A (CEO)")


def test_rating_actions_counts():
    ud = pd.DataFrame({"Firm": ["X", "Y", "Z"], "ToGrade": ["Buy", "Sell", "Buy"], "Action": ["up", "down", "init"],
                       "priceTargetAction": ["Raises", "Lowers", "Announces"],
                       "currentPriceTarget": [120.0, 80.0, 100.0], "priorPriceTarget": [100.0, 90.0, 0.0]},
                      index=pd.to_datetime(["2026-10-01", "2026-09-01", "2026-08-01"]))
    s = yahoo.summarize_rating_actions(ud)
    assert (s["upgrades"], s["downgrades"], s["initiations"], s["targets_raised"], s["targets_lowered"]) == (1, 1, 1, 1, 1)
    assert s["latest"][0]["firm"] == "X"


def test_statement_table_margins_and_growth():
    cols = pd.to_datetime(["2026-12-31", "2025-12-31", "2024-12-31"])
    inc = pd.DataFrame({c: v for c, v in zip(cols, [[200, 120, 50, 40, 2.0], [100, 50, 20, 10, 1.0], [80, 40, 10, 5, 0.5]])},
                       index=["Total Revenue", "Gross Profit", "Operating Income", "Net Income", "Diluted EPS"])
    cf = pd.DataFrame({c: [v] for c, v in zip(cols, [30, 5, 1])}, index=["Free Cash Flow"])
    rows = yahoo.statement_table(inc, cf, pd.DataFrame(), 3)
    assert rows[0]["gross_margin_pct"] == 60.0 and rows[0]["op_margin_pct"] == 25.0 and rows[0]["net_margin_pct"] == 20.0
    assert rows[0]["revenue_growth_pct"] == 100.0 and rows[1]["revenue_growth_pct"] == 25.0
    assert "revenue_growth_pct" not in rows[2] and rows[0]["free_cash_flow"] == "30"


def test_price_metrics_and_rsi():
    idx = pd.bdate_range("2024-01-01", periods=300)
    up = pd.Series(np.linspace(100, 200, 300), index=idx)
    m = yahoo.price_metrics(up)
    assert m["ret_pct"]["1y"] > 0 and m["off_52w_high_pct"] == 0.0 and m["rsi14"] == 100
    down = pd.Series(np.linspace(200, 100, 300), index=idx)
    assert yahoo.rsi(down) < 1


def _synthetic_panel():
    rng = np.random.default_rng(1)
    idx = pd.bdate_range("2025-01-01", periods=300)
    cols = {}
    # uptrend that dipped 25% in the last month: the 'dip' style should pick it
    a = np.concatenate([np.linspace(50, 100, 279), np.linspace(100, 75, 21)])
    cols["DIP"] = a * (1 + rng.normal(0, 0.002, 300))
    cols["DOWN"] = np.linspace(100, 40, 300)                       # long downtrend: not a dip buy
    cols["STEADY"] = np.linspace(100, 130, 300) * (1 + rng.normal(0, 0.001, 300))
    cols["NOISE"] = 100 * np.exp(np.cumsum(rng.normal(0, 0.03, 300)))
    return pd.DataFrame(cols, index=idx)


def test_scan_stage1_styles():
    d = scan.price_table(_synthetic_panel())
    assert set(d.columns) >= {"ret_1m", "off_high", "mom_12_1", "rsi", "vol"}
    dips = scan.stage1(d, "dip", 5)
    assert "DIP" in dips.index and "DOWN" not in dips.index
    lt = scan.stage1(d, "long_term", 2)
    assert lt.index[0] == "STEADY"          # best return per unit of risk
    with pytest.raises(ValueError):
        scan.run(style="yolo")


def test_quality_score_is_transparent():
    good = {"rev_growth": 0.3, "op_margin": 0.25, "roe": 0.2, "debt_eq": 40, "fcf": 1e9, "pe_fwd": 20, "upside": 0.2}
    pts, why = scan.quality_score(good, "long_term")
    assert pts == 5.0 and "fast growth" in why and any("revenue" in w for w in why)
    bad = {"rev_growth": -0.1, "op_margin": -0.05}
    pts, why = scan.quality_score(bad, "long_term")
    assert pts < 0 and "losing money" in why
    assert scan.quality_score({}, "value") == (0.0, [])     # missing data scores 0, never guessed


# ---------------------------------------------------------------- CLI: reports + gated edits
@pytest.fixture
def cli(tmp_path, monkeypatch, provider):
    monkeypatch.setenv("INVEST_DATA_DIR", str(tmp_path))
    from invest.portfolio import Portfolio
    from invest.prices import QuoteCache
    from invest.tools import __main__ as m
    monkeypatch.setattr(m, "_portfolio", lambda db=None: Portfolio(db or m._db(), QuoteCache(provider)))
    from invest.tools import fresh
    monkeypatch.setattr(fresh, "_provider", lambda: provider)
    monkeypatch.setattr(fresh, "_trade_time", lambda t: None)
    buf = io.StringIO()
    monkeypatch.setattr(m, "_REAL_STDOUT", buf)

    def run(*argv, stdin=None):
        if stdin is not None:
            monkeypatch.setattr("sys.stdin", io.StringIO(stdin))
        buf.seek(0); buf.truncate()
        try:
            code = m.main(list(argv))
        except SystemExit as e:
            return e.code, buf.getvalue()
        return code, json.loads(buf.getvalue()) if buf.getvalue() else None
    return run


def test_cli_report_save_from_stdin(cli):
    body = {"summary": "x", "tickers": ["AAPL"], "prices": {"AAPL": 200.5}, "sections": [{"title": "t", "signal": "neutral"}]}
    code, res = cli("report", "save", "-", "--title", "Test", stdin=json.dumps(body))
    assert code == 0 and res["saved"] == 1
    assert res["checked"]["prices"]["AAPL"]["price"] == 200.0          # stamped with the market price at save time
    code, res = cli("report", "list")
    assert res["reports"][0]["title"] == "Test"


def test_cli_edits_need_explicit_user_request(cli):
    code, msg = cli("edit", "holding", "AAPL", "--shares", "3")
    assert "Refused" in str(code)
    code, res = cli("edit", "holding", "AAPL", "--shares", "3", "--avg-cost", "100", "--user-asked")
    assert code == 0 and res["ok"]
    code, res = cli("portfolio")
    assert res["holdings"][0]["t"] == "AAPL" and res["profile_note"]   # profile not set -> note for the agent
    # user turns AI edits off -> refused even with --user-asked
    from invest import config
    from invest.db import DB
    from invest.settings import update_settings
    update_settings(DB(config.db_path()), {"agent": {"allow_portfolio_edits": "never"}})
    code, _ = cli("edit", "cash", "USD", "100", "--user-asked")
    assert "disabled" in str(code)


def test_cli_report_save_consumes_inbox_draft(cli, tmp_path):
    inbox = tmp_path / ".inbox"
    inbox.mkdir()
    f = inbox / "report.json"
    f.write_text(json.dumps({"summary": "s", "sections": []}), encoding="utf-8")
    code, res = cli("report", "save", str(f), "--title", "Draft")
    assert code == 0 and res["saved"] and not f.exists()


def test_report_is_refused_when_its_price_is_stale_or_unsourced(cli):
    """Money decisions: a report must match the market and cite its facts."""
    stale = {"summary": "AAPL at 150 looks cheap", "tickers": ["AAPL"], "prices": {"AAPL": 150}, "sections": []}
    code, res = cli("report", "save", "-", "--title", "Old price", stdin=json.dumps(stale))
    assert code == 1 and "the market says 200" in res["error"]
    code, res = cli("report", "save", "-", "--title", "No price", stdin=json.dumps({"summary": "x", "tickers": ["AAPL"]}))
    assert code == 1 and '"prices" is missing AAPL' in res["error"]
    unsourced = {"summary": "x", "sections": [{"title": "6 · Reported data", "signal": "bullish", "points": ["Revenue +40%"]}]}
    code, res = cli("report", "save", "-", "--title", "No source", stdin=json.dumps(unsourced))
    assert code == 1 and "without a source" in res["error"]
    assert cli("report", "list")[1] == {"reports": []} or not cli("report", "list")[1].get("reports")


def test_quote_tool_is_live_and_flags_missing(cli):
    code, res = cli("quote", "aapl", "NOPE")
    assert code == 0 and res["quotes"]["AAPL"]["price"] == 200.0 and res["missing"] == ["NOPE"]
    code, res = cli("now")
    assert res["today"] and res["us_market"] in ("open", "pre", "post", "night", "closed")


def test_freshness_flags_old_quarters_and_past_earnings():
    import datetime as dt
    from invest.tools import fresh
    old = (dt.date.today() - dt.timedelta(days=200)).isoformat()
    past = (dt.date.today() - dt.timedelta(days=3)).isoformat()
    f = fresh.freshness({"quote": {"price": 10, "last_trade": "x", "age_min": 5},
                         "financials": {"quarterly": [{"period": old}], "next_earnings": {"date": past}},
                         "news": {"headlines": []}, "ratings": {"error": "boom"}})
    text = " ".join(f["must_check"])
    assert "newer earnings report" in text and "already past" in text and "search the web for recent news" in text and "ratings failed" in text
    ok = fresh.freshness({"quote": {"price": 10, "last_trade": "x", "age_min": 5},
                          "financials": {"quarterly": [{"period": (dt.date.today() - dt.timedelta(days=40)).isoformat()}]},
                          "news": {"headlines": [{"date": dt.date.today().isoformat()}]}})
    assert "must_check" not in ok
    assert "No live price" in " ".join(fresh.freshness({})["must_check"])


def test_price_check_handles_tiny_prices_nan_and_spaces():
    from invest.tools import fresh
    assert fresh._sig(0.0000098) == 0.0000098 and fresh._sig(0.00064123456) == 0.000641235 and fresh._sig(186.6449) == 186.64
    live = lambda ts: {"quotes": {"PEPE-USD": {"price": fresh._sig(0.0000098), "currency": "USD"}, "AAPL": {"price": 200.0, "currency": "USD"}}}
    ok = fresh.check_report({"summary": "x", "tickers": ["PEPE-USD"], "prices": {"PEPE-USD": 0.00000981}}, "analysis", live)
    assert ok["prices"]["PEPE-USD"]["price"] == 0.0000098
    for bad in ("nan", "inf", -5, 0, "abc"):
        with pytest.raises(ValueError, match="positive number"):
            fresh.check_report({"summary": "x", "tickers": ["AAPL"], "prices": {"AAPL": bad}}, "analysis", live)
    with pytest.raises(ValueError, match="market says 200"):
        fresh.check_report({"summary": "x", "tickers": [" aapl"], "prices": {" aapl ": 150}}, "analysis", live)


def test_brief_starts_blocks_that_need_no_profile_at_once(monkeypatch, tmp_path):
    """Only tape, the SEC block and federal contracts wait for the company profile; the rest run next to it, and the
    market value comes from the profile's own Yahoo read (one read, not two in parallel)."""
    import threading
    from invest.tools import __main__ as m, fresh, gov, health, peers, street, tape, yahoo
    monkeypatch.setenv("INVEST_DATA_DIR", str(tmp_path))
    started = threading.Event()
    info_reads = []

    def company(t):
        assert started.wait(5), "the profile-free blocks waited for the company profile"
        info_reads.append(t)
        return {"name": "Acme Corp", "country": "United States", "industry": "Software", "short_pct_float": 2.0}
    seen = {}
    monkeypatch.setattr(yahoo, "company", company)
    monkeypatch.setattr(m, "_mcap", lambda t: 5e9)
    monkeypatch.setattr(street, "street", lambda t: started.set() or {})
    for mod, name in ((yahoo, "ratings"), (yahoo, "financials"), (peers, "compare"), (m, "insiders_with_signal")):
        monkeypatch.setattr(mod, name, lambda *a, **k: {})
    monkeypatch.setattr(yahoo, "news", lambda t, n: {"headlines": []})
    monkeypatch.setattr(fresh, "quote", lambda ts: {"quotes": {ts[0]: {"price": 10.0}}})
    monkeypatch.setattr(tape, "tape", lambda t, s, mcap, si: seen.update(tape=(mcap, si)) or {})
    monkeypatch.setattr(health, "run", lambda t, s, mcap: seen.update(sec=mcap) or {"health": {}, "redflags": {}})
    monkeypatch.setattr(gov, "contracts", lambda name: seen.update(gov=name) or {})
    out = m.cmd_brief("ACME", set(), True)
    assert info_reads == ["ACME"] and seen == {"tape": (5e9, 2.0), "sec": 5e9, "gov": "Acme Corp"}
    assert out["q"]["p"] == 10.0 and out["co"]["name"] == "Acme Corp" and "votes" in out


def test_peers_never_keep_an_empty_industry_answer(monkeypatch, tmp_path):
    """A refused Yahoo industry answer (top_companies None) used to be cached as [] for a week: no peers for 7 days."""
    import pandas as pd
    import yfinance as yf
    from invest.tools import peers
    monkeypatch.setenv("INVEST_DATA_DIR", str(tmp_path))
    monkeypatch.setattr(peers, "_info", lambda t: {"industryKey": "semis", "industry": "Semiconductors"})
    monkeypatch.setattr(peers, "overrides", lambda: {})
    answers = [None, pd.DataFrame(index=pd.Index([]))]

    class Industry:
        def __init__(self, key):
            self.top_companies = answers.pop(0) if answers else pd.DataFrame(index=pd.Index(["AAA", "BBB"]))
    monkeypatch.setattr(yf, "Industry", Industry)
    assert peers.find_peers("ZZZ")["peers"] == []          # refused
    assert peers.find_peers("ZZZ")["peers"] == []          # empty
    assert peers.find_peers("ZZZ")["peers"] == ["AAA", "BBB"]   # asked again, not a cached []


def test_sec_filing_list_is_fetched_once_when_brief_blocks_ask_together(monkeypatch):
    """tape, health, redflags and the insider signal ask for the same filing list at the same moment: one request."""
    import threading
    import time as _time
    from invest.disclosures import sec
    from invest.tools import edgar
    calls = []

    def get(url, ua, kind="json"):
        calls.append(url.rsplit("/", 1)[1])
        _time.sleep(0.05)
        if url.endswith("company_tickers.json"):
            return {"0": {"cik_str": 7, "ticker": "ZZZ"}}
        return {"name": "Zed", "filings": {"recent": {}, "files": []}}
    sec._cache.clear()
    monkeypatch.setattr(sec, "_get", get)
    got = []
    ths = [threading.Thread(target=lambda: got.append(edgar.submissions("ZZZ", "ua"))) for _ in range(4)]
    [t.start() for t in ths]
    [t.join() for t in ths]
    sec._cache.clear()
    assert sorted(calls) == ["CIK0000000007.json", "company_tickers.json"] and len(got) == 4
    assert all(g[0] == 7 and g[1]["name"] == "Zed" for g in got)


def test_health_run_loads_company_facts_while_redflags_reads_8ks(monkeypatch):
    """The company facts (a large file) load next to the 8-K reads; redflags asks for free cash flow only after them."""
    import threading
    from invest.disclosures import sec
    from invest.tools import health
    keys = ("accessionNumber", "filingDate", "reportDate", "acceptanceDateTime", "form", "items", "primaryDocument")
    rows = [("0000000001-26-000001", "2026-05-12", "2026-05-12", "2026-05-12T21:00:00.000Z", "8-K", "5.02", "d1.htm")]
    sub = {"name": "Zed", "sic": "3674", "filings": {"recent": {k: [r[i] for r in rows] for i, k in enumerate(keys)}, "files": []}}
    read_8k = threading.Event()

    def get(url, ua, kind="json"):
        if "companyfacts" in url:
            assert read_8k.wait(5), "company facts were loaded before the 8-K checks could start"
            return {"facts": {}}
        if url.endswith("company_tickers.json"):
            return {"0": {"cik_str": 1, "ticker": "ZZZ"}}
        if "submissions" in url:
            return sub
        read_8k.set()
        return "<html>nothing to see</html>"
    import datetime as _dt
    sec._cache.clear()
    monkeypatch.setattr(sec, "_get", get)
    monkeypatch.setattr(health, "today", lambda: _dt.date(2026, 6, 1))      # the 8-K's own year, not the clock
    r = health.run("ZZZ", {"sources": {"sec_contact_name": "Test", "sec_contact_email": "test@example.org"}}, 1e9)
    sec._cache.clear()
    assert set(r) == {"health", "redflags"} and r["redflags"]["red"]["l"] in ("none", "bull", "bear")


def test_tools_import_yfinance_only_when_a_command_needs_it_and_guard_it_then():
    """`report list`, `now`, `thesis`... skip yfinance's half-second import; when a command does import it, the
    cookie guard (yfguard) is in place before the first request."""
    import os
    import subprocess
    import sys
    from pathlib import Path
    code = ("import sys; import invest.tools.__main__ as m; m._guard_yfinance_on_import(); m._guard_yfinance_on_import();"
            "assert 'yfinance' not in sys.modules; import yfinance; from yfinance.data import YfData;"
            "assert YfData._load_cookie_curlCffi.__name__ == 'load'; print('ok')")
    env = {**os.environ, "PYTHONPATH": os.pathsep.join([str(Path(__file__).resolve().parents[1] / "backend"), os.environ.get("PYTHONPATH", "")])}
    r = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, encoding="utf-8", env=env, timeout=120)
    assert r.stdout.strip() == "ok", r.stderr[-500:]
