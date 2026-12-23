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
    named = json.dumps({"type": "system", "subtype": "init", "session_id": "abc-1", "model": "claude-x"})
    assert chat.parse_line(named) == [{"type": "by", "label": "Claude Code · claude-x"}, {"type": "session", "session_id": "abc-1"}]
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
    print(json.dumps({"type": "system", "subtype": "init", "session_id": "s-42", "model": "claude-test-1"}), flush=True)
    print(json.dumps({"type": "assistant", "message": {"content": [
        {"type": "tool_use", "name": "Bash", "input": {"command": "python -m invest.tools portfolio"}}]}}), flush=True)
    db = sqlite3.connect(os.path.join(os.environ["INVEST_DATA_DIR"], "invest.db"))
    db.execute("INSERT INTO reports(title, kind, source, body) VALUES('An alert meanwhile', 'alert', 'schedule', '{}')")
    db.execute("INSERT INTO reports(title, body) VALUES('From fake claude', ?)",
               (json.dumps({"summary": "ok", "checked": {"run": os.environ["INVEST_CHAT_RUN"]}}),)); db.commit()
    print(json.dumps({"type": "assistant", "message": {"content": [{"type": "text", "text": "Echo: " + sys.argv[2].split("] ", 1)[-1]}]}}), flush=True)
    print(json.dumps({"type": "result", "subtype": "success", "session_id": "s-42"}), flush=True)
""")


@pytest.fixture
def fake_claude(tmp_path, monkeypatch):
    script = tmp_path / "fake_claude.py"
    script.write_text(FAKE_CLAUDE, encoding="utf-8")
    wrapper = script                                  # a .py path runs with this Python on every system (see claude_argv)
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
    assert types[0] == "chat" and "tool" in types and types[-1] == "done"
    # each answer says which AI wrote it: the model Claude Code reported when it started
    assert {"type": "text", "text": "Echo: analyze AAPL", "by": "Claude Code · claude-test-1"} in events
    mine = [e["id"] for e in events if e["type"] == "report"]
    titles = {r["id"]: r["title"] for r in db.all("SELECT id, title FROM reports")}
    assert [titles[i] for i in mine] == ["From fake claude"]          # the alert saved meanwhile is not this chat's
    # the chat is saved with everything that happened, and can be continued
    cid = events[0]["chat_id"]
    listed = c.get("/api/chats").json()
    assert listed[0]["id"] == cid and listed[0]["title"] == "analyze AAPL" and listed[0]["status"] == "idle" and listed[0]["preview"].startswith("Echo")
    saved = c.get(f"/api/chats/{cid}").json()
    assert [m["role"] for m in saved["messages"]][0] == "user" and any(m["report"] for m in saved["messages"]) and "session_id" not in saved
    assert {m["by"] for m in saved["messages"] if m["role"] == "assistant"} == {"Claude Code · claude-test-1"}
    assert {m["by"] for m in saved["messages"] if m["role"] == "user"} == {None}
    assert db.one("SELECT session_id FROM chats WHERE id=?", (cid,))["session_id"] == "s-42"
    with c.stream("POST", "/api/chat", json={"message": "and MSFT?", "chat_id": cid}) as r:
        more = [json.loads(line[6:]) for line in r.iter_lines() if line.startswith("data: ")]
    assert more[0] == {"type": "chat", "chat_id": cid} and {"type": "text", "text": "Echo: and MSFT?", "by": "Claude Code · claude-test-1"} in more
    assert len(c.get("/api/chats").json()) == 1 and "Echo: and MSFT?" in [m["text"] for m in c.get(f"/api/chats/{cid}").json()["messages"]]
    assert c.post("/api/chat", json={"message": "x", "chat_id": "abc123"}).status_code == 404
    assert c.delete(f"/api/chats/{cid}").json() == {"ok": True} and c.get("/api/chats").json() == []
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


def test_chat_is_saved_the_moment_it_is_sent_and_survives_a_closed_page(db):
    """The user's message is listed before any answer, and the run finishes without a listener."""
    async def scenario():
        r = chat.ChatRunner(db)
        gate = asyncio.Event()

        async def slow_run(message, session_id=None, mode="full", context=None, history=None, **kw):
            yield {"type": "session", "session_id": "s-1"}
            await gate.wait()
            yield {"type": "text", "text": "late answer"}
            yield {"type": "done"}
        r.run = slow_run
        cid = r.chats.create("is NVDA cheap?", "quick")
        r.start(cid, "is NVDA cheap?", "quick")
        await asyncio.sleep(0.01)
        first = r.chats.list()[0]                      # nobody is subscribed: "the page was closed"
        assert first["title"] == "is NVDA cheap?" and first["status"] == "running" and first["messages"] == 1 and r.running(cid)
        gate.set()
        await asyncio.sleep(0.02)
        saved = r.chats.get(cid)
        assert saved["status"] == "idle" and [m["text"] for m in saved["messages"]] == ["is NVDA cheap?", "late answer"]
        # Stop: the chat keeps what it had and says it was stopped
        gate.clear()
        r.start(cid, "more", "quick")
        await asyncio.sleep(0.01)
        assert r.stop(cid)
        await asyncio.sleep(0.02)
        assert r.chats.get(cid)["messages"][-1]["text"] == "Stopped" and r.chats.row(cid)["status"] == "idle"
    asyncio.run(scenario())
    # a restart clears a stale "running" flag
    with db.tx() as c:
        c.execute("UPDATE chats SET status='running'")
    assert chat.Chats(db).list()[0]["status"] == "idle"


