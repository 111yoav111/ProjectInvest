"""Offline regression tests for backend fixes: currencies, history start, price metrics,
settings validation, 1D chart marking, chat process handling, timing errors, DB handles."""
from __future__ import annotations

import asyncio
import sys
import textwrap
import types

import numpy as np
import pandas as pd
import pytest

from conftest import FakeProvider
from invest import chat
from invest.portfolio import Portfolio
from invest.prices import QuoteCache, YFinanceProvider
from invest.settings import get_settings, update_settings


def fake_yf(monkeypatch, **attrs):
    mod = types.SimpleNamespace(**attrs)
    monkeypatch.setitem(sys.modules, "yfinance", mod)
    return mod


# ---------------------------------------------------------------- 1. currency cache
def test_failed_currency_lookup_is_not_cached(monkeypatch):
    from invest import yahoo_direct
    monkeypatch.setattr(YFinanceProvider, "_cur_cache", {})
    state = {"up": False}

    class FI(dict):
        def __getitem__(self, k):
            if not state["up"]:
                raise ConnectionError("blip")
            return {"currency": "ILA", "lastPrice": 5000.0, "regularMarketPreviousClose": 4900.0}[k]

    fake_yf(monkeypatch, Ticker=lambda t: types.SimpleNamespace(fast_info=FI()))
    monkeypatch.setattr(yahoo_direct, "quote", lambda t: (_ for _ in ()).throw(ConnectionError("down")))
    p = YFinanceProvider()
    assert p._currency_cached("XYZ.TA") == "ILA"          # this call only (Tel Aviv is priced in agorot)
    assert p._currency_cached("XYZ.L") == "USD"
    assert "XYZ.TA" not in p._cur_cache                    # ...never remembered
    state["up"] = True
    q = p._one("XYZ.TA")
    assert (q.price, q.currency, q.prev_close) == (50.0, "ILS", 49.0)
    assert p._cur_cache["XYZ.TA"] == "ILA"


def test_history_with_an_unread_currency_is_not_kept(db):
    """A .TA column whose currency could not be read may be in agorot: shown once, never cached for 10 minutes."""
    class P(FakeProvider):
        calls = 0

        def history(self, tickers, start):
            P.calls += 1
            df = super().history(tickers, start)
            df.attrs["unsure"] = P.calls == 1
            return df

    pf = Portfolio(db, QuoteCache(P()))
    start = "2024-01-02"
    pf._closes(["AAPL"], start)
    pf._closes(["AAPL"], start)
    assert P.calls == 2                                     # the unsure answer was not reused
    pf._closes(["AAPL"], start)
    assert P.calls == 2                                     # a sure one is


# ---------------------------------------------------------------- 2. asset currency from the quote
class NoMetaProvider(FakeProvider):
    def meta(self, ticker):
        return {"ticker": ticker, "name": ticker, "kind": "other", "currency": None,
                "exchange": None, "sector": None, "industry": None, "country": None}


def test_asset_currency_comes_from_quote_and_guess_is_repaired(db):
    p = Portfolio(db, QuoteCache(NoMetaProvider()))
    p.add_trade("XYZ.TA", "buy", 10, 40, "2026-01-05")
    assert db.one("SELECT currency FROM assets WHERE ticker='XYZ.TA'")["currency"] == "ILS"
    # an old row saved with a guessed USD is fixed when the chart is drawn
    with db.tx() as c:
        c.execute("UPDATE assets SET currency='USD' WHERE ticker='XYZ.TA'")
    pts = p.history("2026-01-05")["points"]
    assert db.one("SELECT currency FROM assets WHERE ticker='XYZ.TA'")["currency"] == "ILS"
    assert pts[-1]["value"] == pytest.approx(10 * 50 * 0.25, rel=0.02)  # ILS at ILSUSD (not 500 "USD")


# ---------------------------------------------------------------- 3. history start
class LateListing(FakeProvider):
    def history(self, tickers, start):
        df = super().history(tickers, start)
        if "NVDA" in df:
            df.iloc[:20, df.columns.get_loc("NVDA")] = np.nan     # listed 20 days into the range
        return df


def test_history_not_cut_by_ticker_listed_later(db):
    p = Portfolio(db, QuoteCache(LateListing()))
    p.add_trade("AAPL", "buy", 1, 150, "2026-01-05")
    p.add_trade("NVDA", "buy", 2, 90, "2026-01-28")
    p.add_trade("NVDA", "sell", 2, 95, "2026-02-03")            # sold again: must not cut the chart either
    pts = p.history("2026-01-05", "actual")["points"]
    assert pts[0]["date"] == "2026-01-05"
    by = {x["date"]: x["value"] for x in pts}
    assert by["2026-01-29"] > by["2026-01-27"] + 150              # NVDA counted while held
    # 'current' (today's holdings back in time) still needs every held series: AAPL only now
    assert p.history("2026-01-05", "current")["points"][0]["date"] == "2026-01-05"


