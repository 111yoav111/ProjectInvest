"""SEC filing reader (offline): sample filings, the SEC gate replaced by a dict of URLs."""
from __future__ import annotations

import pytest

from invest.disclosures import sec
from invest.tools import filing

CONTACT = {"sources": {"sec_contact_name": "Test User", "sec_contact_email": "test" + "@" + "example.org"}}
CIK = 1045810
BASE = f"https://www.sec.gov/Archives/edgar/data/{CIK}"

TOC = """<table><tr><td>Item 1.</td><td>Business</td><td>4</td></tr>
<tr><td>Item 1A.</td><td>Risk Factors</td><td>12</td></tr>
<tr><td>Item 1B.</td><td>Unresolved Staff Comments</td><td>30</td></tr>
<tr><td>Item 7.</td><td>Management's Discussion and Analysis</td><td>40</td></tr></table>"""


def ten_k(risks: list[str], mda: str = "Revenue was $130.5 billion, up 114%.") -> str:
    body = "".join(f"<p>{r}</p>" for r in risks)
    return f"""<html><head><title>10-K</title><style>p{{x:1}}</style></head><body>
<div style="display:none"><ix:header>Item 1A. hidden XBRL header text that must not show</ix:header></div>
<p>PART I</p>{TOC}
<p><b>Item 1.</b> <b>Business</b></p><p>We make accelerated computing platforms used in data centers and gaming.</p>
<p><b>Item 1A. Risk Factors</b></p>{body}
<p>Item 1B. Unresolved Staff Comments</p><p>None.</p>
<p>PART II</p><p>Item 7. Management&#8217;s Discussion and Analysis</p><p>{mda}</p>
<table><tr><td>Revenue</td><td>$</td><td>130,497</td><td>(</td><td>12</td><td>%)</td></tr></table>
</body></html>"""


R_OLD = ["Our products may contain defects which could adversely affect our reputation and our sales.",
         "Competition could adversely impact our market share and financial results in the markets we serve.",
         "Adverse economic conditions may harm our business, results of operations and financial condition.",
         "We depend on third parties to manufacture, assemble, package and test our products every quarter."]
R_NEW = [R_OLD[0], R_OLD[1].replace("financial results", "the financial results"),
         R_OLD[3], "New export controls on data center products to additional regions could reduce our revenue."]

TEN_Q = """<html><body><p>PART I. FINANCIAL INFORMATION</p><p>Item 1. Financial Statements</p><p>Balance sheet rows here, long enough to be the body.</p>
<p>Item 2. Management's Discussion and Analysis of Financial Condition and Results of Operations</p>
<p>Third quarter revenue was $57.0 billion, up 62% from a year ago, driven by data center demand.</p>
<p>Item 3. Quantitative and Qualitative Disclosures About Market Risk</p><p>No material changes.</p>
<p>PART II. OTHER INFORMATION</p><p>Item 1. Legal Proceedings</p><p>See Note 12 for legal proceedings.</p>
<p>Item 1A. Risk Factors</p><p>There have been no material changes to the risk factors in our annual report.</p>
<p>Item 6. Exhibits</p><p>31.1 Certification</p></body></html>"""

EIGHT_K = """<html><body><p>Item 2.02 Results of Operations and Financial Condition.</p>
<p>On November 19, 2026, the company issued a press release announcing its results. A copy is attached as Exhibit 99.1.</p>
<p>Item 9.01 Financial Statements and Exhibits.</p><p>99.1 Press release</p></body></html>"""

INDEX = f"""<table class="tableFile"><tr><th>Seq</th><th>Description</th><th>Document</th><th>Type</th><th>Size</th></tr>
<tr><td>1</td><td>8-K</td><td><a href="/Archives/edgar/data/{CIK}/000104581026000200/a8k.htm">a8k.htm</a></td><td>8-K</td><td>30</td></tr>
<tr><td>2</td><td>PRESS RELEASE</td><td><a href="/Archives/edgar/data/{CIK}/000104581026000200/ex991.htm">ex991.htm</a></td><td>EX-99.1</td><td>90</td></tr>
<tr><td>3</td><td>CFO COMMENTARY</td><td><a href="/Archives/edgar/data/{CIK}/000104581026000200/ex992.htm">ex992.htm</a></td><td>EX-99.2</td><td>40</td></tr></table>"""

PR = "<html><body><p>Record revenue of $57.0 billion.</p><p>Outlook</p><p>Revenue is expected to be $65.0 billion, plus or minus 2%.</p></body></html>"

SUB = {"name": "NVIDIA CORP", "filings": {"recent": {
    "form": ["8-K", "10-Q", "8-K", "10-K", "10-K/A", "10-K"],
    "accessionNumber": ["0001045810-26-000200", "0001045810-26-000190", "0001045810-26-000150", "0001045810-26-000100",
                        "0001045810-25-000099", "0001045810-25-000050"],
    "filingDate": ["2026-11-19", "2026-11-19", "2026-10-01", "2026-02-25", "2025-06-01", "2025-02-26"],
    "reportDate": ["2026-11-19", "2026-10-26", "2026-10-01", "2026-01-25", "2025-01-26", "2025-01-26"],
    "acceptanceDateTime": ["2026-11-19T16:20:00.000Z"] * 6,
    "items": ["2.02,9.01", "", "5.02", "", "", ""],
    "primaryDocument": ["a8k.htm", "q3.htm", "b8k.htm", "k26.htm", "ka.htm", "k25.htm"]}}}


