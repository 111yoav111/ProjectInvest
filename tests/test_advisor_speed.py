"""Faster, cheaper quick asks: a model per kind of question, the escalation to the full scan, and the 5-minute reuse
of a ticker's brief (the quote stays live). Offline."""
from __future__ import annotations

import pytest

from invest import agents, chat
from invest.settings import get_settings, update_settings
from invest.tools import _util


def test_each_mode_has_its_own_model(db):
    s = get_settings(db)
    assert agents.model_for("claude", s, "quick") == "haiku" and agents.model_for("claude", s, "chart") == "sonnet"
    assert agents.model_for("claude", s, "full") == ""                  # Claude Code's own default: the plan's best
    assert agents.model_for("anthropic_api", s, "quick") == "claude-haiku-5-5"
    assert agents.model_for("anthropic_api", s, "full") == "claude-opus-5-5"
    assert agents.model_for("ollama", s, "quick") == agents.model_of("ollama", s)      # local: the pulled model
    # a model saved before per-mode models existed still runs the full scan; the user's own choice wins
    s = update_settings(db, {"agent": {"models": {"openai_api": "gpt-4.1"}, "mode_models": {"claude": {"quick": "sonnet"}}}})
    assert agents.model_for("openai_api", s, "full") == "gpt-4.1" and agents.model_for("openai_api", s, "quick") == "gpt-5-mini"
    assert agents.model_for("claude", s, "quick") == "sonnet"
    st = agents.provider_status("anthropic_api", s, quick=True)
    assert st["mode_models"]["chart"] == "claude-sonnet-5-5" and st["mode_defaults"]["full"] == "claude-opus-5-5"


def test_a_model_name_that_could_reach_a_command_line_is_refused(db):
    for bad in ({"claude": {"quick": "haiku; rm -rf"}}, {"claude": {"other": "x"}}, {"claude": "haiku"}):
        with pytest.raises(ValueError):
            update_settings(db, {"agent": {"mode_models": bad}})
    # and a bad value that got in another way is ignored
    s = get_settings(db)
    s["agent"]["mode_models"] = {"claude": {"quick": "--dangerously-skip-permissions x"}}
    assert agents.model_for("claude", s, "quick") == "haiku"


@pytest.mark.parametrize("msg,mode,want", [
    ("why is AMD down?", "quick", "quick"), ("full scan", "quick", "full"), ("Full scan: NVDA", "quick", "full"),
    ("give me the full report please", "chart", "full"), ("what is this pattern?", "chart", "chart"), ("analyze AMD", "full", "full"),
])
def test_quick_questions_escalate_to_the_full_scan_model(msg, mode, want):
    assert agents.model_mode(msg, mode) == want


def test_the_model_reaches_each_cli(monkeypatch):
    chat._help.clear()
    monkeypatch.setattr(chat, "claude_bin", lambda: "fake-claude")
    monkeypatch.setitem(chat._help, "fake-claude", "  --model <model>\n  --settings <x>\n")
    try:
        cmd = chat.build_cmd("hi", None, "never", "quick", model="haiku")
        assert cmd[cmd.index("--model") + 1] == "haiku"
        assert "--model" not in chat.build_cmd("hi", None, "never", "full", model="")
        assert "--model" not in chat.build_cmd("hi", None, "never", "quick", model="bad model")
    finally:
        chat._help.clear()
    monkeypatch.setattr(agents, "_has", lambda *a: False)
    monkeypatch.setattr(agents, "cli_argv", lambda pid: [pid])
    c = agents.codex_cmd("hi", None, "brief", "gpt-5-mini")
    assert c[c.index("-m") + 1] == "gpt-5-mini"
    g = agents.gemini_cmd("hi", None, "brief", "gemini-2.5-flash")
    assert g[g.index("-m") + 1] == "gemini-2.5-flash" and "-m" not in agents.gemini_cmd("hi", None, "brief")


def test_brief_blocks_are_reused_for_a_few_minutes(tmp_path, monkeypatch):
    monkeypatch.setenv("INVEST_DATA_DIR", str(tmp_path))
    calls = {"a": 0, "b": 0}

    def a():
        calls["a"] += 1
        return {"v": calls["a"]}

    def b():
        calls["b"] += 1
        raise RuntimeError("source down")
    res, ages = _util.cached_blocks("brief:X", 300, {"a": a, "b": b})
    assert res["a"] == {"v": 1} and "error" in res["b"] and ages == {}
    res, ages = _util.cached_blocks("brief:X", 300, {"a": a, "b": b})
    assert res["a"] == {"v": 1} and set(ages) == {"a"} and calls == {"a": 1, "b": 2}     # a failure is never reused
    res, _ = _util.cached_blocks("brief:X", 300, {"a": a}, refresh=True)
    assert res["a"] == {"v": 2}
    res, ages = _util.cached_blocks("brief:X", 0, {"a": a})                              # expired
    assert res["a"] == {"v": 3} and ages == {}


def test_brief_keeps_the_quote_and_insiders_live(tmp_path, monkeypatch):
    monkeypatch.setenv("INVEST_DATA_DIR", str(tmp_path))
    from invest.tools import __main__ as cli, fresh, gov, health, insider_sig, peers, street, tape, yahoo
    n = {"quote": 0, "insiders": 0, "ratings": 0}

    def count(k, v):
        def f(*a, **kw):
            n[k] = n.get(k, 0) + 1
            return v
        return f
    monkeypatch.setattr(fresh, "quote", lambda ts: (n.__setitem__("quote", n["quote"] + 1), {"quotes": {"ZZZ": {"price": 10.0}}})[1])
    monkeypatch.setattr(yahoo, "company", lambda t: {"name": "Zed", "country": "United States", "industry": "Tools"})
    monkeypatch.setattr(yahoo, "insiders", count("insiders", {"ticker": "ZZZ"}))
    monkeypatch.setattr(yahoo, "ratings", count("ratings", {"ticker": "ZZZ"}))
    for name in ("price_stats", "financials", "news"):
        monkeypatch.setattr(yahoo, name, lambda *a, **kw: {"ok": True})
    monkeypatch.setattr(peers, "compare", lambda t: {"ok": True})
    monkeypatch.setattr(gov, "contracts", lambda name: {"ok": True})
    monkeypatch.setattr(cli, "_mcap", lambda t: 1e9)
    monkeypatch.setattr(tape, "tape", lambda *a, **kw: {"trend": {"l": "none", "k": "x"}})
    monkeypatch.setattr(street, "street", lambda t: {"rev": {"l": "none", "k": "x"}})
    monkeypatch.setattr(health, "run", lambda *a, **kw: {"health": {"dil": {"l": "none", "k": "x"}}, "redflags": {}})
    monkeypatch.setattr(insider_sig, "signal", count("insider_sig", {"l": "none", "k": "x"}))
    first = cli.cmd_brief("ZZZ", set())
    second = cli.cmd_brief("ZZZ", set())
    assert "reused" not in first and "ratings" in second["reused"]["blocks"]
    assert "quote" not in second["reused"]["blocks"] and "insiders" not in second["reused"]["blocks"]
    assert n["quote"] == 2 and n["insiders"] == 2 and n["insider_sig"] == 2 and n["ratings"] == 1
    cli.cmd_brief("ZZZ", set(), refresh=True)
    assert n["ratings"] == 2
    # insider trades are never written to the cache folder
    assert all("insiders" not in f.read_text(encoding="utf-8") for f in (tmp_path / "cache").glob("blk-*.json"))
