"""Insiders and officials are read smartly: one read per stock however many pages ask, reused from memory, and
officials' trades merged once per change and looked up per stock. Offline; nothing touches the disk."""
from __future__ import annotations

import threading
import time

from invest.disclosures import insiders, sec, service
from test_disclosures import FORM4

SETTINGS = {"sources": {"sec_contact_name": "Test", "sec_contact_email": "test@example.org"}}


def _reset():
    insiders._co.clear()
    insiders._flight.clear()


def test_one_read_per_stock_however_many_ask(monkeypatch):
    _reset()
    calls = []

    def slow(t, settings=None):
        calls.append(t)
        time.sleep(0.3)
        return {"insider_trades": [{"kind": "buy", "date": "2020-01-02"}], "gaps": [], "sources": {}}
    monkeypatch.setattr(insiders, "_company", slow)
    out: list = []
    ths = [threading.Thread(target=lambda: out.append(insiders.company("NVDA", SETTINGS))) for _ in range(4)]
    for th in ths:
        th.start()
    for th in ths:
        th.join()
    assert calls == ["NVDA"] and len(out) == 4                    # the box and the chart marks share one read
    insiders.company("NVDA", SETTINGS)
    assert calls == ["NVDA"]                                      # and the next visit is from memory
    out[0]["insider_trades"].append("changed by a caller")
    assert len(insiders.company("NVDA", SETTINGS)["insider_trades"]) == 1     # callers get copies
    insiders.company("AMD", SETTINGS)
    assert calls == ["NVDA", "AMD"]


def test_a_failed_source_is_retried_sooner(monkeypatch):
    _reset()
    calls = []
    monkeypatch.setattr(insiders, "_company", lambda t, s=None: calls.append(t) or {"insider_trades": [{"kind": "sell"}], "gaps": ["SEC Form 4 did not load"], "sources": {}})
    insiders.company("X", SETTINGS)
    key = next(iter(insiders._co))
    insiders._co[key] = (time.time() - insiders.CO_TTL_PARTIAL - 1, insiders._co[key][1])
    insiders.company("X", SETTINGS)
    assert calls == ["X", "X"]
    monkeypatch.setattr(insiders, "_company", lambda t, s=None: calls.append(t) or {"insider_trades": [], "institutions": [], "gaps": [], "sources": {}})
    insiders.company("EMPTY")
    insiders.company("EMPTY")
    assert calls.count("EMPTY") == 2                              # nothing found is not kept (try again next time)


def test_officials_merged_once_and_refreshed_when_a_source_changes(monkeypatch):
    monkeypatch.setattr(service.house, "stream", lambda y, f, workers=8: None)
    monkeypatch.setattr(service.oge, "stream", lambda f: None)
    year = 2026
    monkeypatch.setattr(service, "_stale", lambda f, y: False)
    monkeypatch.setattr(service, "_feeds", {})                     # this test's own feeds and cache
    monkeypatch.setattr(service, "_memo", {})
    f = service.feed("house", year)
    row = {"name": "A B", "district": "X", "asset": "Nvidia", "ticker": "NVDA", "type": "stock", "tx": "buy", "date": f"{year}-03-02",
           "notified": f"{year}-03-10", "filed": f"{year}-03-10", "amount": "$1,001 - $15,000", "amount_min": 1001, "amount_max": 15000,
           "owner": "self", "doc_id": "d1", "source": "u1", "chamber": "house"}
    f.add([row])
    merges = []
    real = service._dedupe
    monkeypatch.setattr(service, "_dedupe", lambda rows: merges.append(1) or real(rows))
    assert len(service.ticker("NVDA", [year])["trades"]) == 1
    assert len(service.ticker("NVDA", [year])["trades"]) == 1 and len(service.ticker("AMD", [year])["trades"]) == 0
    assert len(merges) == 1                                       # three stocks, one merge
    f.add([{**row, "ticker": "AMD", "doc_id": "d2", "source": "u2"}])
    assert len(service.ticker("AMD", [year])["trades"]) == 1 and len(merges) == 2     # a new report is seen at once


def test_a_filed_form4_is_read_once(monkeypatch):
    sec._cache.clear()
    sec._f4.clear()
    fetched = []

    def get(url, ua, kind="json"):
        if url.endswith("company_tickers.json"):
            return {"0": {"ticker": "NVDA", "cik_str": 1045810}}
        if "submissions" in url:
            return {"name": "NVIDIA", "filings": {"recent": {"form": ["4", "4"], "accessionNumber": ["0001-26-000001", "0001-26-000002"],
                                                             "primaryDocument": ["x/form4.xml", "x/form4.xml"], "filingDate": ["2026-03-02", "2026-03-01"]}}}
        fetched.append(url)
        return FORM4
    monkeypatch.setattr(sec, "_get", get)
    a = sec.insider_trades("NVDA", SETTINGS)
    sec._cache.clear()                                            # an hour later: the list of filings is read again ...
    b = sec.insider_trades("NVDA", SETTINGS)
    assert len(fetched) == 2 and a["rows"] == b["rows"]           # ... but each filing only once


def test_an_unreadable_form4_is_counted_and_asked_again(monkeypatch):
    sec._cache.clear()
    sec._f4.clear()
    fetched, broken = [], ["/000126000002/"]

    def get(url, ua, kind="json"):
        if url.endswith("company_tickers.json"):
            return {"0": {"ticker": "NVDA", "cik_str": 1045810}}
        if "submissions" in url:
            return {"name": "NVIDIA", "filings": {"recent": {"form": ["4", "4"], "accessionNumber": ["0001-26-000001", "0001-26-000002"],
                                                             "primaryDocument": ["x/form4.xml", "x/form4.xml"], "filingDate": ["2026-03-02", "2026-03-01"]}}}
        fetched.append(url)
        if any(b in url for b in broken):
            raise RuntimeError("timeout")
        return FORM4
    monkeypatch.setattr(sec, "_get", get)
    a = sec.insider_trades("NVDA", SETTINGS)
    assert (a["filings"], a["failed"]) == (2, 1) and a["rows"]           # counted, never shown as "no trades"
    broken.clear()
    b = sec.insider_trades("NVDA", SETTINGS)
    assert b["failed"] == 0 and len(fetched) == 3 and len(b["rows"]) == 2 * len(a["rows"])    # only the failed one again
    d = sec.recent_from("ABC", 42, {"form": ["4"], "accessionNumber": ["1"], "primaryDocument": ["f.xml"], "filingDate": ["2026-03-02"]},
                        "2026-03-01", lambda acc, doc: None)
    assert d["failed"] == 1 and d["buys"] == []
