"""Web chat bridge + scheduler, tested with a FAKE `claude` binary (offline)."""
import asyncio
import datetime as dt
import json
import sys
import textwrap

import pytest
from fastapi.testclient import TestClient

from invest import chat, scheduler
from invest.app import create_app
from invest.portfolio import Portfolio
from invest.prices import QuoteCache
from invest.settings import update_settings


def test_parse_stream_json():
    init = json.dumps({"type": "system", "subtype": "init", "session_id": "abc-1"})
    assert chat.parse_line(init) == [{"type": "session", "session_id": "abc-1"}]
    msg = json.dumps({"type": "assistant", "message": {"content": [
        {"type": "text", "text": " Hello "},
        {"type": "tool_use", "name": "Bash", "input": {"command": "python -m invest.tools brief NVDA"}},
        {"type": "tool_use", "name": "WebSearch", "input": {"query": "nvidia export rules"}}]}})
    evs = chat.parse_line(msg)
    assert evs[0] == {"type": "text", "text": "Hello"}
    assert evs[1]["label"] == "Data: brief NVDA" and evs[2]["label"].startswith("Searching: nvidia")
    assert chat.parse_line("not json") == []
    assert chat.tool_label("Bash", {"command": "python -m invest.tools portfolio 2>&1 || .venv/bin/python x"}) == "Data: portfolio"
    assert chat.tool_label("Bash", {"command": "python -m invest.tools report save - --title X <<'JSON'"}) == "Data: report save"
    err = json.dumps({"type": "result", "subtype": "error_max_turns", "is_error": True, "session_id": "abc-1"})
    assert chat.parse_line(err)[0]["type"] == "error"


def test_edit_tools_only_when_allowed(monkeypatch):
    monkeypatch.setenv("CLAUDE_BIN", "/bin/true")
    on = chat.build_cmd("hi", None, "on_request")
    off = chat.build_cmd("hi", "sess-1", "never")
    assert "Bash(python -m invest.tools edit:*)" in on and "--disallowedTools" not in on
    assert "--disallowedTools" in off and off[off.index("--disallowedTools") + 1].startswith("Bash(python -m invest.tools edit")
    assert off[-2:] == ["--resume", "sess-1"]


FAKE_CLAUDE = textwrap.dedent("""
    import json, os, sqlite3, sys
    print(json.dumps({"type": "system", "subtype": "init", "session_id": "s-42"}), flush=True)
    print(json.dumps({"type": "assistant", "message": {"content": [
        {"type": "tool_use", "name": "Bash", "input": {"command": "python -m invest.tools portfolio"}}]}}), flush=True)
    db = sqlite3.connect(os.path.join(os.environ["INVEST_DATA_DIR"], "invest.db"))
    db.execute("INSERT INTO reports(title, body) VALUES('From fake claude', '{\\"summary\\": \\"ok\\"}')"); db.commit()
    print(json.dumps({"type": "assistant", "message": {"content": [{"type": "text", "text": "Echo: " + sys.argv[2]}]}}), flush=True)
    print(json.dumps({"type": "result", "subtype": "success", "session_id": "s-42"}), flush=True)
""")


@pytest.fixture
def fake_claude(tmp_path, monkeypatch):
    script = tmp_path / "fake_claude.py"
    script.write_text(FAKE_CLAUDE)
    wrapper = tmp_path / "claude"
    wrapper.write_text(f"#!/bin/sh\nexec {sys.executable} {script} \"$@\"\n")
    wrapper.chmod(0o755)
    monkeypatch.setenv("CLAUDE_BIN", str(wrapper))
    monkeypatch.setenv("INVEST_DATA_DIR", str(tmp_path / "data"))
    return wrapper


def test_chat_endpoint_streams_and_finds_new_report(fake_claude, provider):
    from invest import config
    from invest.db import DB
    db = DB(config.db_path())
    c = TestClient(create_app(db, provider, serve_web=False, background=False))
    assert c.get("/api/chat/status").json()["available"] is True
    with c.stream("POST", "/api/chat", json={"message": "analyze AAPL"}) as r:
        events = [json.loads(line[6:]) for line in r.iter_lines() if line.startswith("data: ")]
    types = [e["type"] for e in events]
    assert types[0] == "session" and "tool" in types and types[-1] == "done"
    assert {"type": "text", "text": "Echo: analyze AAPL"} in events
    assert any(e["type"] == "report" for e in events)
    # turning web chat off blocks it
    update_settings(db, {"agent": {"web_chat": False}})
    assert c.post("/api/chat", json={"message": "x"}).status_code == 403
    assert c.post("/api/chat", json={"message": "x", "session_id": "bad id;rm"}).status_code == 422


def test_chat_reports_missing_cli(monkeypatch, db):
    monkeypatch.setenv("CLAUDE_BIN", "")
    monkeypatch.setattr(chat.shutil, "which", lambda _: None)
    evs = asyncio.run(_collect(chat.ChatRunner(db).run("hi")))
    assert evs[0]["type"] == "error" and "not found" in evs[0]["message"]


async def _collect(gen):
    return [e async for e in gen]


def test_alerts_once_per_session(db, provider):
    pf = Portfolio(db, QuoteCache(provider))
    pf.set_shares("AAPL", 10, 100)      # fake: +2.04% today
    pf.set_shares("NVDA", 10, 100)      # fake: -1.96% today
    now = dt.datetime(2026, 11, 9, 12, 0)
    assert scheduler.check_alerts(db, pf, now) == []          # alerts are off by default
    update_settings(db, {"scans": {"alerts": {"enabled": True, "move_pct": 1.5}}})
    ids = scheduler.check_alerts(db, pf, now)
    assert len(ids) == 2
    assert scheduler.check_alerts(db, pf, now + dt.timedelta(days=1)) == []   # same session: no repeat


def test_daily_due(db):
    now = dt.datetime(2026, 11, 9, 9, 0)
    assert not scheduler.daily_due(db, now)
    update_settings(db, {"scans": {"daily_report": {"enabled": True, "time": "08:30"}}})
    assert scheduler.daily_due(db, now)
    assert not scheduler.daily_due(db, now.replace(hour=8, minute=0))
    db.set_json(scheduler.STATE_KEY, {"daily_done": "2026-11-09"})
    assert not scheduler.daily_due(db, now)
