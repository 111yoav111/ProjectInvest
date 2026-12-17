"""The advisor's other AI providers (agents.py): ChatGPT via the Codex CLI, Gemini CLI, and the tool loop used for
Ollama and API keys. Offline: fake programs and a fake API."""
from __future__ import annotations

import asyncio
import json

import httpx
import pytest

from invest import agents, chat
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
    monkeypatch.setattr(agents, "_has", lambda pid, opt, *sub: opt in ("--approval-mode", "--allowed-tools", "--skip-trust"))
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
    by = [e["label"] for e in evs if e["type"] == "by"]
    assert len(by) == 1 and by[0].startswith(agents.PROVIDERS["codex"]["name"])     # the answer says which AI wrote it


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

def test_ollama_is_used_as_it_is_and_nothing_is_downloaded(db, monkeypatch):
    from invest import ai_setup
    monkeypatch.setattr(agents, "_ollama_models", lambda base, timeout=1.5: ["llama3.1:8b", "richardyoung/qwen3-14b-abliterated:latest"])
    st = agents.provider_status("ollama", get_settings(db))
    assert st["running"] and not st["ready"] and st["connect"] is None and st["model"] == ""
    assert st["models"] == ["llama3.1:8b", "richardyoung/qwen3-14b-abliterated:latest"]
    assert ai_setup.connect(db, "ollama") == {"state": "pick"} and not ai_setup._jobs      # no download job
    update_settings(db, {"agent": {"models": {"ollama": "richardyoung/qwen3-14b-abliterated:latest"}}})
    st = agents.provider_status("ollama", get_settings(db))
    assert st["ready"] and st["model"] == "richardyoung/qwen3-14b-abliterated:latest"


def test_ollama_with_one_model_uses_it_and_one_that_does_not_answer_says_so(db, monkeypatch):
    from invest import ai_setup
    monkeypatch.setattr(agents, "_ollama_models", lambda base, timeout=1.5: ["mistral-nemo:latest"])
    assert ai_setup.connect(db, "ollama") == {"state": "ready"}
    assert agents.model_of("ollama", get_settings(db)) == "mistral-nemo:latest"
    monkeypatch.setattr(agents, "_ollama_models", lambda base, timeout=1.5: None)
    st = agents.provider_status("ollama", get_settings(db))
    assert not st["running"] and not st["ready"] and st["models"] == [] and "does not answer" in st["reason"]
    assert ai_setup.connect(db, "ollama")["state"] == "offline"


def test_ollama_address_from_settings(db, monkeypatch):
    monkeypatch.delenv("OLLAMA_HOST", raising=False)
    assert agents.ollama_base(get_settings(db)) == "http://127.0.0.1:11434"
    update_settings(db, {"agent": {"ollama_url": "other-pc.local:11434"}})
    assert agents.ollama_base(get_settings(db)) == "http://other-pc.local:11434"
    import pytest
    for bad in ("http://x:1/; rm -rf ~", "ftp://box:1", "a b:1"):
        with pytest.raises(ValueError):
            update_settings(db, {"agent": {"ollama_url": bad}})


def test_a_missing_cli_is_never_installed_only_its_command_shown(db, monkeypatch):
    from invest import ai_setup
    monkeypatch.setattr(agents, "cli_bin", lambda pid: None)
    r = ai_setup.connect(db, "gemini")
    assert r["state"] == "manual" and r["command"].startswith("npm install -g") and "gemini" not in ai_setup._jobs


def test_ollama_chat_uses_its_own_api_with_thinking_off_and_retries_without_it(db):
    update_settings(db, {"agent": {"provider": "ollama", "models": {"ollama": "llama3.1:8b"}}})
    s = get_settings(db)
    seen, ctx = [], []

    def handler(req: httpx.Request) -> httpx.Response:
        body = json.loads(req.content)
        seen.append((req.url.path, body.get("think", "-"), body["stream"]))
        ctx.append(body["options"]["num_ctx"])
        if body.get("think") is not None:
            return httpx.Response(400, json={"error": "\"llama3.1:8b\" does not support thinking"})
        if len([x for x in seen if x[1] == "-"]) == 1:
            return httpx.Response(200, json={"message": {"role": "assistant", "content": "", "tool_calls": [
                {"function": {"name": "read_file", "arguments": {"path": "README.md"}}}]}})
        return httpx.Response(200, json={"message": {"role": "assistant", "content": "Done."}})

    async def go():
        return [e async for e in agents.loop("ollama", s, "BRIEF", [], "hi", {}, transport=httpx.MockTransport(handler))]
    evs = asyncio.run(go())
    assert evs == [{"type": "tool", "label": "Reading a file"}, {"type": "text", "text": "Done."}]
    assert seen[0] == ("/api/chat", False, False) and seen[1] == ("/api/chat", "-", False) and seen[2][1] == "-"
    assert ctx == [16384] * 3                         # the same memory size every call (a change reloads the model)


def test_ollama_memory_size_is_one_of_the_offered_ones(db):
    update_settings(db, {"agent": {"ollama_ctx": 32768}})
    assert get_settings(db)["agent"]["ollama_ctx"] == 32768
    for bad in (1000, "32768", True, None):
        with pytest.raises(ValueError):
            update_settings(db, {"agent": {"ollama_ctx": bad}})