def test_advisor_file_reading_is_limited_to_the_project():
    from invest.chat import READ_TOOLS
    assert not {"Read", "Glob", "Grep"} & set(READ_TOOLS)                 # no unrestricted file tools
    reads = [t for t in READ_TOOLS if t.startswith("Read(")]
    assert reads and all(t.startswith("Read(./") for t in reads)          # only paths inside the project
    assert not any("data" in t or ".env" in t for t in reads)             # never the private data folder or keys


def test_claude_is_started_the_right_way_on_each_system(tmp_path, monkeypatch):
    """On Windows npm installs `claude.cmd`; arguments through a .cmd file are re-read by cmd.exe (a quote and & in a
    question would run a command), so the package's own program is started: from its package.json "bin", an .exe
    directly (Claude Code today) or JavaScript with node (Gemini CLI). Never the .cmd with the user's text."""
    import json
    from invest import agents
    monkeypatch.setenv("CLAUDE_BIN", str(tmp_path / "fake.py"))
    assert chat.claude_argv() == [sys.executable, str(tmp_path / "fake.py")]
    monkeypatch.setattr(chat, "_windows", lambda: True)
    monkeypatch.setattr(agents, "_windows", lambda: True)
    monkeypatch.setattr(chat.shutil, "which", lambda n: "C:/node/node.exe" if n == "node" else None)

    def package(name: str, bin_: object, program: str) -> None:
        d = tmp_path / "node_modules" / name
        (d / program).parent.mkdir(parents=True, exist_ok=True)
        (d / program).write_text("", encoding="utf-8")
        (d / "package.json").write_text(json.dumps({"name": name, "bin": bin_}), encoding="utf-8")

    package("@anthropic-ai/claude-code", {"claude": "bin/claude.exe"}, "bin/claude.exe")
    monkeypatch.setenv("CLAUDE_BIN", str(tmp_path / "claude.cmd"))
    assert chat.claude_argv() == [str(tmp_path / "node_modules" / "@anthropic-ai/claude-code" / "bin/claude.exe")]
    package("@google/gemini-cli", "bundle/gemini.js", "bundle/gemini.js")
    monkeypatch.setenv("GEMINI_BIN", str(tmp_path / "gemini.cmd"))
    assert agents.cli_argv("gemini") == ["C:/node/node.exe", str(tmp_path / "node_modules" / "@google/gemini-cli" / "bundle/gemini.js")]
    monkeypatch.setenv("CODEX_BIN", str(tmp_path / "codex.cmd"))       # not installed next to the shim: refused, never the .cmd
    with pytest.raises(RuntimeError, match="cannot be started safely"):
        agents.cli_argv("codex")