def test_history_weekend_start_still_waits_for_prices(db, provider):
    p = Portfolio(db, QuoteCache(provider))
    p.add_trade("AAPL", "buy", 1, 150, "2026-01-02")
    pts = p.history("2026-01-03", "actual")["points"]             # Saturday: AAPL has no close yet
    assert pts[0]["date"] == "2026-01-05" and pts[0]["value"] > 0


# ---------------------------------------------------------------- 4 + 9. price tools
def test_price_metrics_short_history_with_long_bench():
    from invest.tools.yahoo import price_metrics
    idx = pd.bdate_range("2025-01-01", periods=300)
    bench = pd.Series(np.linspace(100, 120, 300), index=idx)
    for n in (30, 100, 252):
        d = price_metrics(pd.Series(np.linspace(10, 12, n), index=idx[-n:]), bench)
        assert "vs_market_1y_pct" not in d
    d = price_metrics(pd.Series(np.linspace(10, 12, 300), index=idx), bench)
    assert d["vs_market_1y_pct"] is not None


def test_minor_units_in_price_stats_and_company(monkeypatch):
    from invest.tools import yahoo
    info = {"currency": "ILA", "quoteType": "EQUITY", "shortName": "Xyz", "fiftyTwoWeekLow": 4000.0,
            "fiftyTwoWeekHigh": 6000.0, "currentPrice": 5000.0}
    monkeypatch.setattr(yahoo, "_info", lambda t, ttl_s=0: info)
    idx = pd.bdate_range("2025-01-01", periods=300)
    df = pd.DataFrame({"XYZ.TA": np.linspace(4000, 5000, 300), "SPY": np.linspace(500, 600, 300)}, index=idx)
    fake_yf(monkeypatch, download=lambda *a, **k: pd.concat({"Close": df}, axis=1))
    s = yahoo.price_stats("XYZ.TA")
    assert s["last"] == 50.0 and s["currency"] == "ILS"
    c = yahoo.company("XYZ.TA")
    assert c["range_52w"] == [40.0, 60.0] and c["currency"] == "ILS"


# ---------------------------------------------------------------- 5. settings
@pytest.mark.parametrize("patch", [
    {"scans": {"daily_report": {"time": "9"}}},
    {"scans": {"daily_report": {"time": "25:00"}}},
    {"scans": {"alerts": {"move_pct": "five"}}},
    {"scans": {"alerts": {"move_pct": 0}}},
    {"scans": {"alerts": {"move_pct": True}}},
    {"refresh_seconds": float("nan")},
    {"refresh_seconds": float("inf")},
    {"profile": {"max_position_pct": float("nan")}},
])
def test_settings_reject_bad_nested_values(db, patch):
    with pytest.raises(ValueError):
        update_settings(db, patch)
    assert get_settings(db)["scans"]["daily_report"]["time"] == "08:30"


def test_settings_patch_with_nan_is_refused_and_settings_stay_readable(db, provider):
    """Python's JSON reader takes NaN and Infinity: one saved used to break every later GET."""
    from fastapi.testclient import TestClient
    from invest.app import create_app
    client = TestClient(create_app(db, provider, serve_web=False, background=False))
    r = client.patch("/api/settings", content=b'{"refresh_seconds": NaN}', headers={"Content-Type": "application/json"})
    assert r.status_code == 400
    assert client.get("/api/settings").status_code == 200


def test_settings_accept_good_nested_values(db):
    s = update_settings(db, {"scans": {"daily_report": {"time": "21:05"}, "alerts": {"move_pct": 2}}})
    assert s["scans"]["daily_report"]["time"] == "21:05" and s["scans"]["alerts"]["move_pct"] == 2
    with pytest.raises(ValueError, match="email"):
        update_settings(db, {"sources": {"sec_contact_email": "nope"}})


# ---------------------------------------------------------------- 6. 1D chart marking
def _bars(tz, hours):
    idx = pd.DatetimeIndex([pd.Timestamp(f"2026-11-13 {h}", tz=tz) for h in hours])
    return pd.DataFrame({"Close": np.linspace(100, 101, len(idx))}, index=idx)


