"""Thesis tracker: conditions tested by code, "thesis condition failed" (never "sell"), alerts through the existing
alert check, reviews at 3 and 12 months, and a "why" note on trades. Offline, dates fixed in the test."""
from __future__ import annotations

import datetime as dt

import pytest
from fastapi.testclient import TestClient

from invest import scheduler, thesis
from invest.app import create_app
from invest.reports import Reports

FACTS = {"price": {"value": 200.0, "as_of": "2026-11-27 16:00 ET", "source": "https://finance.yahoo.com/quote/AAPL"},
         "revenue_growth": {"value": 8.2, "as_of": "quarter ending 2026-09-27", "source": "https://finance.yahoo.com/quote/AAPL/financials"},
         "gross_margin": {"value": 46.0, "as_of": "quarter ending 2026-09-27", "source": "https://finance.yahoo.com/quote/AAPL/financials"}}
CONDS = [{"metric": "revenue_growth", "op": ">", "value": 15}, {"metric": "gross_margin", "op": ">", "value": 40},
         {"metric": "price", "op": ">", "value": 150}, {"metric": "pe", "op": "<", "value": 40}]


def test_conditions_are_tested_by_code_and_missing_data_is_unknown(db):
    thesis.save(db, "AAPL", "Services keep growing", CONDS, dt.date(2026, 1, 10))
    r = thesis.check(db, "AAPL", lambda t: FACTS, dt.date(2026, 2, 1))
    assert [x["status"] for x in r["conditions"]] == ["failed", "holds", "holds", "unknown"]
    assert r["failed"] == ["Revenue growth y/y > 15%"] and r["conditions"][0]["as_of"] == "quarter ending 2026-09-27"
    assert r["review_due"] is None and "not advice" in r["note"]
    for bad in ([{"metric": "mood", "op": ">", "value": 1}], [{"metric": "pe", "op": ">=", "value": 1}],
                [{"metric": "pe", "op": "<", "value": "x"}], CONDS + CONDS[:1]):
        with pytest.raises(ValueError):
            thesis.save(db, "AAPL", "", bad)


def test_reviews_at_3_and_12_months(db):
    t = {"created_at": "2026-01-31", "reviewed_at": None}
    assert thesis.review_due(t, dt.date(2026, 4, 29)) is None
    assert thesis.review_due(t, dt.date(2026, 4, 30)) == "3-month"          # Jan 31 + 3 months = Apr 30
    assert thesis.review_due({**t, "reviewed_at": "2026-05-02"}, dt.date(2026, 12, 1)) is None
    assert thesis.review_due({**t, "reviewed_at": "2026-05-02"}, dt.date(2027, 1, 31)) == "12-month"
    assert thesis.review_due(t, dt.date(2027, 2, 1)) == "12-month"


def test_alerts_say_condition_failed_once(db):
    thesis.save(db, "AAPL", "", CONDS[:2], dt.date(2026, 1, 10))
    now = dt.datetime(2026, 2, 1, 12, 0)
    ids = scheduler.check_theses(db, now, lambda t: FACTS)
    reps = [Reports(db).get(i) for i in ids]
    assert [r["title"] for r in reps] == ["AAPL: thesis condition failed"]
    text = (reps[0]["body"]["summary"] + " ".join(reps[0]["body"]["sections"][0]["points"])).lower()
    assert "sell" not in text and "revenue growth y/y > 15%: now 8.2" in text
    assert scheduler.check_theses(db, now + dt.timedelta(minutes=10), lambda t: FACTS) == []    # at most hourly
    assert scheduler.check_theses(db, now + dt.timedelta(hours=2), lambda t: FACTS) == []      # already said
    ids = scheduler.check_theses(db, dt.datetime(2026, 4, 11, 12, 0), lambda t: FACTS)        # 3 months on
    assert [Reports(db).get(i)["title"] for i in ids] == ["AAPL: 3-month thesis review"]


def test_thesis_api_and_trade_note(db, provider):
    c = TestClient(create_app(db, provider, serve_web=False, background=False))
    assert c.post("/api/transactions", json={"ticker": "AAPL", "side": "buy", "shares": 2, "price": 150,
                                             "date": "2026-01-05", "note": "Services margin"}).status_code == 200
    g = c.get("/api/thesis/AAPL").json()
    assert g["thesis"] is None and g["buy_note"] == "Services margin" and {m["id"] for m in g["metrics"]} >= {"price", "pe"}
    assert c.put("/api/thesis/AAPL", json={"why": "Services", "conditions": CONDS[:2]}).status_code == 200
    assert c.put("/api/thesis/AAPL", json={"why": "x", "conditions": [{"metric": "mood", "op": ">", "value": 1}]}).status_code == 422
    assert c.get("/api/thesis/AAPL").json()["thesis"]["why"] == "Services"
    assert c.post("/api/thesis/AAPL/reviewed").json() == {"ok": True}
    assert c.delete("/api/thesis/AAPL").json() == {"ok": True} and c.get("/api/thesis/AAPL").json()["thesis"] is None
