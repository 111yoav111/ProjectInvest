"""Kept chat facts: a fact a map chat added can be kept; the stock's next scan gets it from `brief` ("keep") to check,
and a later scan no longer gets it (it was offered to the scan in between)."""
import pytest

from invest.reports import Reports

FACT = {"text": "Shares a supplier with AMD", "signal": "bear", "weight": 1, "url": "https://example.org/s", "date": "2026-05-30"}


def scan(t="NVDA"):
    return {"summary": "s", "tickers": [t], "sections": [{"id": "news", "title": "News", "signal": "neutral", "points": ["own fact"]}]}


def test_keep_toggle_only_for_chat_facts(db):
    reps = Reports(db)
    rid = reps.add("NVDA scan", scan(), "scan", ["NVDA"])
    nid = reps.add_chat_points(rid, "news", [FACT])["ids"][0]
    assert nid == "news.2"
    reps.keep_chat_point(rid, nid, True)
    assert reps.kept_facts("nvda") == [{"a": "news", "t": FACT["text"], "u": FACT["url"], "d": FACT["date"]}]
    reps.keep_chat_point(rid, nid, False)
    assert reps.kept_facts("NVDA") == []
    with pytest.raises(PermissionError):
        reps.keep_chat_point(rid, "news.1", True)                    # the report's own point
    with pytest.raises(LookupError):
        reps.keep_chat_point(rid, "news.9", True)


def test_a_newer_scan_has_had_its_chance(db):
    reps = Reports(db)
    old = reps.add("NVDA scan", scan(), "scan", ["NVDA"])
    reps.keep_chat_point(old, reps.add_chat_points(old, "news", [FACT])["ids"][0], True)
    reps.add("AMD scan", scan("AMD"), "scan", ["AMD"])                # another stock: no effect
    assert len(reps.kept_facts("NVDA")) == 1
    reps.add("NVDA scan 2", scan(), "scan", ["NVDA"])                 # the next scan got it: not offered again
    assert reps.kept_facts("NVDA") == []


def test_kept_on_the_portfolio_map(db):
    reps = Reports(db)
    reps.add("NVDA scan", scan(), "scan", ["NVDA"])
    body = {"summary": "s", "tickers": ["PORTFOLIO"], "sections": [{"id": "ESLT_TA", "title": "ESLT.TA 9%", "signal": "n/a", "points": []},
                                                                    {"id": "NVDA", "title": "NVDA 30%", "signal": "bullish", "points": []}]}
    pm = reps.add("Portfolio map", body, "portfolio-map", ["PORTFOLIO"], "app")
    reps.keep_chat_point(pm, reps.add_chat_points(pm, "ESLT_TA", [FACT])["ids"][0], True)
    assert [k["t"] for k in reps.kept_facts("ESLT.TA")] == [FACT["text"]]
    assert reps.kept_facts("ESLT.TA")[0]["a"] == ""                  # the scan picks the area
    assert reps.kept_facts("NVDA") == []


def test_keep_endpoint(db, provider):
    from fastapi.testclient import TestClient
    from invest.app import create_app
    client = TestClient(create_app(db, provider, serve_web=False, background=False))
    reps = Reports(db)
    rid = reps.add("NVDA scan", scan(), "scan", ["NVDA"])
    nid = reps.add_chat_points(rid, "news", [FACT])["ids"][0]
    r = client.patch(f"/api/reports/{rid}/map/{nid}", json={"keep": True})
    assert r.status_code == 200, r.text
    assert r.json()["body"]["sections"][0]["points"][1]["keep"] is True
    assert client.patch(f"/api/reports/{rid}/map/news.1", json={"keep": True}).status_code == 403
    assert client.patch(f"/api/reports/{rid}/map/news.2", json={"keep": True, "x": 1}).status_code == 422
    assert client.patch(f"/api/reports/{rid}/map/news.2", content="keep", headers={"content-type": "text/plain"}).status_code in (415, 422)