def test_1d_ext_marking_only_for_us_listings(monkeypatch):
    from invest import stock
    frames = {"AAPL": (_bars("America/New_York", ["08:00", "10:00", "15:55", "17:00"]), "USD"),
              "XYZ.TA": (_bars("Asia/Jerusalem", ["09:00", "10:00", "17:00"]), "ILA"),
              "BTC-USD": (_bars("UTC", ["01:00", "12:00", "23:00"]), "USD")}

    def ticker(t):
        df, cur = frames[t]
        return types.SimpleNamespace(history=lambda **k: df, fast_info={"currency": cur, "regularMarketPreviousClose": 100.0})
    fake_yf(monkeypatch, Ticker=ticker)
    us = stock.series("AAPL", "1D")["points"]
    assert [bool(p.get("ext")) for p in us] == [True, False, False, True]
    for t in ("XYZ.TA", "BTC-USD"):
        assert not any(p.get("ext") for p in stock.series(t, "1D")["points"])


# ---------------------------------------------------------------- 7 + 8. chat
NOISY_CLAUDE = textwrap.dedent("""
    import json, sys
    sys.stderr.write("x" * 300000 + "TAIL-OF-STDERR"); sys.stderr.flush()
    print(json.dumps({"type": "assistant", "message": {"content": [{"type": "text", "text": "Got: " + sys.argv[2]}]}}), flush=True)
    sys.exit(3)
""")


def _wrapper(tmp_path, monkeypatch, body):
    script = tmp_path / "fake_claude.py"
    script.write_text(body, encoding="utf-8")
    monkeypatch.setenv("CLAUDE_BIN", str(script))          # a .py path runs with this Python on every system


def test_big_stderr_does_not_deadlock(db, tmp_path, monkeypatch):
    _wrapper(tmp_path, monkeypatch, NOISY_CLAUDE)

    async def go():
        return [e async for e in chat.ChatRunner(db).run("-5% drop, sell?")]
    evs = asyncio.run(asyncio.wait_for(go(), 30))
    # reached the CLI as the prompt, after the time line (chat.stamp)
    assert any(e.get("text", "").startswith("Got: [") and e["text"].endswith("] -5% drop, sell?") for e in evs)
    err = next(e for e in evs if e["type"] == "error")
    assert "exited with 3" in err["message"] and "TAIL-OF-STDERR" in err["message"]


def test_prompt_starting_with_dash_is_not_an_option(monkeypatch):
    monkeypatch.setenv("CLAUDE_BIN", "/bin/true")
    cmd = chat.build_cmd("-5% drop, sell?", None, "on_request")
    assert cmd[1] == "-p" and not cmd[2].startswith("-") and cmd[2].strip() == "-5% drop, sell?"
    assert chat.build_cmd("hi", None, "on_request")[2] == "hi"


def test_message_for_deleted_chat_is_skipped(db):
    chats = chat.Chats(db)
    cid = chats.create("hello")
    chats.delete(cid)
    chats.add(cid, "tool", "Stopped")             # used to raise IntegrityError (foreign key)
    chats.set(cid, status="idle")
    assert db.all("SELECT * FROM chat_messages WHERE chat_id=?", (cid,)) == []


# ---------------------------------------------------------------- 10. timing
def test_timing_all_nan_bars_is_keyerror(monkeypatch):
    from invest import timing
    idx = pd.date_range("2026-11-13 14:30", periods=4, freq="15min", tz="UTC")
    df = pd.DataFrame({k: [np.nan] * 4 for k in ("Open", "High", "Low", "Close")}, index=idx)
    fake_yf(monkeypatch, Ticker=lambda t: types.SimpleNamespace(history=lambda **k: df))
    with pytest.raises(KeyError, match="No intraday"):
        timing.fetch_bars("AAPL", "15m")
    with pytest.raises(KeyError):
        timing.to_days({"t": [], "minute": [], "date": [], "o": [], "h": [], "l": [], "c": []}, 15)


# ---------------------------------------------------------------- 11. DB handles are closed
def test_tool_db_connections_are_closed(tmp_path, monkeypatch):
    import invest.db as dbmod
    from invest import config
    from invest.tools import peers, universe
    monkeypatch.setattr(config, "db_path", lambda: tmp_path / "x.db")
    opened, closed = [], []

    class Tracked(dbmod.DB):
        def __init__(self, path):
            super().__init__(path)
            opened.append(self)

        def close(self):
            closed.append(self)
            super().close()
    monkeypatch.setattr(peers, "DB", Tracked)
    monkeypatch.setattr(dbmod, "DB", Tracked)
    peers.set_overrides("AAPL", ["msft"], [])
    assert peers.overrides()["AAPL"]["add"] == ["MSFT"]
    assert universe._watchlist() == []
    assert len(opened) == 3 and closed == opened
