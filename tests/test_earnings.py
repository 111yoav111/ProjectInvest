"""Earnings digest (offline): two sample results press releases through the filing reader."""
from __future__ import annotations

import pytest

from invest.disclosures import sec
from invest.tools import earnings

CONTACT = {"sources": {"sec_contact_name": "Test User", "sec_contact_email": "test" + "@" + "example.org"}}
CIK = 1045810
BASE = f"https://www.sec.gov/Archives/edgar/data/{CIK}"

NOW = """<html><body>
<p>NVIDIA Announces Financial Results for Third Quarter Fiscal 2027</p>
<p>Record revenue of $57.0 billion, up 22% from Q2 and up 62% from a year ago.</p>
<p>GAAP earnings per diluted share for the quarter were $1.30, up 67% from a year ago.</p>
<p>The company now expects full-year fiscal 2027 capital expenditures of $2.0 billion.</p>
<p><b>Outlook</b></p>
<p>NVIDIA&#8217;s outlook for the fourth quarter of fiscal 2027 is as follows:</p>
<ul><li>Revenue is expected to be $65.0 billion, plus or minus 2%.</li>
<li>GAAP and non-GAAP gross margins are expected to be 74.8% and 75.0%, respectively, plus or minus 50 basis points.</li></ul>
<p>Forward-Looking Statements</p>
<p>Certain statements in this press release including, but not limited to, statements as to: expectations of revenue of $99 billion
are forward-looking statements that are subject to risks and uncertainties.</p>
</body></html>"""

BEFORE = """<html><body>
<p>Revenue of $46.7 billion, up 6% from Q1.</p>
<p>The company expects full-year fiscal 2027 capital expenditures of $1.5 billion.</p>
<p>Outlook</p>
<p>NVIDIA&#8217;s outlook for the third quarter of fiscal 2027 is as follows:</p>
<p>&#8226; Revenue is expected to be $54.0 billion, plus or minus 2%.</p>
<p>&#8226; GAAP and non-GAAP gross margins are expected to be 73.3% and 73.5%, respectively, plus or minus 50 basis points.</p>
<p>&#8226; GAAP operating expenses are expected to be approximately $5.9 billion.</p>
</body></html>"""


def index(acc: str) -> str:
    return (f'<table><tr><td>1</td><td>8-K</td><td><a href="/Archives/edgar/data/{CIK}/{acc}/k.htm">k.htm</a></td><td>8-K</td></tr>'
            f'<tr><td>2</td><td>PRESS RELEASE</td><td><a href="/Archives/edgar/data/{CIK}/{acc}/pr.htm">pr.htm</a></td><td>EX-99.1</td></tr></table>')


SUB = {"name": "NVIDIA CORP", "filings": {"recent": {
    "form": ["8-K", "10-Q", "8-K"], "accessionNumber": ["0001045810-26-000200", "0001045810-26-000190", "0001045810-26-000120"],
    "filingDate": ["2026-11-19", "2026-11-19", "2026-08-27"], "reportDate": ["2026-11-19", "2026-10-26", "2026-08-27"],
    "acceptanceDateTime": ["2026-11-19T21:20:11.000Z", "", "2026-08-27T20:20:00.000Z"],
    "items": ["2.02,9.01", "", "2.02,9.01"], "primaryDocument": ["k.htm", "q.htm", "k.htm"]}}}


@pytest.fixture
def docs(monkeypatch):
    urls = {"https://www.sec.gov/files/company_tickers.json": {"0": {"cik_str": CIK, "ticker": "NVDA"}},
            f"https://data.sec.gov/submissions/CIK{CIK:010d}.json": SUB,
            f"{BASE}/000104581026000200/0001045810-26-000200-index.htm": index("000104581026000200"),
            f"{BASE}/000104581026000200/pr.htm": NOW,
            f"{BASE}/000104581026000120/0001045810-26-000120-index.htm": index("000104581026000120"),
            f"{BASE}/000104581026000120/pr.htm": BEFORE}

    def get(url, ua, kind="json"):
        if url not in urls:
            raise RuntimeError(f"404 {url}")
        return urls[url]
    monkeypatch.setattr(sec, "_get", get)
    monkeypatch.setattr(sec, "_cache", {})
    return urls


def by(rows, metric):
    return next(r for r in rows if r["metric"] == metric)


def test_guidance_is_quoted_with_period_and_units_and_compared(docs):
    d = earnings.digest("NVDA", CONTACT)
    assert d["current"]["press_release"].endswith("000104581026000200/pr.htm") and d["prior"]["filed"] == "2026-08-27"
    rev = by(d["guidance"], "revenue")
    assert rev["quote"] == "Revenue is expected to be $65.0 billion, plus or minus 2%."           # exact, as written
    assert rev["period"] == "fourth quarter of fiscal 2027" and rev["period_from"] == "the Outlook lead-in"
    assert rev["values"] == [{"v": 65.0, "unit": "USD billion"}, {"v": 2.0, "unit": "%"}]
    assert rev["change"].startswith("new period") and rev["prior"]["period"] == "third quarter of fiscal 2027"
    assert rev["vs_prior_guide_pct"] == 20.4
    gm = by(d["guidance"], "gross margin")
    assert gm["basis"] == "GAAP and non-GAAP" and gm["vs_prior_guide_pts"] == 1.5                 # points, not a % of a %
    capex = by(d["guidance"], "capital expenditures")
    assert capex["change"] == "raised" and capex["period"] == "full-year fiscal 2027"              # same period: a direction
    assert [x["metric"] for x in d["no_longer_guided"]] == ["operating expenses"]


def test_results_and_boilerplate(docs):
    d = earnings.digest("NVDA", CONTACT)
    assert d["headline"][0].startswith("Record revenue of $57.0 billion")
    assert not any("99 billion" in g["quote"] for g in d["guidance"])                              # safe-harbor text is not guidance
    assert "data_gaps" not in d


def test_missing_press_release_is_a_data_gap(docs):
    docs[f"{BASE}/000104581026000120/0001045810-26-000120-index.htm"] = "<table></table>"
    d = earnings.digest("NVDA", CONTACT)
    assert any("no Exhibit 99" in g for g in d["data_gaps"])
    assert all(g["change"].startswith("new") for g in d["guidance"])


def test_periods_normalize():
    n = earnings.norm_period
    assert n("fourth quarter of fiscal 2027") == n("Q4 FY27") == "Q4 FY2027"
    assert n("full-year fiscal 2027") == "FY2027" and n(None) is None
