"""A holding saved without a sector gets it later, one polite lookup at a time, and no page waits for it."""
import datetime as dt
import threading

import pytest
from fastapi.testclient import TestClient

from invest.app import create_app
from invest.portfolio import Portfolio
from invest.prices import QuoteCache
from conftest import FakeProvider


class LateSector(FakeProvider):
    """Gives no sector until `ready`; `meta_calls` counts who was asked for."""
    def __init__(self):
        super().__init__()
        self.ready, self.meta_calls, self.gate = False, [], None

    def meta(self, ticker):
        self.meta_calls.append(ticker)
        if self.gate:
            self.gate.wait(20)
        return {**super().meta(ticker), **({} if self.ready else {"sector": None})}


@pytest.fixture
def late(db):
    prov = LateSector()
    pf = Portfolio(db, QuoteCache(prov, ttl=60))
    for t in ("AAPL", "NVDA"):
        pf.add_trade(t, "buy", 1, 10, date="2024-01-02")
    prov.meta_calls.clear()
    return prov, pf


def sectors(pf):
    return {h["ticker"]: h["sector"] for h in pf.snapshot()["holdings"]}


def test_a_missing_sector_is_asked_for_again_and_then_known(late):
    prov, pf = late
    assert sectors(pf) == {"AAPL": None, "NVDA": None}
    prov.ready = True
    while (t := pf.sector_due(pf.snapshot()["holdings"])):
        pf.retry_sector(t)
    assert sectors(pf) == {"AAPL": "Technology", "NVDA": "Technology"}
    assert [g["name"] for g in pf.snapshot()["by_sector"]] == ["Technology"]
    assert sorted(prov.meta_calls) == ["AAPL", "NVDA"]


def test_each_holding_is_asked_once_a_day(late, monkeypatch):
    prov, pf = late
    rows = pf.snapshot()["holdings"]
    for _ in range(5):
        if t := pf.sector_due(rows):
            pf.retry_sector(t)
    assert sorted(prov.meta_calls) == ["AAPL", "NVDA"]
    pf._sector_tried = {t: d - dt.timedelta(days=1) for t, d in pf._sector_tried.items()}
    assert pf.sector_due(rows)


def test_a_failed_lookup_changes_nothing_and_known_details_stay(late):
    prov, pf = late
    prov.meta = lambda t: (_ for _ in ()).throw(ConnectionError("offline"))
    pf.retry_sector("AAPL")
    assert sectors(pf)["AAPL"] is None
    pf.learn_details("AAPL", {"sector": "Technology", "industry": "Phones"})
    pf.learn_details("AAPL", {"sector": "Energy", "industry": "Oil"})
    row = pf.ensure_asset("AAPL")
    assert (row["sector"], row["industry"], row["name"]) == ("Technology", "Phones", "Apple Inc.")


def test_the_portfolio_answers_while_the_lookup_still_runs(late, db):
    prov, _ = late
    prov.ready, prov.gate = True, threading.Event()
    app = create_app(db, prov, serve_web=False, background=True)     # no `with`: the scheduler does not start
    got = TestClient(app).get("/api/portfolio").json()
    assert {h["sector"] for h in got["holdings"]} == {None}          # answered; the lookup waits at the gate
    prov.gate.set()
    for th in [t for t in threading.enumerate() if t.name == "sector-retry"]:
        th.join(20)
    assert sorted(sectors(app.state.portfolio).values(), key=str) == [None, "Technology"]     # one per refresh


def test_the_stock_page_fills_in_the_sector_it_shows(late, db, monkeypatch):
    prov, pf = late
    monkeypatch.setattr("invest.stock.detail", lambda t, q: {"ticker": t, "sector": "Technology", "industry": "Phones", "kind": "stock"})
    assert TestClient(create_app(db, prov, serve_web=False, background=False)).get("/api/stock/AAPL").status_code == 200
    assert sectors(pf) == {"AAPL": "Technology", "NVDA": None}
