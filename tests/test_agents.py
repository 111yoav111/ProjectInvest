"""The advisor's other AI providers (agents.py): ChatGPT via the Codex CLI, Gemini CLI, and the tool loop used for
Ollama and API keys. Offline: fake programs and a fake API."""
from __future__ import annotations

import asyncio
import json
import sys
from pathlib import Path

import httpx

from invest import agents, chat, config
from invest.settings import get_settings, update_settings

# OpenAI's documented sample of `codex exec --json` (developers.openai.com/codex/noninteractive)
CODEX_SAMPLE = [
    '{"type":"thread.started","thread_id":"0199a213-81c0-7800-8aa1-bbab2a035a53"}',
    '{"type":"turn.started"}',
    '{"type":"item.started","item":{"id":"item_1","type":"command_execution","command":"bash -lc python -m invest.tools brief NVDA","status":"in_progress"}}',
    '{"type":"item.completed","item":{"id":"item_1","type":"command_execution","command":"bash -lc python -m invest.tools brief NVDA","status":"completed"}}',
    '{"type":"item.completed","item":{"id":"item_3","type":"agent_message","text":"NVDA looks expensive."}}',
    '{"type":"turn.completed","usage":{"input_tokens":24763,"cached_input_tokens":24448,"output_tokens":122}}',
]


def test_codex_stream_becomes_chat_events():
    seen: set = set()
    evs = [e for line in CODEX_SAMPLE for e in agents.parse_codex(line, seen)]
    assert evs == [{"type": "session", "session_id": "0199a213-81c0-7800-8aa1-bbab2a035a53"},
                   {"type": "tool", "label": "Data: brief NVDA"}, {"type": "text", "text": "NVDA looks expensive."}]
    assert agents.parse_codex('{"type":"turn.failed","error":{"message":"usage limit reached"}}', seen) == \
        [{"type": "error", "message": "usage limit reached"}]


def test_gemini_stream_joins_the_pieces_of_an_answer():
    buf: list[str] = []
    lines = ['{"type":"init","session_id":"g-1","model":"gemini-2.5-pro"}',
             '{"type":"message","role":"assistant","content":"Looking ","delta":true}',
             '{"type":"tool_use","tool_name":"run_shell_command","parameters":{"command":"python -m invest.tools quote AAPL"}}',
             '{"type":"tool_result","status":"success"}',
             '{"type":"message","role":"assistant","content":"AAPL is ","delta":true}',
             '{"type":"message","role":"assistant","content":"up 2%.","delta":true}',
             '{"type":"result","status":"success","stats":{}}']
    evs = [e for line in lines for e in agents.parse_gemini(line, buf)]
    assert evs == [{"type": "session", "session_id": "g-1"}, {"type": "text", "text": "Looking"},
                   {"type": "tool", "label": "Data: quote AAPL"}, {"type": "text", "text": "AAPL is up 2%."}]


def test_first_message_carries_the_brief_and_resume_does_not(monkeypatch):
    monkeypatch.setattr(agents, "_has", lambda pid, opt, *sub: opt in ("--approval-mode", "--skip-trust"))
    monkeypatch.setenv("GEMINI_BIN", "gemini")
    first = agents.gemini_cmd("-5% today, sell?", None, "BRIEF")
    assert "--approval-mode" in first and first[-2] == "-p" and first[-1].startswith("<advisor_instructions>\nBRIEF")
    again = agents.gemini_cmd("and now?", "g-1", "BRIEF")
    assert again[-1] == "and now?" and again[again.index("--resume") + 1] == "g-1"
    c = agents.codex_cmd("hi", "t-9", "BRIEF")
    assert c[c.index("resume") + 1:] == ["t-9", "hi"] and "workspace-write" in c


