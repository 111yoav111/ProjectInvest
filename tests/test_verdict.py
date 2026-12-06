"""`report save`'s verdict check: the stance follows the labelled signals, a severe red flag forces low confidence,
and signals that could not be computed reach data_gaps. Offline."""
from __future__ import annotations

import copy

import pytest

from invest.tools import verdict
from invest.tools.__main__ import signal_gaps, votes

VOTES = {"sections": {"street": "mixed", "price": "bull", "insiders": "none", "health": "bull"}, "tally": {"bull": 3, "bear": 1}}


def body(**over):
    b = {"summary": "Strong quarter.", "tickers": ["ZZZ"], "prices": {"ZZZ": 10.0}, "votes": {"ZZZ": copy.deepcopy(VOTES)},
         "sections": [{"id": "company", "title": "1 · Company", "signal": "bullish", "points": ["x"]},
                      {"id": "street", "title": "2 · Analysts", "signal": "mixed", "points": ["x"]},
                      {"id": "price", "title": "3 · Price & positioning", "signal": "bullish", "points": ["x"]},
                      {"id": "insiders", "title": "4 · Insiders & funds", "signal": "neutral", "points": ["x"]},
                      {"id": "health", "title": "6 · Financial health", "signal": "bullish", "points": ["x"]}],
         "data_gaps": [], "ai_opinion": {"stance": "Buy on dips", "confidence": "medium", "text": "x", "risks": []}}
    b.update(over)
    return b


def test_a_report_that_follows_the_votes_passes():
    b = body()
    assert verdict.check(b, "analysis") == b
    assert verdict.check(body(votes=None), "daily")                                   # other kinds are not checked


def test_data_sections_must_carry_the_voted_label():
    b = body()
    b["sections"][2]["signal"] = "bearish"
    with pytest.raises(ValueError, match="'price' says 'bearish'.*bullish"):
        verdict.check(b, "analysis")
    with pytest.raises(ValueError, match='"votes" is missing ZZZ'):
        verdict.check(body(votes={}), "analysis")


def test_a_stance_against_the_votes_needs_a_reason():
    b = body(votes={"ZZZ": {"sections": {"street": "bear", "price": "bear", "insiders": "bear", "health": "none"},
                            "tally": {"bear": 3}}})
    for s in b["sections"]:
        s["signal"] = {"street": "bearish", "price": "bearish", "insiders": "bearish", "health": "neutral"}.get(s["id"], s["signal"])
    with pytest.raises(ValueError, match="goes against the votes"):
        verdict.check(copy.deepcopy(b), "analysis")
    b["ai_opinion"]["disagrees"] = "The sell-off is one-off: a tax ruling cut a quarter's results"
    assert verdict.check(b, "analysis")["ai_opinion"]["stance"] == "Buy on dips"
    assert verdict.direction("Hold / watch") == "neutral" and verdict.direction("Trim 20%") == "bear"


def test_a_severe_red_flag_forces_low_confidence_and_leads_the_summary():
    v = copy.deepcopy(VOTES)
    v["sections"]["health"] = "bear"
    v["severe"] = "8-K 4.02 non-reliance on past financials 2026-03-01"
    b = body(votes={"ZZZ": v})
    b["sections"][4]["signal"] = "bearish"
    b["ai_opinion"]["stance"] = "Hold"
    out = verdict.check(b, "analysis")
    assert out["ai_opinion"]["confidence"] == "low" and out["summary"].startswith("Severe red flag: 8-K 4.02")
    b2 = body(votes={"ZZZ": v})
    b2["sections"][4]["signal"] = "bearish"
    with pytest.raises(ValueError, match="severe red flag"):                    # "Buy" over a severe flag needs a reason
        verdict.check(b2, "analysis")


def test_signals_not_computed_reach_data_gaps():
    res = {"health": {"dil": {"l": "none", "k": "health: needs SEC contact in Settings"},
                      "qual": {"l": "none", "k": "health: needs SEC contact in Settings"}},
           "street": {"rev": {"l": "none", "k": "analyst estimates not available"}, "disp": {"l": "none", "k": "fewer than 5 analysts' targets"}},
           "tape": {"error": "tape: ConnectionError: x"}}
    gaps = signal_gaps(res)
    assert gaps[0].startswith("No SEC contact") and "dilution, Piotroski F" in gaps[0]
    assert any(g.startswith("revisions not computed") for g in gaps) and any(g.startswith("tape signals") for g in gaps)
    assert not any("dispersion" in g for g in gaps)                              # too few analysts is a result, not a gap
    v = votes(res)
    b = body(votes={"ZZZ": {**VOTES, "gaps": v["gaps"]}})
    out = verdict.check(b, "analysis")
    assert out["data_gaps"] == v["gaps"]
    assert verdict.check(copy.deepcopy(out), "analysis")["data_gaps"] == v["gaps"]          # not added twice


def test_several_stocks_each_follow_their_own_votes():
    from invest.tools.verdict import check
    body = {"tickers": ["NVDA", "AMD"], "summary": "x",
            "votes": {"NVDA": {"sections": {"street": "bull"}}, "AMD": {"sections": {"street": "bear"}}},
            "sections": [{"id": "street-nvda", "ticker": "NVDA", "title": "Analysts", "signal": "bullish"},
                         {"id": "street-amd", "ticker": "AMD", "title": "Analysts", "signal": "bullish"}]}
    import pytest
    with pytest.raises(ValueError, match="AMD section 'street-amd'"):
        check(body, "analysis")
    body["sections"][1]["signal"] = "bearish"
    assert check(body, "analysis") is body