@pytest.fixture
def docs(monkeypatch):
    urls = {"https://www.sec.gov/files/company_tickers.json": {"0": {"cik_str": CIK, "ticker": "NVDA"}},
            f"https://data.sec.gov/submissions/CIK{CIK:010d}.json": SUB,
            f"{BASE}/000104581026000100/k26.htm": ten_k(R_NEW),
            f"{BASE}/000104581025000050/k25.htm": ten_k(R_OLD),
            f"{BASE}/000104581026000190/q3.htm": TEN_Q,
            f"{BASE}/000104581026000200/a8k.htm": EIGHT_K,
            f"{BASE}/000104581026000200/0001045810-26-000200-index.htm": INDEX,
            f"{BASE}/000104581026000200/ex991.htm": PR}
    seen: list[str] = []

    def get(url, ua, kind="json"):
        assert ua == "Test User " + "test" + "@" + "example.org"      # always the user's own contact
        seen.append(url)
        if url not in urls:
            raise RuntimeError(f"404 {url}")
        return urls[url]
    monkeypatch.setattr(sec, "_get", get)
    monkeypatch.setattr(sec, "_cache", {})
    return urls, seen


def test_ten_k_risk_factors_from_the_body_not_the_table_of_contents(docs):
    r = filing.read("NVDA", "10-K", "risk", settings=CONTACT)
    assert r["filing"]["accession"] == "0001045810-26-000100" and r["filing"]["url"].endswith("/k26.htm")
    assert r["section"]["name"] == "Item 1A. Risk Factors"
    text = r["section"]["text"]
    assert "New export controls" in text and "Unresolved" not in text and "None." not in text
    assert "hidden XBRL" not in text and "data_gaps" not in r


def test_tables_keep_signs_and_units_and_mda_is_found(docs):
    r = filing.read("NVDA", "10-K", "7", settings=CONTACT)
    assert "$130.5 billion" in r["section"]["text"] and "Revenue | $130,497 | (12%)" in r["section"]["text"]
    assert r["section"]["name"].startswith("Item 7. Management")


def test_ten_q_parts_keep_their_items_apart(docs):
    mda = filing.read("NVDA", "10-Q", "mda", settings=CONTACT)
    assert mda["section"]["name"].startswith("Part I, Item 2.") and "$57.0 billion" in mda["section"]["text"]
    risk = filing.read("NVDA", "10-Q", "1A", settings=CONTACT)
    assert risk["section"]["name"] == "Part II, Item 1A. Risk Factors" and "no material changes" in risk["section"]["text"]
    legal = filing.read("NVDA", "10-Q", "legal", settings=CONTACT)
    assert "Note 12" in legal["section"]["text"] and "Balance sheet" not in legal["section"]["text"]


def test_eight_k_item_2_02_comes_with_its_press_release(docs):
    r = filing.read("NVDA", "8-K", "2.02", settings=CONTACT)
    assert r["filing"]["accession"] == "0001045810-26-000200"          # the 5.02 8-K is skipped
    assert r["exhibit"]["type"] == "EX-99.1" and r["exhibit"]["url"].endswith("/ex991.htm")
    assert "$65.0 billion, plus or minus 2%" in r["exhibit"]["text"]


def test_risk_factor_diff_lists_added_and_removed_paragraphs(docs):
    r = filing.read("NVDA", "10-K", "1A", do_diff=True, settings=CONTACT)
    d = r["diff"]
    assert r["prior_filing"]["accession"] == "0001045810-25-000050"     # the 10-K/A amendment is not "the filing before"
    assert d["added"] == [R_NEW[3]] and d["removed"] == [R_OLD[2]]
    assert d["counts"]["edited"] == 1 and d["counts"]["unchanged"] == 2


def test_sections_that_do_not_parse_go_to_data_gaps(docs):
    urls, _ = docs
    urls[f"{BASE}/000104581026000100/k26.htm"] = "<html><body><p>Scanned image, no text layer.</p></body></html>"
    r = filing.read("NVDA", "10-K", "1A", settings=CONTACT)
    assert "section" not in r and "not found" in r["data_gaps"][0] and r["data_gaps"][0].endswith("/k26.htm")
    r = filing.read("NVDA", "10-K", "1A", do_diff=True, settings=CONTACT)
    assert "diff" not in r and r["data_gaps"]


def test_no_contact_no_request(monkeypatch):
    called = []
    monkeypatch.setattr(sec, "_get", lambda *a, **k: called.append(a))
    with pytest.raises(ValueError, match="contact"):
        filing.read("NVDA", "10-K", "1A", settings={"sources": {}})
    assert not called


def test_long_sections_are_paged():
    lines = ["Item 1A. Risk Factors"] + [f"Risk paragraph number {i} with enough words to count as text." for i in range(200)] + ["Item 1B. None"]
    title, text = filing.section_text(lines, "10-K", "1A")
    assert title == "Risk Factors" and text.count("\n") == 199
