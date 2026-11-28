"""Government contracts on the stock page (USAspending.gov). Offline: saved answers only.
The same fixture is the phone's (web/src/local/gov.fixture.json on the Phone branch): same inputs, same outputs."""
import datetime as dt
import json
from pathlib import Path

from fastapi.testclient import TestClient

from invest.app import create_app
from invest.tools import gov

FX = json.loads((Path(__file__).parent / "contracts_fixture.json").read_text(encoding="utf-8"))
TODAY = dt.date.fromisoformat(FX["today"])


def test_contracts_pick_one_recipient_by_legal_name_and_parent():
    for k, v in FX["recipients"].items():
        assert gov.pick_recipient(v["company"], v["results"]) == FX["picks"][k]
    p = FX["picks"]
    assert p["parent"]["how"] == "parent" and "AAAAAAAAAAA4" not in p["parent"]["ueis"]     # "... SERVICES LLC" is another name
    assert p["name"]["how"] == "name" and p["none"] is None                                  # "PINEAPPLE ..." never matches Apple
    assert gov.ambiguous(p["name"], ["OH", "TX"]) and not gov.ambiguous(p["name"], ["OH", "OH"])
    assert FX["ambiguous"] == {"same_state": False, "two_states": True, "small_second": False}


def test_contracts_add_up_per_year_and_agency_and_flag_the_year_still_reported():
    a = FX["answers"]
    out = gov.shape_contracts(FX["picks"]["parent"], a["years"], a["agencies"], a["award"], TODAY)
    assert out == FX["contracts_out"]
    assert [y["fy"] for y in out["years"]] == [2022, 2023, 2024, 2025, 2026] and out["years"][-1]["still_reported"]
    assert out["years"][3]["amount"] == 425.5 and out["agencies"][0] == {"name": "Department of Defense", "amount": 1000.0}
    early = gov.shape_contracts(FX["picks"]["parent"], a["years"], a["agencies"], {"results": []}, dt.date(2027, 2, 1))
    assert early == FX["contracts_early"] and "still_reported" not in early["years"][-1] and early["largest"] is None
    assert gov.shape_contracts(FX["picks"]["parent"], [{"results": []}], [], {"results": []}, TODAY) is None
    assert gov.broken(FX["broken"]["years"]) is FX["broken"]["out"] is True


def test_contracts_fail_closed_when_usaspending_ignores_a_filter(monkeypatch):
    class R:
        status_code = 200

        def raise_for_status(self):
            pass

        def json(self):
            return {"results": [], "messages": ["The following filters from the request were not used: {'recipient_id'}."]}
    monkeypatch.setattr(gov.httpx, "post", lambda *a, **k: R())
    try:
        gov._post_checked("/search/spending_by_award/", {})
        raise AssertionError("an ignored filter must not pass")
    except ValueError:
        pass


def test_the_endpoint_answers_null_when_there_is_nothing_or_the_source_is_down(db, provider, monkeypatch):
    monkeypatch.setattr(gov, "stock_contracts", lambda name: None)
    c = TestClient(create_app(db, provider, serve_web=False, background=False))
    assert c.get("/api/stock/AAPL/contracts", params={"name": "Apple Inc."}).json() == {"contracts": None}

    def down(name):
        raise ConnectionError("offline")
    monkeypatch.setattr(gov, "stock_contracts", down)
    assert c.get("/api/stock/AAPL/contracts", params={"name": "Apple Inc."}).json() == {"contracts": None, "error": "ConnectionError"}
