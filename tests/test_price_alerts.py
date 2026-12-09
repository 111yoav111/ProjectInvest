"""Price levels (Watchlist / stock page): each one is sent once as an alert; setting it again re-arms it."""
import datetime as dt

from fastapi.testclient import TestClient

from invest import scheduler
from invest.app import create_app
from invest.portfolio import Portfolio
from invest.prices import QuoteCache
from invest.settings import update_settings

NOW = dt.datetime(2026, 11, 9, 12, 0)


def _client(db, provider):
    return TestClient(create_app(db, provider, serve_web=False, background=False))


def test_levels_are_checked_and_validated(db, provider):
    with _client(db, provider) as c:
        assert c.put("/api/price-alerts/aapl", json={"below": 210, "above": 300}).json()["ticker"] == "AAPL"
        assert c.put("/api/price-alerts/NVDA", json={"below": 120, "above": 110}).status_code == 400     # under must be below over
        assert c.put("/api/price-alerts/NVDA", json={"below": -1}).status_code == 422
        assert c.put("/api/price-alerts/NVDA", content=b'{"above": NaN}', headers={"content-type": "application/json"}).status_code in (400, 422)
        assert [r["ticker"] for r in c.get("/api/price-alerts").json()] == ["AAPL"]
        assert c.put("/api/price-alerts/AAPL", json={"below": None, "above": None}).json()["below"] is None
        assert c.get("/api/price-alerts").json() == []


def test_a_level_reached_is_sent_once_and_re_armed_when_changed(db, provider):
    pf = Portfolio(db, QuoteCache(provider))
    update_settings(db, {"scans": {"alerts": {"enabled": True, "move_pct": 50}}})     # no % move alerts here
    with _client(db, provider) as c:
        c.put("/api/price-alerts/AAPL", json={"below": 210})        # fake AAPL: 200
        c.put("/api/price-alerts/NVDA", json={"above": 150})        # fake NVDA: 100, not reached
    ids = scheduler.check_alerts(db, pf, NOW)
    assert len(ids) == 1
    rep = db.one("SELECT title, kind FROM reports WHERE id=?", (ids[0],))
    assert rep["kind"] == "alert" and "AAPL" in rep["title"] and "under 210" in rep["title"]
    assert scheduler.check_alerts(db, pf, NOW + dt.timedelta(hours=1)) == []          # sent once
    with _client(db, provider) as c:
        row = c.get("/api/price-alerts").json()[0]
        assert row["below_hit"] and row["ticker"] == "AAPL"
        c.put("/api/price-alerts/AAPL", json={"below": 210, "above": 400})           # the same level stays reached
        assert c.get("/api/price-alerts").json()[0]["below_hit"]
        c.put("/api/price-alerts/AAPL", json={"below": 205})                         # a new level is armed again
    assert len(scheduler.check_alerts(db, pf, NOW + dt.timedelta(hours=2))) == 1


def test_no_levels_and_alerts_off_send_nothing(db, provider):
    pf = Portfolio(db, QuoteCache(provider))
    assert scheduler.check_price_levels(db, pf, NOW) == []
    with _client(db, provider) as c:
        c.put("/api/price-alerts/AAPL", json={"below": 210})
    assert scheduler.check_alerts(db, pf, NOW) == []                                  # alerts are off by default


def test_watchlist_note_is_kept_and_edited(db, provider):
    with _client(db, provider) as c:
        c.post("/api/watchlist", json={"ticker": "NVDA", "note": "wait for earnings"})
        c.post("/api/watchlist", json={"ticker": "NVDA"})                               # watching again keeps the note
        assert c.get("/api/watchlist").json()[0]["note"] == "wait for earnings"
        assert c.patch("/api/watchlist/NVDA", json={"note": "  under 90  "}).json()["note"] == "under 90"
        assert c.get("/api/watchlist").json()[0]["note"] == "under 90"
        assert c.patch("/api/watchlist/NVDA", json={"note": ""}).json()["note"] is None
        assert c.patch("/api/watchlist/AAPL", json={"note": "x"}).status_code == 404
