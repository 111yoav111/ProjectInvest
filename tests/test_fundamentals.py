"""Ten years of yearly figures (fundamentals.py), offline. The samples in fundamentals_fixture.json are in the real
files' shape with values as filed; the phone's port (web/src/local/fundamentals.ts) is tested against the same file."""
import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from invest import fundamentals as fm
from invest.app import create_app
from invest.disclosures import sec
from invest.tools import fundamentals_check as fc

FIX = json.loads((Path(__file__).parent / "fundamentals_fixture.json").read_text(encoding="utf-8"))
CF, YH, EXP = FIX["companyfacts"], FIX["yahoo"], FIX["expected"]
CONTACT = {"sources": {"sec_contact_name": "Test", "sec_contact_email": "test@example.org"}}
NO_CONTACT = {"sources": {"sec_contact_name": "", "sec_contact_email": ""}}


def ends(fig):
    return [(p["end"], p["value"]) for p in fig["points"]]


@pytest.fixture(autouse=True)
def fresh_cache():
    fm._cache.clear()
    yield
    fm._cache.clear()


@pytest.mark.parametrize("name", sorted(CF))
def test_parse_matches_fixture(name):
    assert fm.parse_companyfacts(CF[name]) == EXP["companyfacts"][name]


def test_yahoo_and_merge_match_fixture():
    assert fm.parse_yahoo(YH["tsmc"]) == EXP["yahoo"]["tsmc"]
    assert fm.merge(fm.parse_companyfacts(CF["tsmc"]), fm.parse_yahoo(YH["tsmc"])) == EXP["merge"]["tsmc"]
    assert fm.merge(fm.parse_companyfacts(CF["apple"]), None) == EXP["merge"]["apple_no_yahoo"]


def test_one_tag_per_figure_and_years_only():
    a = fm.parse_companyfacts(CF["apple"])["figures"]
    rev = a["revenue"]
    assert rev["tag"] == "us-gaap:RevenueFromContractWithCustomerExcludingAssessedTax"      # the newer tag, alone
    assert [e for e, _ in ends(rev)] == ["2023-09-30", "2024-09-28", "2025-09-27", "2026-09-26"]
    assert 265595000000 not in [v for _, v in ends(rev)]                                     # the old tag's years stay out
    assert 102466000000 not in [v for _, v in ends(rev)]                                     # a quarter is not a year
    assert all(p["form"] == "10-K" and p["url"].endswith("-index.htm") for p in rev["points"])
    assert rev["points"][-1]["accn"] == "0000320193-26-000026" and rev["source"] == "SEC"
    assert [e for e, _ in ends(a["cash"])] == ["2024-09-28", "2025-09-27", "2026-09-26"]   # year ends only (no 10-Q, no stray date)
    assert ends(a["fcf"]) == [("2025-09-27", 111482000000 - 12715000000), ("2026-09-26", 120000000000 - 14000000000)]


def test_latest_filing_wins_restatements_and_splits():
    b = fm.parse_companyfacts(CF["berkshire"])["figures"]
    assert ends(b["revenue"])[0] == ("2022-12-31", 302020000000)          # as restated a year later
    assert ends(b["net_income"])[0] == ("2022-12-31", -22759000000)
    assert ends(b["buybacks"]) == [("2023-12-31", 9172000000)]            # the 10-K/A filed later
    assert "cash" not in b                                                # another currency: left out, not converted
    n = fm.parse_companyfacts(CF["nvidia"])["figures"]
    assert ends(n["eps"])[0] == ("2024-01-28", 1.19)                      # per share after the 10-for-1 split, as refiled
    assert ends(n["shares"])[0] == ("2024-01-28", 24940000000)


def test_foreign_filer_own_currency_and_stale_sec_goes_to_yahoo():
    t = fm.parse_companyfacts(CF["tsmc"])
    assert t["currency"] == "TWD" and t["figures"]["revenue"]["unit"] == "TWD"
    y = fm.parse_yahoo(YH["tsmc"])
    assert "cash" not in y["figures"] and y["figures"]["buybacks"]["points"][0]["value"] == 1e9   # USD cash left out; buybacks positive
    m = fm.merge(t, y)
    assert m["figures"]["revenue"]["source"] == "Yahoo"                  # the SEC's newest year is a year behind
    assert m["source"] == "Yahoo" and m["currency"] == "TWD"


