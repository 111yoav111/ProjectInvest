"""The pre-open brief (preopen.py): when it runs, what it says on a quiet and a busy morning, and the diff against
the last brief. Offline: the four checks are replaced; SEC filings come from a sample submissions file. Every date is
fixed in the test, never today's."""
from __future__ import annotations

import datetime as dt
from zoneinfo import ZoneInfo

import pytest

from invest import preopen, scheduler
from invest.disclosures import sec
from invest.reports import Reports
from invest.settings import get_settings, update_settings

NY = ZoneInfo("America/New_York")
MON = dt.datetime(2026, 11, 30, 8, 50, tzinfo=NY)        # a Monday, 8:50 New York
HELD = [{"t": "AAPL", "kind": "stock"}, {"t": "NVDA", "kind": "stock"}, {"t": "BTC-USD", "kind": "crypto"}]


def test_when_it_runs(db):
    s = get_settings(db)
    assert not preopen.due(s, {}, MON)                                     # off unless the user turns it on
    s = update_settings(db, {"scans": {"preopen": {"enabled": True}}})
    assert preopen.due(s, {}, MON) and preopen.due(s, {}, MON.astimezone(dt.timezone.utc))
    assert not preopen.due(s, {}, MON.replace(hour=8, minute=40))          # before 8:45
    assert not preopen.due(s, {}, MON.replace(hour=9, minute=31))          # the market is open: too late
    assert not preopen.due(s, {}, MON - dt.timedelta(days=2))              # Saturday
    assert not preopen.due(s, {"preopen_done": "2026-11-30"}, MON)
    assert preopen.last_close_before(MON) == dt.datetime(2026, 11, 27, 13, 0, tzinfo=NY)   # Friday's close: 13:00, the day after Thanksgiving
    with pytest.raises(ValueError):
        update_settings(db, {"scans": {"preopen": {"time": "10:00"}}})


def _checks(monkeypatch, quotes=None, filings=None, earnings=(), analyst=None, no_contact=False):
    monkeypatch.setitem(preopen.CHECKS, "premarket", lambda ts: quotes or {})

    def fil(t, settings, since):
        if no_contact:
            raise sec.NeedsContact("no contact")
        return (filings or {}).get(t, [])
    monkeypatch.setitem(preopen.CHECKS, "filings", fil)
    monkeypatch.setitem(preopen.CHECKS, "earnings_today", lambda t, today: t in earnings)
    monkeypatch.setitem(preopen.CHECKS, "analyst", lambda t, since: (analyst or {}).get(t, []))


def test_a_quiet_morning_is_one_line(db, monkeypatch):
    _checks(monkeypatch, quotes={"AAPL": {"currency": "USD", "extended": {"session": "pre-market", "price": 201.0, "change_vs_close_pct": 0.4}}})
    ch = preopen.changes(db, get_settings(db), now=MON, holdings=HELD)
    assert ch["quiet"] and ch["since"] == "2026-11-27 13:00 ET" and not ch["since_last_brief"]
    title, body = preopen.report_body(ch)
    assert title == "Pre-open: quiet" and body["sections"] == [] and "\n" not in body["summary"]
    assert "3 holdings" in body["summary"] and "AAPL +0.4%" in body["summary"]


def test_a_busy_morning_lists_what_changed(db, monkeypatch):
    _checks(monkeypatch,
            quotes={"NVDA": {"currency": "USD", "extended": {"session": "pre-market", "price": 104.5, "change_vs_close_pct": 2.45,
                                                              "time": "2026-11-30 08:41 ET"}}},
            filings={"AAPL": [{"form": "8-K", "accepted": "Nov 27 16:05 ET", "url": "https://www.sec.gov/Archives/edgar/data/320193/x-index.htm"}]},
            earnings={"NVDA"},
            analyst={"NVDA": [{"date": "2026-11-27", "firm": "Example Securities", "action": "up", "from": "Hold", "grade": "Buy",
                               "target": 130.0, "prior_target": 110.0}]})
    ch = preopen.changes(db, get_settings(db), now=MON, holdings=HELD)
    title, body = preopen.report_body(ch)
    assert not ch["quiet"] and title == "Pre-open: AAPL, NVDA"
    nv = next(x for x in body["sections"] if x["id"] == "NVDA")
    assert nv["points"][0] == "Pre-market +2.5% at 104.5 USD (2026-11-30 08:41 ET; thin trading)"
    assert any("Earnings expected today" in p for p in nv["points"])
    assert any(p.startswith("Analyst: Example Securities up Hold → Buy, target 110 → 130") for p in nv["points"])
    aa = next(x for x in body["sections"] if x["id"] == "AAPL")
    assert aa["points"] == ["New SEC filing: 8-K (accepted Nov 27 16:05 ET)"] and aa["sources"][0]["url"].startswith("https://www.sec.gov/")
    assert "Quiet: BTC-USD" in body["summary"]
    text = " ".join(body["summary"].split() + [p for x in body["sections"] for p in x["points"]]).lower()
    assert " sell" not in text and "buy now" not in text and all(x["signal"] == "n/a" for x in body["sections"])
    Reports(db).add(title, body, "preopen", body["tickers"], "schedule")          # a valid report