def test_the_tool_loop_runs_only_the_advisors_tools(tmp_path):
    env = chat.ChatRunner._env(None)  # type: ignore[arg-type]
    out = asyncio.run(agents._run_tool("invest_tool", {"args": "rm -rf /"}, env, False))
    assert out.startswith("Not allowed")
    assert asyncio.run(agents._run_tool("invest_tool", {"args": "edit sell NVDA 5"}, env, False)).startswith("Not allowed")
    assert "Not readable" in asyncio.run(agents._run_tool("read_file", {"path": "../../etc/passwd"}, env, False))
    assert "Not readable" in asyncio.run(agents._run_tool("read_file", {"path": "data/invest.db"}, env, False))
    assert "ProjectInvest" in asyncio.run(agents._run_tool("read_file", {"path": "README.md"}, env, False))
    assert asyncio.run(agents._run_tool("web_fetch", {"url": "http://example.com"}, env, False)) == "Only https pages."


def test_the_tool_loop_talks_to_an_openai_compatible_api(db, monkeypatch):
    update_settings(db, {"agent": {"provider": "openai_api", "keys": {"openai_api": "sk-test"}}})
    s = get_settings(db)
    seen = []

    def handler(req: httpx.Request) -> httpx.Response:
        body = json.loads(req.content)
        seen.append((req.headers["authorization"], body["model"], [m["role"] for m in body["messages"]]))
        if len(seen) == 1:
            return httpx.Response(200, json={"choices": [{"message": {"content": "", "tool_calls": [
                {"id": "c1", "type": "function", "function": {"name": "read_file", "arguments": json.dumps({"path": "README.md"})}}]}}]})
        return httpx.Response(200, json={"choices": [{"message": {"content": "<think>hm</think>Done: read it."}}]})

    async def go():
        return [e async for e in agents.loop("openai_api", s, "BRIEF", [{"role": "user", "content": "earlier"}], "hi", {},
                                             transport=httpx.MockTransport(handler))]
    evs = asyncio.run(go())
    assert evs == [{"type": "tool", "label": "Reading a file"}, {"type": "text", "text": "Done: read it."}]
    assert seen[0] == ("Bearer sk-test", "gpt-5-mini", ["system", "user", "user"]) and seen[1][2][-1] == "tool"


def test_a_chat_through_a_fake_codex(db, tmp_path, monkeypatch):
    fake = tmp_path / "codex.py"
    fake.write_text("import sys, json\n"
                    "if sys.argv[1:3] == ['login', 'status']: sys.exit(0)\n"
                    "print(json.dumps({'type': 'thread.started', 'thread_id': 't-1'}))\n"
                    "print(json.dumps({'type': 'item.completed', 'item': {'id': 'i', 'type': 'agent_message', 'text': 'Hello from ChatGPT'}}))\n",
                    encoding="utf-8")
    monkeypatch.setenv("CODEX_BIN", str(fake))
    update_settings(db, {"agent": {"provider": "codex"}})
    st = chat.status(get_settings(db))
    assert st["available"] and st["provider"] == "codex"

    async def go():
        r = chat.ChatRunner(db)
        return [e async for e in r.run("hi")]
    evs = asyncio.run(go())
    assert {"type": "session", "session_id": "codex:t-1"} in evs and {"type": "text", "text": "Hello from ChatGPT"} in evs
    assert evs[-1] == {"type": "done"}


def test_a_missing_provider_says_how_to_connect(db, monkeypatch):
    monkeypatch.setenv("PATH", "")
    monkeypatch.delenv("GEMINI_BIN", raising=False)
    update_settings(db, {"agent": {"provider": "gemini"}})
    st = chat.status(get_settings(db))
    assert not st["available"] and "npm install -g @google/gemini-cli" in st["connect"]
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    update_settings(db, {"agent": {"provider": "openai_api"}})
    st = chat.status(get_settings(db))
    assert not st["available"] and "platform.openai.com" in st["signup"]


def test_terminal_setup_connects_a_key_and_can_be_told_not_to_ask(db, monkeypatch):
    from invest import ai_setup
    monkeypatch.setenv("PATH", "")
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.setattr(ai_setup, "_open", lambda url: None)
    said: list[str] = []
    n = agents.ORDER.index("gemini_api") + 1
    assert ai_setup.setup(db, ask=lambda q: str(n), secret=lambda q: "AIza-test", out=said.append) == 0
    s = get_settings(db)
    assert s["agent"]["provider"] == "gemini_api" and s["agent"]["keys"]["gemini_api"] == "AIza-test"
    assert any("is connected" in x for x in said)
    assert ai_setup.setup(db, ask=lambda q: (_ for _ in ()).throw(AssertionError("asked again"))) == 0   # ready: no question
    update_settings(db, {"agent": {"provider": "openai_api"}})
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    assert ai_setup.setup(db, ask=lambda q: "0", out=said.append) == 0
    assert get_settings(db)["agent"]["setup_skipped"] is True


