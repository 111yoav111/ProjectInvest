"""Fact check: every figure in a report point comes from this chat's tool output or carries a URL and date."""
from __future__ import annotations

import json

from invest import chat
from invest.db import DB
from invest.reports import Reports
from invest.tools import fresh

TOOL_OUT = json.dumps({"quarterly": [{"period": "2026-10-26", "revenue": "57.01B", "revenue_growth_pct": 62.5}],
                       "timing": {"share": 0.42}, "pe_fwd": 31.2})


def body():
    return {"summary": "Revenue grew 62.5% to $57.0B. Margins hit 99.9%.", "tickers": ["NVDA"],
            "sections": [{"title": "6 · Reported data", "signal": "bullish", "points": [
                "Revenue $57.0B in the quarter ended 2026-10-26 (Q3 FY2027, 10-Q), up 62.5% y/y",
                "Forward P/E 31.2x vs the S&P 500",
                "The low fell in the first hour on 42% of days",
                "Backlog of $500B (made up)",
                {"text": "Guidance raised to $65.0B", "url": "https://www.sec.gov/x", "date": "2026-11-19"},
                "No figures in this point"]}]}


def test_points_are_checked_against_the_chats_tool_output():
    ev = fresh.Evidence()
    ev.add(TOOL_OUT, "python -m invest.tools brief NVDA")
    b = body()
    res = fresh.fact_check(b, ev)
    pts = b["sections"][0]["points"]
    assert res == {"status": "checked", "verified": 5, "total": 7, "against": "this chat's tool output"}
    assert not any("500B" in str(p) for p in pts) and "No figures in this point" in pts
    assert b["summary"] == "Revenue grew 62.5% to $57.0B."
    assert any("500B" in g for g in b["data_gaps"]) and any("99.9%" in g for g in b["data_gaps"])


def test_fail_closed_without_evidence_and_no_echo():
    b = body()
    res = fresh.fact_check(b, None)                        # a terminal save: only the cited point keeps its figure
    assert res["verified"] == 1 and len(b["sections"][0]["points"]) == 2
    assert b["summary"].startswith("Summary withheld")
    ev = fresh.Evidence()
    ev.add('{"missing": ["123.45"]}', "python -m invest.tools quote 123.45")    # a number the command itself typed
    assert not ev.has(123.45, 0.005)
    assert not ev.has(57.0, 0.05) and fresh.Evidence().has(1, 1) is False


def test_stream_json_tool_results_become_evidence_but_not_drafts_or_saves():
    st: dict = {}
    use = json.dumps({"type": "assistant", "message": {"content": [
        {"type": "tool_use", "id": "a", "name": "Bash", "input": {"command": "python -m invest.tools brief NVDA"}},
        {"type": "tool_use", "id": "b", "name": "Read", "input": {"file_path": ".inbox/report.json"}},
        {"type": "tool_use", "id": "c", "name": "Bash", "input": {"command": "python -m invest.tools report save .inbox/report.json"}}]}})
    chat.parse_line(use, st)
    assert list(st) == ["a"]
    res = json.dumps({"type": "user", "message": {"content": [
        {"type": "tool_result", "tool_use_id": "a", "content": [{"type": "text", "text": TOOL_OUT}]},
        {"type": "tool_result", "tool_use_id": "b", "content": "999"}]}})
    evs = chat.parse_line(res, st)
    assert [e["type"] for e in evs] == ["evidence"] and "57.01B" in evs[0]["text"]
    assert chat.parse_line(res) == []                       # without state: no evidence events (old callers)


def test_pending_reports_are_verified_once(tmp_path):
    db = DB(tmp_path / "t.db")
    b = body()
    b["checked"] = {"at": "x", "facts": {"status": "pending"}}
    rid = Reports(db).add("t", b)
    ev = fresh.Evidence()
    ev.add(TOOL_OUT)
    Reports(db).verify_pending([rid], ev)
    got = Reports(db).get(rid)["body"]
    assert got["checked"]["facts"]["verified"] == 5 and len(got["sections"][0]["points"]) == 5
    db.close()


def test_report_save_in_a_chat_leaves_figures_pending(monkeypatch):
    monkeypatch.setenv("INVEST_CHAT_RUN", "1")
    st = fresh.check_report({"summary": "x 5%"}, "daily")
    assert st["facts"] == {"status": "pending"} and "run" not in st
    monkeypatch.setenv("INVEST_CHAT_RUN", "0123456789abcdef")             # an app chat: the report is marked as its own
    assert fresh.check_report({"summary": "x 5%"}, "daily")["run"] == "0123456789abcdef"
    monkeypatch.delenv("INVEST_CHAT_RUN")
    st = fresh.check_report({"summary": "y 5%"}, "daily")
    assert st["facts"]["against"].startswith("source URL")