def test_a_night_session_move_counts_and_says_so(db, monkeypatch):
    # Nasdaq / NYSE Arca trade 21:00-04:00 New York: before 04:00 the newest trade is a night-session one
    _checks(monkeypatch, quotes={"NVDA": {"currency": "USD", "extended": {"session": "night session", "price": 98.0,
                                                                         "change_vs_close_pct": -3.0, "time": "2026-11-30 03:10 ET"}}})
    ch = preopen.changes(db, get_settings(db), now=MON, holdings=HELD)
    nv = next(x for x in preopen.report_body(ch)[1]["sections"] if x["id"] == "NVDA")
    assert nv["points"][0] == "Night session -3.0% at 98 USD (2026-11-30 03:10 ET; thin trading)"


def test_without_an_sec_contact_filings_are_not_checked_and_it_says_so(db, monkeypatch):
    _checks(monkeypatch, no_contact=True)
    ch = preopen.changes(db, get_settings(db), now=MON, holdings=HELD)
    assert ch["data_gaps"] == ["SEC filings not checked: add your SEC contact in Settings > Data sources."]
    assert preopen.report_body(ch)[1]["data_gaps"] == ch["data_gaps"]


def test_the_diff_against_the_last_brief(db, monkeypatch):
    _checks(monkeypatch)
    first = preopen.changes(db, get_settings(db), now=MON, holdings=HELD)
    preopen.save_state(db, first, MON.timestamp())
    tue = MON + dt.timedelta(days=1)
    ch = preopen.changes(db, get_settings(db), now=tue, holdings=[*HELD[:2], {"t": "MSFT", "kind": "stock"}])
    assert ch["since_last_brief"] and ch["since"] == "2026-11-30 08:50 ET"
    assert ch["new_holdings"] == ["MSFT"] and ch["no_longer_held"] == ["BTC-USD"] and not ch["quiet"]
    assert "New since the last brief: MSFT. No longer held: BTC-USD." in preopen.report_body(ch)[1]["summary"]


def test_sec_filings_since_the_last_brief(monkeypatch):
    monkeypatch.setattr(sec, "cik", lambda t, ua: 320193)
    sample = {"filings": {"recent": {
        "form": ["8-K", "4", "10-Q"], "accessionNumber": ["0000320193-26-000101", "0000320193-26-000100", "0000320193-26-000090"],
        "acceptanceDateTime": ["2026-11-27T21:05:12.000Z", "2026-11-27T20:59:00.000Z", "2026-10-31T20:30:00.000Z"]}}}
    monkeypatch.setattr(sec, "_get", lambda url, ua, kind="json": sample)
    sec._cache.pop("sub:320193", None)
    contact = {"sources": {"sec_contact_name": "Test", "sec_contact_email": "tests" + "@" + "example.org"}}
    got = preopen.filings("AAPL", contact, dt.datetime(2026, 11, 27, 16, 0, tzinfo=NY))
    sec._cache.pop("sub:320193", None)
    assert [f["form"] for f in got] == ["8-K"] and got[0]["accepted"] == "Nov 27 16:05 ET"
    assert got[0]["url"] == "https://www.sec.gov/Archives/edgar/data/320193/000032019326000101/0000320193-26-000101-index.htm"
    with pytest.raises(sec.NeedsContact):
        preopen.filings("AAPL", {}, MON)


def test_the_scheduler_saves_one_brief_a_morning(db, monkeypatch):
    _checks(monkeypatch)
    monkeypatch.setattr(preopen, "_held", lambda d: HELD)
    rid = scheduler.run_preopen(db, MON.astimezone(dt.timezone.utc))
    r = Reports(db).get(rid)
    assert r["kind"] == "preopen" and r["source"] == "schedule"
    assert db.get_json(scheduler.STATE_KEY)["preopen_done"] == "2026-11-30"
    assert db.get_json(preopen.STATE_KEY)["tickers"] == ["AAPL", "NVDA", "BTC-USD"]


def test_the_changes_tool_never_moves_the_marker(db, tmp_path, monkeypatch):
    import io
    import json
    monkeypatch.setenv("INVEST_DATA_DIR", str(tmp_path / "d"))
    from invest import config
    from invest.db import DB
    from invest.tools import __main__ as m
    _checks(monkeypatch)
    monkeypatch.setattr(preopen, "_held", lambda d: HELD)
    buf = io.StringIO()
    monkeypatch.setattr(m, "_REAL_STDOUT", buf)
    assert m.main(["changes", "--since", "2026-11-27"]) == 0
    out = json.loads(buf.getvalue())
    assert out["since"] == "2026-11-27 00:00 ET" and out["holdings"] == [{"quiet": ["AAPL", "NVDA", "BTC-USD"]}]
    assert DB(config.db_path()).get_json(preopen.STATE_KEY) is None