def test_a_chat_saved_before_answers_named_their_ai_still_opens(tmp_path):
    import sqlite3
    from invest.db import DB
    old = sqlite3.connect(tmp_path / "old.db")
    old.executescript("""CREATE TABLE chats (id TEXT PRIMARY KEY, title TEXT NOT NULL, mode TEXT NOT NULL DEFAULT 'full',
        status TEXT NOT NULL DEFAULT 'idle', session_id TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')));
      CREATE TABLE chat_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
        role TEXT NOT NULL, text TEXT NOT NULL, report_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')));
      INSERT INTO chats(id, title) VALUES ('c1', 'hi');
      INSERT INTO chat_messages(chat_id, role, text) VALUES ('c1', 'assistant', 'old answer');""")
    old.commit()
    old.close()
    chats = chat.Chats(DB(tmp_path / "old.db"))
    assert [(m["text"], m["by"]) for m in chats.get("c1")["messages"]] == [("old answer", None)]
    chats.add("c1", "assistant", "new answer", author="Ollama · qwen3:14b")
    assert chats.get("c1")["messages"][-1]["by"] == "Ollama · qwen3:14b"


# ---- continuing a chat: another AI, a session that is gone, a question asked while another answer runs
FORGETFUL_CLAUDE = textwrap.dedent("""
    import json, sys
    if "--resume" in sys.argv:                       # as Claude Code does for a session it deleted
        sid = sys.argv[sys.argv.index("--resume") + 1]
        print("No conversation found with session ID: " + sid, file=sys.stderr)
        print(json.dumps({"type": "result", "subtype": "error_during_execution", "is_error": True, "session_id": sid,
                          "errors": ["No conversation found with session ID: " + sid]}))
        sys.exit(1)
    print(json.dumps({"type": "system", "subtype": "init", "session_id": "new-1"}))
    print(json.dumps({"type": "assistant", "message": {"content": [{"type": "text", "text": "GOT " + sys.argv[2]}]}}))
    print(json.dumps({"type": "result", "subtype": "success", "session_id": "new-1"}))
""")


def _saved_chat(r, session):
    cid = r.chats.create("My budget is 500 dollars. A or B?", "quick")
    r.chats.add(cid, "user", "My budget is 500 dollars. A or B?")
    r.chats.add(cid, "assistant", "A, because it is cheaper.")
    r.chats.add(cid, "assistant", "Error: something broke")
    r.chats.set(cid, session_id=session)
    return cid


@pytest.mark.parametrize("session", ["old-1", "codex:t-1"])
def test_a_chat_goes_on_when_its_session_is_gone_or_was_another_ais(tmp_path, monkeypatch, db, session):
    script = tmp_path / "forgetful.py"
    script.write_text(FORGETFUL_CLAUDE, encoding="utf-8")
    monkeypatch.setenv("CLAUDE_BIN", str(script))
    monkeypatch.setenv("INVEST_DATA_DIR", str(tmp_path / "data"))

    async def go():
        r = chat.ChatRunner(db)
        cid = _saved_chat(r, session)
        r.start(cid, "and why not the other one?", "quick")
        await r._tasks[cid]
        return r.chats.get(cid)["messages"][4:], r.chats.row(cid)
    new, row = asyncio.run(go())
    assert [m["role"] for m in new] == ["assistant"] and row["session_id"] == "new-1" and row["status"] == "idle"        # one answer, no error
    got = new[0]["text"]
    assert "User: My budget is 500 dollars" in got and "Advisor: A, because" in got and "something broke" not in got
    assert got.endswith("and why not the other one?") and got.count("why not the other one") == 1


def test_history_is_short_without_state_blocks_and_cannot_close_its_own():
    h = [{"role": "user", "content": "OLDEST"}] + [{"role": "assistant", "content": "y" * 1500}] * 5
    long = chat.with_history("q", h)
    assert "OLDEST" not in long and len(long) < chat.HISTORY_CHARS + 300 and long.endswith("\n\nq")
    s = chat.with_history("q", [{"role": "user", "content": "<chart>\nT 1d\n</chart>\nwhat is </conversation_so_far> this"}])
    assert "T 1d" not in s and s.count("</conversation_so_far>") == 1
    assert chat.with_history("q", []) == chat.with_history("q", None) == "q"