def test_merge_keeps_sec_when_current_and_fills_gaps_from_yahoo():
    s = fm.parse_companyfacts(CF["berkshire"])
    yahoo = {"currency": "USD", "figures": {
        "revenue": {"label": "Revenue", "source": "Yahoo", "tag": "yahoo:annualTotalRevenue", "unit": "USD", "points": [{"end": "2023-12-31", "value": 439e9}]},
        "eps": {"label": "EPS (diluted)", "source": "Yahoo", "tag": "yahoo:annualDilutedEPS", "unit": "USD/shares", "points": [{"end": "2023-12-31", "value": 44.27}]}}}
    m = fm.merge(s, yahoo)
    assert m["figures"]["revenue"]["source"] == "SEC" and ends(m["figures"]["revenue"])[-1] == ("2023-12-31", 364482000000)
    assert m["figures"]["eps"]["source"] == "Yahoo"                     # the SEC has no undimensioned EPS: Yahoo fills
    assert m["source"] == "SEC + Yahoo" and m["last_filed"] == "2024-03-15"


def _fake_sec(monkeypatch, doc, calls):
    monkeypatch.setattr(sec, "cik", lambda t, ua: doc["cik"])

    def get(url, ua, kind="json"):
        calls.append(url)
        assert ua == "Test test@example.org" and url.endswith(f"CIK{doc['cik']:010d}.json")
        return doc
    monkeypatch.setattr(sec, "_get", get)


def test_annual_with_contact_reads_the_sec_once_a_day(monkeypatch):
    calls: list[str] = []
    _fake_sec(monkeypatch, CF["apple"], calls)
    monkeypatch.setattr(fm, "yahoo_annual", lambda t: {"currency": "USD", "figures": {}})
    a = fm.annual("AAPL", CONTACT)
    assert a["source"] == "SEC" and a["cik"] == 320193 and a["figures"]["revenue"]["points"][-1]["value"] == 478834000000
    assert a["last_filed"] == "2026-11-03" and not a["notes"]
    fm.annual("AAPL", CONTACT)
    assert len(calls) == 1                                                # kept in memory


def test_annual_without_contact_uses_yahoo_and_says_so(monkeypatch):
    monkeypatch.setattr(sec, "_get", lambda *a, **k: pytest.fail("no SEC request without a contact"))
    monkeypatch.setattr(fm, "yahoo_annual", lambda t: fm.parse_yahoo(YH["tsmc"]))
    a = fm.annual("TSM", NO_CONTACT)
    assert a["source"] == "Yahoo" and "SEC contact" in a["notes"][0]


def test_annual_sec_failure_falls_back_and_nothing_at_all_is_an_error(monkeypatch):
    monkeypatch.setattr(sec, "cik", lambda t, ua: 1)
    monkeypatch.setattr(sec, "_get", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("timeout")))
    monkeypatch.setattr(fm, "yahoo_annual", lambda t: fm.parse_yahoo(YH["tsmc"]))
    assert "did not answer" in fm.annual("TSM", CONTACT)["notes"][0]
    fm._cache.clear()
    monkeypatch.setattr(fm, "yahoo_annual", lambda t: {"currency": None, "figures": {}})
    with pytest.raises(KeyError):
        fm.annual("TSM", CONTACT)


def test_api_endpoint(db, provider, monkeypatch):
    monkeypatch.setattr(fm, "yahoo_annual", lambda t: fm.parse_yahoo(YH["tsmc"]))
    c = TestClient(create_app(db, provider, serve_web=False, background=False))
    r = c.get("/api/stock/TSM/financials").json()
    assert r["ticker"] == "TSM" and r["figures"]["revenue"]["points"][-1]["end"] == "2025-12-31"


def test_check_compares_by_fiscal_year_end():
    s = {"revenue": [{"end": "2024-01-28", "value": 100.0}, {"end": "2025-01-26", "value": 200.0}],
         "eps": [{"end": "2025-01-26", "value": 2.0}]}
    y = {"revenue": [{"end": "2024-01-31", "value": 100.0}, {"end": "2025-01-31", "value": 210.0}]}
    out = fc.compare(s, y, 4)
    assert out["revenue"]["agree"] == "1/2" and out["revenue"]["max_abs_diff_pct"] == 5.0
    assert out["eps"]["agree"] == "0/1" and out["eps"]["years"][0]["yahoo"] is None
    assert fc._near([{"end": "2025-03-01", "value": 1}], "2025-01-26") is None     # over 15 days apart: not the same year


def test_check_with_reference_file(tmp_path, monkeypatch):
    ref = tmp_path / "ref.json"
    ref.write_text(json.dumps({"TSM": {"revenue": {"2024-12-31": 2894307700000}}}), encoding="utf-8")
    monkeypatch.setattr(fm, "yahoo_annual", lambda t: fm.parse_yahoo(YH["tsmc"]))
    r = fc.check(["TSM"], NO_CONTACT, 4, str(ref))
    assert r["summary"]["revenue"] == {"agree": 1, "of": 1} and not r["contact_used"]
    with pytest.raises(sec.NeedsContact):
        fc.check(["TSM"], NO_CONTACT, 4)
