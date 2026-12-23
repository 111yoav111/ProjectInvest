"""Two copies of the app, a second start on a taken port, a daily report that hangs, and one data folder for the server and
the tools. Offline: the fake Claude Code is a .py file (CLAUDE_BIN); every wait is for an event, never for a time."""
from __future__ import annotations

import asyncio
import datetime as dt
import logging
import socket
import threading

import pytest
from fastapi.testclient import TestClient

from invest import __main__ as cli
from invest import chat, config, scheduler, thesis
from invest.app import create_app
from invest.db import DB, hold
from invest.reports import Reports
from invest.settings import update_settings
from invest.tools import __main__ as tools

NOW = dt.datetime(2026, 11, 9, 12, 0)


@pytest.fixture
def quiet_logs():
    """`invest serve` sets these loggers' levels: put back after the test."""
    kept = {n: logging.getLogger(n).level for n in ("yfinance", "httpx")}
    yield
    for n, level in kept.items():
        logging.getLogger(n).setLevel(level)


def test_a_start_on_a_taken_port_leaves_the_running_copy_alone(tmp_path, monkeypatch, capsys, quiet_logs):
    monkeypatch.setenv("INVEST_DATA_DIR", str(tmp_path))
    monkeypatch.delenv("INVEST_API_TOKEN", raising=False)
    db = DB(config.db_path())
    cid = chat.Chats(db).create("hello")
    db.set_json(tools.UNATTENDED_KEY, {"active": True})
    with db.tx() as c:
        c.execute("UPDATE chats SET status='running' WHERE id=?", (cid,))
    with cli.listen("127.0.0.1", 0) as taken:
        port = taken.getsockname()[1]
        assert cli.main(["serve", "--port", str(port)]) == 3
    assert f"port {port}" in capsys.readouterr().err
    assert tools.unattended(db) and db.one("SELECT status FROM chats")["status"] == "running"
    db.close()


def test_a_port_is_never_shared():
    with cli.listen("127.0.0.1", 0) as a:
        with pytest.raises(OSError):
            cli.listen("127.0.0.1", a.getsockname()[1])


def test_a_leftover_edit_lock_is_cleared_but_not_a_running_copys(db, provider):
    db.set_json(tools.UNATTENDED_KEY, {"active": True})
    held = hold(db.run_file)                                    # another copy is in its scheduled run
    assert hold(db.run_file) is None
    with TestClient(create_app(db, provider, serve_web=False, background=False)):
        assert tools.unattended(db)
    held.close()                                                # it crashed: the system lets go of the file
    with TestClient(create_app(db, provider, serve_web=False, background=False)):
        assert not tools.unattended(db)


def test_a_daily_report_that_hangs_is_stopped_and_said(tmp_path, monkeypatch):
    script = tmp_path / "fake_claude.py"
    script.write_text("import sys, threading\nif '--help' not in sys.argv:\n    threading.Event().wait()\n", encoding="utf-8")
    monkeypatch.setenv("CLAUDE_BIN", str(script))
    monkeypatch.setenv("INVEST_DATA_DIR", str(tmp_path / "data"))
    db = DB(config.db_path())

    async def go():
        runner = chat.ChatRunner(db)
        await scheduler.run_daily(db, runner, limit_s=0.5)
        return runner.lock.locked()
    assert asyncio.run(go()) is False                            # the advisor is free again
    assert not tools.unattended(db)
    rep = Reports(db).list()[0]
    assert rep["kind"] == "daily" and "did not finish" in rep["title"]
    db.close()


def test_alerts_go_on_while_the_daily_report_runs(db, monkeypatch):
    update_settings(db, {"scans": {"daily_report": {"enabled": True, "time": "00:00"}}})
    monkeypatch.setattr(scheduler, "TICK_S", 0)
    monkeypatch.setattr(scheduler, "ALERTS_EVERY_S", 0)

    async def go():
        started, checked, stopped = asyncio.Event(), asyncio.Event(), []
        main = asyncio.get_running_loop()

        class Runner:
            lock = asyncio.Lock()

            async def run(self, prompt, unattended=False):
                started.set()
                try:
                    await asyncio.Event().wait()                 # never answers
                finally:
                    stopped.append(unattended)
                yield {}
        monkeypatch.setattr(scheduler, "check_alerts",
                            lambda *a: main.call_soon_threadsafe(checked.set) if started.is_set() else None)
        task = asyncio.create_task(scheduler.loop(db, None, Runner()))
        await asyncio.wait_for(checked.wait(), 60)               # a check that began after the report did
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        rest = asyncio.all_tasks() - {asyncio.current_task()}
        await asyncio.gather(*rest, return_exceptions=True)
        assert stopped == [True]                                  # the server stops: the report stops with it
    asyncio.run(go())


def test_two_copies_send_one_alert(tmp_path):
    a, b = DB(tmp_path / "t.db"), DB(tmp_path / "t.db")
    update_settings(a, {"scans": {"alerts": {"enabled": True}}})
    together = threading.Barrier(2)

    class Pf:
        def snapshot(self, force=False):
            together.wait(60)                                     # both have read "not sent yet" by now
            return {"base_currency": "USD", "holdings": [{"ticker": "XXX", "change_pct": 0.09, "prev_close": 100.0, "weight": 0.5,
                                                          "price": 109.0, "currency": "USD", "value": 1090.0}]}
    ts = [threading.Thread(target=scheduler.check_alerts, args=(d, Pf(), NOW)) for d in (a, b)]
    for t in ts:
        t.start()
    for t in ts:
        t.join()
    assert [r["title"] for r in Reports(a).list()] == ["Alert: XXX up 9.0%"]
    assert scheduler.claim(a, "daily_done", "2026-11-09") and not scheduler.claim(b, "daily_done", "2026-11-09")
    assert scheduler.claim(b, "daily_done", "2026-11-10")
    a.close(); b.close()


def test_a_failed_read_does_not_repeat_a_thesis_alert(db):
    thesis.save(db, "AAPL", "", [{"metric": "price", "op": ">", "value": 100}], dt.date(2026, 11, 1))

    def sent(*prices):
        out = []
        for p in prices:
            sent.at += dt.timedelta(hours=2)
            facts = {} if p is None else {"price": {"value": p, "as_of": "", "source": "https://finance.yahoo.com/quote/AAPL"}}
            out.append(len(scheduler.check_theses(db, sent.at, lambda t: facts)))
        return out
    sent.at = NOW
    assert sent(90.0, None, 90.0, None, 90.0) == [1, 0, 0, 0, 0]
    assert sent(110.0, 90.0) == [0, 1]                            # it held again, then failed again: news


def test_the_server_and_the_tools_use_the_data_folder_in_env(tmp_path, monkeypatch, capsys, quiet_logs):
    monkeypatch.setattr(config, "REPO_ROOT", tmp_path)
    for name, main, args in (("one", cli.main, ["settings"]), ("two", tools.main, ["report", "list"])):
        (tmp_path / ".env").write_text(f"INVEST_DATA_DIR={tmp_path / name}\n", encoding="utf-8")
        monkeypatch.setenv("INVEST_DATA_DIR", "x")               # set first, so it is put back whatever the app sets
        monkeypatch.delenv("INVEST_DATA_DIR")
        assert main(args) == 0
        assert config.db_path() == tmp_path / name / "invest.db" and config.db_path().exists()
    assert not (tmp_path / "data").exists()
