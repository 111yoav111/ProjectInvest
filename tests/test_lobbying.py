"""Lobbying on the stock page (LDA.gov) and the House committee cross-link. Offline: saved answers only.
The same fixture is the phone's (web/src/local/lobbying.fixture.json on the Phone branch): same inputs, same outputs."""
import datetime as dt
import json
from pathlib import Path

from fastapi.testclient import TestClient

from invest.app import create_app
from invest.disclosures import lobbying as L

FX = json.loads((Path(__file__).parent / "lobbying_fixture.json").read_text(encoding="utf-8"))
TODAY = dt.date.fromisoformat(FX["lda"]["today"])


def _by_quarter():
    return {tuple(map(int, k.split("-"))): v for k, v in FX["lda"]["by_quarter"].items()}


def test_lobbying_counts_the_companys_own_report_once_and_its_firms_only_without_one():
    out = L.summarize(FX["lda"]["name"], _by_quarter(), TODAY)
    assert out == FX["lda_out"]
    q = {(x["year"], x["quarter"]): x for x in out["quarters"]}
    assert q[(2026, 3)]["amount"] == 1_230_000             # own expenses include its firms: the firm's $50K is not added
    assert q[(2026, 2)]["amount"] == 1_150_000             # the amendment replaced the first report
    assert q[(2026, 1)]["amount"] == 40_000                # no own report: the firms' income ("less than $5,000" = 0)
    assert out["total"] == 2_420_000 and out["client"] == "ACME DEFENSE SYSTEMS, INC."
    assert out["issues"][0]["label"] == "Defense" and "H.R.8800" in out["bills"]
    assert "cannot vouch" in out["disclaimer"] and out["retrieved"] == TODAY.isoformat()


def test_lobbying_matches_the_exact_registered_name_only():
    rows = _by_quarter()
    out = L.summarize(FX["lda"]["name"], rows, TODAY)
    assert out["reports"] == 5                             # "LAW FIRM ON BEHALF OF ACME ..." and the registration left out
    assert L.norm("Apple, Inc.") == L.norm("APPLE INC") and L.norm("Apple Inc.") != L.norm("Apple Hospitality REIT")
    assert L.summarize("Acme Defense", rows, TODAY) is None
    assert L.summarize(FX["lda"]["name"], {(2026, 3): []}, TODAY) is None     # nothing reported: no section at all


def test_lobbying_reads_the_api_page_by_page_through_one_gate():
    calls = []

    def get(path, params):
        calls.append((path, params["filing_year"], params["filing_period"], params["page"]))
        key = f"{params['filing_year']}-{list(L.PERIODS.values()).index(params['filing_period']) + 1}"
        rows = FX["lda"]["by_quarter"].get(key, [])
        return {"results": rows[:2] if params["page"] == 1 else rows[2:], "next": "more" if params["page"] == 1 and len(rows) > 2 else None}

    L._mem.clear()
    out = L.lobbying(FX["lda"]["name"], TODAY, get)
    assert out == FX["lda_out"]
    assert ("/filings/", 2026, "third_quarter", 2) in calls and len(calls) == 5
    assert L.lobbying(FX["lda"]["name"], TODAY, get) == out and len(calls) == 5      # kept in memory


def test_bills_and_quarters():
    assert L.bills_in(FX["bills"]["text"]) == FX["bills"]["out"]
    for day, qs in FX["quarters"].items():
        assert [list(x) for x in L.quarters(dt.date.fromisoformat(day))] == qs


def test_committee_overlap_puts_two_facts_side_by_side_for_the_member_in_the_seat():
    house = L.parse_members(FX["members_xml"])
    assert house["committees"]["AS00"] == "Armed Services" and house["seats"]["TX12"]["last"] == "Doe"
    out = L.overlap(FX["people"], FX["lda_out"]["issues"], house)
    assert out == FX["overlap_out"]
    assert [p["name"] for p in out] == ["Jane Doe"]        # Roe: no committee for the issues; Jones: not the seat's member


def test_the_endpoint_answers_null_when_there_is_nothing(db, provider, monkeypatch):
    monkeypatch.setattr(L, "lobbying", lambda name: None)
    c = TestClient(create_app(db, provider, serve_web=False, background=False))
    assert c.get("/api/stock/AAPL/lobbying", params={"name": "Apple Inc."}).json() == {"lobbying": None, "overlap": [], "partial": False}
