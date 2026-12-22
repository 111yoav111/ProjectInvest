"""The advisor's data and its API loop: what it may run, ratios across currencies, funds, cut-off answers."""
from __future__ import annotations

import asyncio
import json

import httpx
import pandas as pd

from invest import agents, chat
from invest.prices import one_currency
from invest.tools import brief_fmt, yahoo
from invest.tools.fresh import _figures


def test_claude_code_may_run_every_data_tool():
    allowed = {t.split("invest.tools ")[1].split(":")[0] for t in chat.READ_TOOLS if "invest.tools " in t}
    assert agents.TOOL_CMDS <= allowed and not agents.EDIT_CMDS & allowed


def test_ratios_across_two_currencies_are_left_out():
    x = {"forwardPE": 48.5, "priceToSalesTrailing12Months": 9.1, "enterpriseToEbitda": 38.1, "trailingEps": 1.0}
    ta = one_currency({**x, "currency": "ILA", "financialCurrency": "USD"})
    assert ta["forwardPE"] is None and ta["priceToSalesTrailing12Months"] is None and ta["trailingEps"] == 1.0
    adr = one_currency({**x, "currency": "USD", "financialCurrency": "TWD"})
    assert adr["forwardPE"] == 48.5 and adr["priceToSalesTrailing12Months"] is None
    for same in ({"currency": "USD", "financialCurrency": "USD"}, {"currency": "ILA", "financialCurrency": "ILS"}, {"currency": "USD"}):
        assert one_currency({**x, **same})["enterpriseToEbitda"] == 38.1


def test_a_refused_snapshot_is_not_kept_and_targets_come_from_the_snapshot():
    assert yahoo._half({"trailingPegRatio": None}) and not yahoo._half({"quoteType": "ETF"})

    class T:
        analyst_price_targets = {}
    assert yahoo.targets(T(), {"targetMeanPrice": 370, "targetLowPrice": 312, "currentPrice": 300})["mean"] == 370


def test_a_fund_shows_its_cost_and_holdings(monkeypatch):
    class T:
        class funds_data:
            top_holdings = pd.DataFrame({"Name": ["Apple Inc"], "Holding Percent": [0.082]}, index=["AAPL"])
    monkeypatch.setattr(yahoo, "_t", lambda t: T())
    monkeypatch.setattr(yahoo, "_info", lambda t, ttl=0: {"quoteType": "ETF", "shortName": "Fund", "currency": "USD", "netExpenseRatio": 0.03, "totalAssets": 1.7e12})
    f = brief_fmt.company(yahoo.company("VOO"))["fund"]
    assert f["cost_pct_year"] == 0.03 and f["top"] == [["AAPL", "Apple Inc", 8.2]]


def test_the_skills_own_phrasing_passes_the_fact_check():
    assert [v for v, *_ in _figures("keeps $62 of every $100 it sells", [])] == [62]


def _ask(monkeypatch, reply, history=()):
    sent, ran = [], []

    async def call(name, *a):
        ran.append(name)
        return [], "ok"
    monkeypatch.setattr(agents, "_call", call)

    def handler(req):
        sent.append(json.loads(req.content))
        return httpx.Response(200, json=reply)

    async def go():
        return [e async for e in agents._anthropic_loop("https://api.example", "k", "claude-opus-5-6", "BRIEF", list(history), "hi", {},
                                                        False, False, 3, httpx.MockTransport(handler))]
    return asyncio.run(go()), sent, ran


def test_api_conversation_starts_with_the_user(monkeypatch):
    old = [{"role": "assistant", "content": "cut here"}, {"role": "user", "content": "q"}, {"role": "assistant", "content": "a"}]
    _, sent, _ = _ask(monkeypatch, {"content": [{"type": "text", "text": "hello"}], "stop_reason": "end_turn"}, old)
    assert [m["role"] for m in sent[0]["messages"]] == ["user", "assistant", "user"]


def test_a_tool_call_cut_in_half_is_not_run(monkeypatch):
    evs, _, ran = _ask(monkeypatch, {"content": [{"type": "tool_use", "id": "1", "name": "write_draft", "input": {"name": "r.json"}}],
                                     "stop_reason": "max_tokens"})
    assert ran == [] and evs[-1]["type"] == "error"
