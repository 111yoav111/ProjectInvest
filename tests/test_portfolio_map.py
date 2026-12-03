"""The Portfolio Constellation (portfolio_map.py): holdings as areas, coloured by their newest scan, facts copied with
their source, lines for holdings that move together; rebuilt maps keep what a chat added. Dates come from the test's
own data (no dependence on today)."""
import datetime as dt
import random

from invest import portfolio_map as pm
from invest.reports import Reports, point_ids, validate_body

DAY = dt.date(2026, 6, 1)


def snap(*hs):
    holdings = [{"ticker": t, "value": v} for t, v in hs]
    return {"holdings": holdings, "total_value": sum(v for _, v in hs) + 100}


def scan(stance, created="2026-05-20", rid=1):
    return {"id": rid, "created_at": f"{created} 10:00:00", "body": {
        "summary": "s", "ai_opinion": {"stance": stance, "text": "t"},
        "sections": [{"id": "street", "title": "Street", "signal": "bullish",
                      "points": [{"text": "Estimates up 4% in 30 days", "signal": "bull", "weight": 3, "url": "https://example.org/a", "date": "2026-05-19"},
                                 "A neutral line", {"text": "chat fact", "source": "chat", "signal": "bear"}]},
                     {"id": "health", "title": "Health", "signal": "bearish",
                      "points": [{"text": "Debt doubled", "weight": 2, "url": "https://example.org/b", "date": "2026-05-01"}]}]}}


def history(n=120, seed=3):
    rnd = random.Random(seed)
    m = [rnd.uniform(-1, 1) for _ in range(n)]
    run = lambda xs: [sum(xs[: i + 1]) for i in range(len(xs))]           # noqa: E731
    return {"parts": {"tickers": ["AMD", "ESLT.TA", "NVDA"],
                      "gain": [run([2 * x + 0.1 * rnd.uniform(-1, 1) for x in m]), run([rnd.uniform(-1, 1) for _ in m]), run(m)]}}


def test_stance_signal():
    assert pm.stance_signal({"ai_opinion": {"stance": "Hold · add on dips"}}) == "neutral"
    assert pm.stance_signal({"ai_opinion": {"stance": "Trim"}}) == "bearish"
    assert pm.stance_signal({"ai_opinion": {"stance": "Buy"}}) == "bullish"
    assert pm.stance_signal({"sections": [{"signal": "bearish", "weight": 3}, {"signal": "bullish"}]}) == "bearish"
    assert pm.stance_signal({}) == "n/a"


def test_build_areas_facts_and_links():
    body = pm.build(snap(("NVDA", 600), ("AMD", 300), ("ESLT.TA", 100)),
                    {"NVDA": scan("Buy", rid=7), "AMD": scan("Sell", created="2025-11-01")}, history(), DAY)
    validate_body(body)
    secs = {s["id"]: s for s in body["sections"]}
    assert list(secs) == ["NVDA", "AMD", "ESLT_TA"]                      # by size; ids safe for the map
    assert secs["NVDA"]["signal"] == "bullish" and secs["NVDA"]["weight"] == 3
    assert secs["AMD"]["signal"] == "n/a"                                # its scan is over 4 months old
    assert secs["ESLT_TA"]["signal"] == "n/a" and secs["ESLT_TA"]["points"][0]["note"] is True
    pts = secs["NVDA"]["points"]
    assert pts[0]["text"].startswith("Advisor's verdict on 2026-05-20: Buy") and all(p["from_report"] == 7 for p in pts)
    assert [p["text"] for p in pts[1:]] == ["Estimates up 4% in 30 days", "Debt doubled", "A neutral line"]   # bull/bear first, chat left out
    assert pts[1]["url"] == "https://example.org/a" and pts[2]["signal"] == "bear"
    assert [(k["from"], k["to"]) for k in body["links"]] == [("AMD", "NVDA")]   # only the pair that moves together
    assert body["ai_opinion"]["stance"] == "Bull 55% · Bear 0%"


def test_too_little_history_draws_no_lines():
    h = history(n=30)
    assert pm.move_pairs(h, {"AMD", "NVDA", "ESLT.TA"}) == []


class FakePF:
    def __init__(self, s, h):
        self.s, self.h = s, h

    def snapshot(self):
        return self.s

    def history(self, start, mode):
        assert mode == "current"
        return self.h


def test_refresh_replaces_the_old_map_and_keeps_chat_additions(db):
    reps = Reports(db)
    sid = reps.add("NVDA scan", scan("Buy")["body"], "scan", ["NVDA"])
    reps.add("Portfolio review", scan("Sell")["body"], "analysis", ["NVDA", "AMD"])    # several tickers: not used
    pf = FakePF(snap(("NVDA", 600), ("AMD", 300)), history())
    first = pm.refresh(pf, reps, DAY)
    b = reps.get(first)["body"]
    assert b["sections"][0]["points"][1]["from_report"] == sid
    reps.add_chat_points(first, "AMD", [{"text": "Shares a supplier with NVDA", "signal": "bear", "weight": 1,
                                         "url": "https://example.org/c", "date": "2026-05-30"}],
                         [{"from": "AMD.2", "to": "NVDA", "why": "same supplier"}])
    second = pm.refresh(pf, reps, DAY)
    assert reps.get(first) is None                                        # replaced, not piled up
    b2 = reps.get(second)["body"]
    assert any(p.get("source") == "chat" for p in b2["sections"][1]["points"])
    assert {"from": "AMD.2", "to": "NVDA", "why": "same supplier", "source": "chat"} in b2["links"]
    assert "AMD.2" in point_ids(b2)
    pf.s = snap(("NVDA", 600))                                            # AMD sold: its chat fact and link go
    b3 = reps.get(pm.refresh(pf, reps, DAY))["body"]
    assert [s["id"] for s in b3["sections"]] == ["NVDA"] and not any(k.get("source") == "chat" for k in b3["links"])