def test_saved_keys_never_leave_the_server(db):
    from invest.settings import public_settings
    update_settings(db, {"agent": {"keys": {"openai_api": "sk-secret-1234"}}})
    shown = public_settings(get_settings(db))["agent"]["keys"]["openai_api"]
    assert shown.endswith("1234") and "secret" not in shown
    update_settings(db, {"agent": {"keys": {"openai_api": shown}}})            # sent back unchanged: kept
    assert get_settings(db)["agent"]["keys"]["openai_api"] == "sk-secret-1234"


def test_connect_button_for_a_key_gives_the_link(db, monkeypatch):
    from invest import ai_setup
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    assert ai_setup.connect(db, "anthropic_api") == {"state": "key", "link": "https://console.anthropic.com/settings/keys"}
    assert get_settings(db)["agent"]["provider"] == "anthropic_api"


def test_a_saved_model_name_never_reaches_a_command_line(db):
    update_settings(db, {"agent": {"models": {"ollama": "qwen3; rm -rf ~"}}})
    assert agents.model_of("ollama", get_settings(db)) == "qwen3"
    update_settings(db, {"agent": {"models": {"ollama": "llama3.1:8b"}}})
    assert agents.model_of("ollama", get_settings(db)) == "llama3.1:8b"


def test_other_keys_stay_away_from_a_cli_and_ollama_host_forms():
    env = {"OPENAI_API_KEY": "a", "GEMINI_API_KEY": "b", "ANTHROPIC_API_KEY": "c", "PATH": "/bin"}
    assert agents.cli_env("gemini", env) == {"GEMINI_API_KEY": "b", "PATH": "/bin"}
    assert agents.cli_env("codex", env) == {"OPENAI_API_KEY": "a", "PATH": "/bin"}
    assert agents._ollama_url("0.0.0.0:11434") == "http://127.0.0.1:11434"
    assert agents._ollama_url("https://box:1/") == "https://box:1" and agents._ollama_url(None) == "http://127.0.0.1:11434"


def test_an_expired_claude_sign_in_says_how_to_reconnect(db, tmp_path, monkeypatch):
    """The error seen on a Windows PC: Claude Code's sign-in expired. One plain message, and Settings no longer
    says "connected" until the user signs in again (the sign-in file changes)."""
    import os
    import time
    home = tmp_path / "home"
    (home / ".claude").mkdir(parents=True)
    creds = home / ".claude" / ".credentials.json"
    creds.write_text("{}", encoding="utf-8")
    old = time.time() - 3600
    os.utime(creds, (old, old))
    monkeypatch.setattr(agents.Path, "home", lambda: home)
    fake = tmp_path / "claude.py"
    fake.write_text("import json, sys\n"
                    "print(json.dumps({'type': 'result', 'subtype': 'error', 'is_error': True,\n"
                    "  'result': 'Failed to authenticate. Auth session expired and could not be refreshed.'}))\n"
                    "sys.exit(1)\n", encoding="utf-8")
    monkeypatch.setenv("CLAUDE_BIN", str(fake))
    agents.AUTH_FAILED.clear()
    assert chat.status(get_settings(db))["available"]

    async def go():
        return [e async for e in chat.ChatRunner(db).run("hi")]
    errs = [e for e in asyncio.run(go()) if e["type"] == "error"]
    assert len(errs) == 1 and errs[0]["auth"] and "/login" in errs[0]["message"] and "exited with" not in errs[0]["message"]
    st = chat.status(get_settings(db))
    assert not st["available"] and st["connect"] == "claude"
    creds.write_text('{"new": 1}', encoding="utf-8")            # signed in again
    assert chat.status(get_settings(db))["available"]
