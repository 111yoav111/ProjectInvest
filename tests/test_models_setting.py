"""Settings > Advisor > Model per question: a name typed the way people say it is saved the way the provider takes it."""
from __future__ import annotations

import json

import pytest

from invest import agents, chat
from invest.settings import get_settings, model_name, update_settings


@pytest.mark.parametrize("pid,typed,saved", [
    ("claude", "Opus 5.6", "claude-opus-5-6"), ("claude", "opus-5.6", "claude-opus-5-6"), ("claude", " claude-opus-5.6 ", "claude-opus-5-6"),
    ("claude", "Claude Sonnet 5", "claude-sonnet-5"), ("claude", "claude-opus-5-6", "claude-opus-5-6"), ("claude", "opus", "opus"),
    ("claude", "claude-opus-4-5-20251101", "claude-opus-4-5-20251101"), ("anthropic_api", "haiku 5.5", "claude-haiku-5-5"),
    ("openai_api", "GPT 5 mini", "gpt-5-mini"), ("gemini", "Gemini 2.5 Pro", "gemini-2.5-pro"), ("ollama", "Me/Qwen3:Latest", "Me/Qwen3:Latest"), ("claude", "", "")])
def test_names(pid, typed, saved):
    assert model_name(pid, typed) == saved


def test_a_new_model_replaces_the_old_one_and_reaches_the_command(db, monkeypatch):
    monkeypatch.setattr(chat, "cli_supports", lambda option: True)
    update_settings(db, {"agent": {"mode_models": {"claude": {"full": "claude-opus-5-5"}}}})
    update_settings(db, {"agent": {"mode_models": {"claude": {"full": "opus 5.6"}}}})
    # the settings page's own button sends its two fields only: the model stays
    update_settings(db, {"agent": {"allow_portfolio_edits": "never", "web_chat": True}})
    m = agents.model_for("claude", get_settings(db), "full")
    cmd = chat.build_cmd("x", "a-session", "never", "full", model=m)
    assert m == "claude-opus-5-6" and cmd[cmd.index("--model") + 1] == m
    update_settings(db, {"agent": {"mode_models": {"claude": {"full": ""}}}})
    assert agents.model_for("claude", get_settings(db), "full") == ""
    with pytest.raises(ValueError):
        update_settings(db, {"agent": {"mode_models": {"claude": {"full": "opus; rm"}}}})


def test_an_unknown_model_says_where_to_change_it():
    ev = {"type": "result", "is_error": True, "result": "There's an issue with the selected model (x). It may not exist or you may not have access to it. Run --model to pick a different model."}
    msg = chat.parse_line(json.dumps(ev))[0]["message"]
    assert "Settings > Advisor" in msg and "--model" not in msg


def test_choices_are_valid_names():
    for pid, names in agents.MODEL_CHOICES.items():
        assert all(agents.MODEL_RE.match(n) and model_name(pid, n) == n for n in names)