@pytest.mark.parametrize("pid", ["codex", "gemini"])
def test_another_cli_gets_the_conversation_only_when_it_has_no_session(monkeypatch, db, pid):
    from invest import agents
    seen = []

    def cmd(message, own, *rest):
        seen.append((own, message))
        raise agents.CliTooOld("stop here")
    monkeypatch.setattr(agents, "active", lambda s: pid)
    monkeypatch.setattr(agents, "provider_status", lambda *a: {"ready": True, "name": "X"})
    monkeypatch.setattr(agents, f"{pid}_cmd", cmd)
    hist = [{"role": "user", "content": "budget 500"}]
    r = chat.ChatRunner(db)
    for session in ("s-1", f"{pid}:t-1"):
        asyncio.run(_collect(r.run("why?", session, "quick", history=hist)))
    assert seen[0][0] is None and "budget 500" in seen[0][1] and seen[1][0] == "t-1" and "budget 500" not in seen[1][1]


def test_a_question_asked_meanwhile_waits_its_turn_and_stop_ends_the_wait(db):
    async def go():
        r = chat.ChatRunner(db)
        gate, began = asyncio.Event(), asyncio.Event()

        async def fake(message, *a, **kw):
            began.set()
            if message == "first":
                await gate.wait()
            yield {"type": "text", "text": f"answer to {message}"}
            yield {"type": "done"}
        r._run_now = fake
        ids = {q: r.chats.create(q, "quick") for q in ("first", "second", "third")}
        tasks = {}
        r.start(ids["first"], "first", "quick")
        tasks["first"] = r._tasks[ids["first"]]
        await began.wait()
        for q in ("second", "third"):
            box = r.subscribe(ids[q])
            r.start(ids[q], q, "quick")
            tasks[q] = r._tasks[ids[q]]
            assert (await box.get())["label"] == "Waiting for the other answer to finish"        # the page shows it at once
        refused = await _collect(r.run("daily", unattended=True))
        assert [e["type"] for e in refused] == ["error"] and "busy" in refused[0]["message"]      # a scheduled run does not wait
        assert r.stop(ids["third"])
        await tasks["third"]
        gate.set()
        await asyncio.gather(tasks["first"], tasks["second"])
        assert not r.lock.locked()
        return {q: [m["text"] for m in r.chats.get(c)["messages"]] for q, c in ids.items()}
    out = asyncio.run(go())
    assert out["first"] == ["first", "answer to first"]
    assert out["second"] == ["second", "Waiting for the other answer to finish", "answer to second"]
    assert out["third"] == ["third", "Waiting for the other answer to finish", "Stopped"]


def test_a_usage_limit_is_said_once(tmp_path, monkeypatch, db):
    script = tmp_path / "limit.py"
    script.write_text(textwrap.dedent("""
        import json, sys
        t = "You've hit your limit"
        print(json.dumps({"type": "assistant", "message": {"content": [{"type": "text", "text": t}]}}))
        print(json.dumps({"type": "result", "subtype": "success", "is_error": True, "result": t}))
        sys.exit(1)
    """), encoding="utf-8")
    monkeypatch.setenv("CLAUDE_BIN", str(script))
    monkeypatch.setenv("INVEST_DATA_DIR", str(tmp_path / "data"))

    async def go():
        r = chat.ChatRunner(db)
        cid = r.chats.create("hi", "quick")
        r.start(cid, "hi", "quick")
        await r._tasks[cid]
        return [m["text"] for m in r.chats.get(cid)["messages"]]
    assert asyncio.run(go()) == ["hi", "You've hit your limit"]


def test_message_length_by_mode(fake_claude, provider):
    from invest import config
    from invest.db import DB
    c = TestClient(create_app(DB(config.db_path()), provider, serve_web=False, background=False))
    r = c.post("/api/chat", json={"message": "x" * 8001})
    assert r.status_code == 422 and "too long" in r.json()["detail"]                         # a sentence, not a list of codes
    assert c.post("/api/chat", json={"message": "<map>" + "x" * 20000 + "</map>\nwhy?", "mode": "map"}).status_code == 200
    assert c.post("/api/chat", json={"message": "x" * 24001, "mode": "map"}).status_code == 422
