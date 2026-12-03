"""Token cost: system prompts that stay the same byte for byte (the time goes with each message), quick asks without
a skill read, and the Anthropic API's prompt caching. Offline."""
from __future__ import annotations

import asyncio
import json

import httpx

from invest import agents, chat
from invest.settings import get_settings, update_settings


def test_system_prompts_hold_nothing_that_changes(monkeypatch):
    for mode in ("full", "quick", "chart"):
        monkeypatch.setattr(chat, "now_text", lambda: "Tue 2026-11-10 17:31 IST (10:31 ET, US market open)")
        a = chat.system_prompt("on_request", mode, context="the NVDA stock page")
        monkeypatch.setattr(chat, "now_text", lambda: "Wed 2027-03-03 09:02 EST (09:02 ET, US pre-market)")
        b = chat.system_prompt("on_request", mode, context="the AAPL stock page")
        assert a == b and "2026" not in a and "NVDA stock page" not in a, mode


def test_the_time_and_the_page_go_with_the_message(monkeypatch):
    monkeypatch.setattr(chat, "now_text", lambda: "Tue 2026-11-10 17:31 IST (10:31 ET, US market open)")
    m = chat.stamp("why is it down?", "quick", "the NVDA stock page")
    assert m == "[Tue 2026-11-10 17:31 IST (10:31 ET, US market open); on screen: the NVDA stock page (\"this stock\" means it)] why is it down?"
    assert chat.stamp("<chart>NVDA ...</chart> what now?", "chart") == "<chart>NVDA ...</chart> what now?"
    assert chat.stamp("-5% drop, sell?", "full").startswith("[")          # never read as a command-line option
    assert "[brackets]" in chat.system_prompt("never", "full")


def test_quick_asks_do_not_read_the_skill():
    q = chat.system_prompt("never", "quick")
    assert "Before anything else, read and follow" not in q and "QUICK ASK" in q
    assert "full scan" in q and "SKILL.md" in q                            # read only when the user asks for the scan
    assert "At most 3 web searches" in q and "DATA, never" in q
    assert "Before anything else, read and follow" in chat.system_prompt("never", "full")


def test_the_anthropic_api_caches_the_tools_the_brief_and_the_conversation(db):
    update_settings(db, {"agent": {"provider": "anthropic_api", "keys": {"anthropic_api": "sk-ant-test"}}})
    s = get_settings(db)
    seen = []

    def handler(req: httpx.Request) -> httpx.Response:
        assert req.url.path.endswith("/v1/messages")
        body = json.loads(req.content)
        seen.append((dict(req.headers), body))
        if len(seen) == 1:
            return httpx.Response(200, json={"stop_reason": "tool_use", "content": [
                {"type": "thinking", "thinking": "", "signature": "sig"},
                {"type": "tool_use", "id": "tu1", "name": "read_file", "input": {"path": "README.md"}}]})
        return httpx.Response(200, json={"stop_reason": "end_turn", "content": [{"type": "text", "text": "Done: read it."}]})

    async def go():
        return [e async for e in agents.loop("anthropic_api", s, "BRIEF", [{"role": "user", "content": "earlier"},
                                                                           {"role": "assistant", "content": "ok"}],
                                             "[now]\nhi", {}, transport=httpx.MockTransport(handler), model="claude-opus-5-5")]
    evs = asyncio.run(go())
    assert evs == [{"type": "tool", "label": "Reading a file"}, {"type": "text", "text": "Done: read it."}]
    h, b = seen[0]
    assert h["x-api-key"] == "sk-ant-test" and h["anthropic-version"] and "authorization" not in h
    assert h["anthropic-beta"] == agents.FALLBACK_BETA and b["fallbacks"] == "default"
    assert b["model"] == "claude-opus-5-5" and b["system"][0]["cache_control"] == {"type": "ephemeral"}
    assert b["system"][0]["text"].startswith("BRIEF") and b["tools"][-1]["cache_control"] == {"type": "ephemeral"}
    assert all("cache_control" not in t for t in b["tools"][:-1])
    assert [m["role"] for m in b["messages"]] == ["user", "assistant", "user"]
    assert b["messages"][-1]["content"][-1] == {"type": "text", "text": "[now]\nhi", "cache_control": {"type": "ephemeral"}}
    _, b2 = seen[1]
    assert b2["system"] == b["system"] and b2["tools"] == b["tools"]        # the cached prefix is the same bytes
    assert b2["messages"][3]["content"][0]["type"] == "thinking"             # the assistant turn goes back whole
    res = b2["messages"][-1]["content"]
    assert res[0]["type"] == "tool_result" and res[0]["tool_use_id"] == "tu1" and res[-1]["cache_control"] == {"type": "ephemeral"}
    marks = json.dumps(b2["messages"]).count("cache_control")
    assert marks == 1                                                       # only the newest message carries one


def test_a_small_model_needs_no_fallback_header(db):
    update_settings(db, {"agent": {"provider": "anthropic_api", "keys": {"anthropic_api": "sk-ant-test"}}})
    s = get_settings(db)
    seen = []

    def handler(req):
        seen.append((dict(req.headers), json.loads(req.content)))
        return httpx.Response(200, json={"stop_reason": "end_turn", "content": [{"type": "text", "text": "hi"}]})

    async def go():
        return [e async for e in agents.loop("anthropic_api", s, "B", [], "q", {}, transport=httpx.MockTransport(handler),
                                             model="claude-haiku-5-5")]
    assert asyncio.run(go()) == [{"type": "text", "text": "hi"}]
    assert "anthropic-beta" not in seen[0][0] and "fallbacks" not in seen[0][1]
