"""Chart sessions: the advisor on the full chart page (chat mode "chart") and its compact `bars` tool. Offline."""
from __future__ import annotations

import json

from fastapi.testclient import TestClient

from invest import chat
from invest.app import create_app
from invest.tools import bars as bars_mod

T0 = 1_600_000_000            # a fixed day; nothing here depends on today


def test_chart_mode_prompt_is_short_and_has_the_drawing_language():
    s = chat.system_prompt("on_request", "chart")
    assert "```chart" in s and "hline PRICE" in s and "invalid PRICE" in s and "example DATE DATE" in s
    assert "Before anything else, read and follow" not in s        # no 16 KB skill read for every chart question
    assert "never tell the user to buy or sell" in s
    assert "invest.tools bars" in s and len(s) < 4500
    assert "{" not in s and "time now" not in s.lower()                  # nothing that changes: recorded once per session
    full = chat.system_prompt("on_request", "full")
    assert "```chart" not in full                                   # other chats are unchanged
    assert "Bash(python -m invest.tools bars:*)" in chat.build_cmd("x", None, "on_request", "chart")


def test_chart_mode_is_accepted_by_the_chat_endpoint(monkeypatch, db, provider):
    c = TestClient(create_app(db, provider, serve_web=False, background=False))
    monkeypatch.setenv("CLAUDE_BIN", "")
    assert c.post("/api/chat", json={"message": "x", "mode": "chart"}).status_code == 200
    assert c.post("/api/chat", json={"message": "x", "mode": "other"}).status_code == 422


def test_rows_merge_into_at_most_max_rows():
    n = 10
    t = [T0 + i * 86400 for i in range(n)]
    o = [float(i + 1) for i in range(n)]
    h = [x + 0.5 for x in o]
    lo = [x - 0.5 for x in o]
    c = [x + 0.25 for x in o]
    v = [100] * n
    csv, per = bars_mod.rows(t, o, h, lo, c, v, [0] * n, False, 4)
    lines = csv.split("\n")
    assert per == 3 and lines[0] == "date,o,h,l,c,v" and len(lines) == 1 + 4
    # the first merged row: first open, highest high, lowest low, last close, summed volume
    assert lines[1] == "2020-09-13,1.00,3.50,0.50,3.25,300"
    assert lines[-1].endswith(",10.00,10.50,9.50,10.25,100")
    intraday, _ = bars_mod.rows(t[:1], [0.012345678], [0.02], [0.01], [0.015], [5], [-4 * 3600], True, 10)
    assert intraday.split("\n")[1] == "2020-09-13 08:26,0.0123457,0.02,0.01,0.015,5"   # exchange clock, small prices keep digits


def test_bars_tool_keeps_the_dates_asked(monkeypatch):
    from invest import stock
    n = 6
    ts = [T0 + i * 86400 for i in range(n)]
    fake = {"currency": "USD", "tz": "America/New_York", "gmtoffset": -4 * 3600,
            "bars": {"t": ts, "o": [1.0] * n, "h": [2.0] * n, "l": [0.5] * n, "c": [1.5] * n, "v": [10] * n}}
    seen = {}
    monkeypatch.setattr(stock, "ohlc", lambda t, iv, rng: seen.update(rng=rng) or fake)
    r = bars_mod.bars("AAPL", "1d", "1Y", "2020-09-14", "2020-09-16", 150)
    assert r["bars"] == 3 and r["bars_per_row"] == 1 and r["tz"] == "America/New_York"
    assert [x.split(",")[0] for x in r["rows"].split("\n")[1:]] == ["2020-09-14", "2020-09-15", "2020-09-16"]
    assert seen["rng"].endswith("D")                                 # a span by dates asks for enough days
    assert json.dumps(r)                                             # plain JSON for the agent


def test_tools_option_only_when_the_cli_has_it(monkeypatch):
    chat._help.clear()
    monkeypatch.setattr(chat, "claude_bin", lambda: "fake-claude")
    monkeypatch.setitem(chat._help, "fake-claude", "  --tools <tools...>   Built-in tools")
    cmd = chat.build_cmd("x", None, "on_request", "chart")
    assert cmd[cmd.index("--tools") + 1] == chat.CHART_TOOLS
    assert "--tools" not in chat.build_cmd("x", None, "on_request", "full")
    monkeypatch.setitem(chat._help, "fake-claude", "  --model <model>")           # an older Claude Code
    assert "--tools" not in chat.build_cmd("x", None, "on_request", "chart")


def test_chart_chat_title_is_the_question(db):
    c = chat.Chats(db)
    cid = c.create("<chart>\nAAPL · 1d bars · range 1Y\nmore state\n</chart>\nwhy did it drop?", "chart")
    assert c.row(cid)["title"] == "Chart AAPL: why did it drop?"
