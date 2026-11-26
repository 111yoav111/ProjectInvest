"""Whale alerts and big investors (disclosures/whales.py): only what the filings say, offline with fixed samples."""
from __future__ import annotations

import datetime as dt

from invest.disclosures import whales

FORM4 = """<?xml version="1.0"?>
<ownershipDocument>
  <issuer><issuerCik>0000797468</issuerCik><issuerName>OCCIDENTAL PETROLEUM CORP</issuerName><issuerTradingSymbol>OXY</issuerTradingSymbol></issuer>
  <reportingOwner><reportingOwnerId><rptOwnerName>BERKSHIRE HATHAWAY INC</rptOwnerName></reportingOwnerId>
    <reportingOwnerRelationship><isTenPercentOwner>1</isTenPercentOwner></reportingOwnerRelationship></reportingOwner>
  <nonDerivativeTable>
    <nonDerivativeTransaction><securityTitle><value>Common Stock</value></securityTitle>
      <transactionDate><value>2026-11-24</value></transactionDate><transactionCoding><transactionCode>P</transactionCode></transactionCoding>
      <transactionAmounts><transactionShares><value>1000000</value></transactionShares><transactionPricePerShare><value>50</value></transactionPricePerShare>
        <transactionAcquiredDisposedCode><value>A</value></transactionAcquiredDisposedCode></transactionAmounts>
      <postTransactionAmounts><sharesOwnedFollowingTransaction><value>265000000</value></sharesOwnedFollowingTransaction></postTransactionAmounts>
      <ownershipNature><directOrIndirectOwnership><value>D</value></directOrIndirectOwnership></ownershipNature></nonDerivativeTransaction>
    <nonDerivativeTransaction><securityTitle><value>Common Stock</value></securityTitle>
      <transactionDate><value>2026-11-25</value></transactionDate><transactionCoding><transactionCode>P</transactionCode></transactionCoding>
      <transactionAmounts><transactionShares><value>500000</value></transactionShares><transactionPricePerShare><value>52</value></transactionPricePerShare>
        <transactionAcquiredDisposedCode><value>A</value></transactionAcquiredDisposedCode></transactionAmounts>
      <postTransactionAmounts><sharesOwnedFollowingTransaction><value>265500000</value></sharesOwnedFollowingTransaction></postTransactionAmounts>
      <ownershipNature><directOrIndirectOwnership><value>D</value></directOrIndirectOwnership></ownershipNature></nonDerivativeTransaction>
    <nonDerivativeTransaction><securityTitle><value>Common Stock</value></securityTitle>
      <transactionDate><value>2026-11-25</value></transactionDate><transactionCoding><transactionCode>G</transactionCode></transactionCoding>
      <transactionAmounts><transactionShares><value>9000000</value></transactionShares><transactionPricePerShare><value>52</value></transactionPricePerShare>
        <transactionAcquiredDisposedCode><value>D</value></transactionAcquiredDisposedCode></transactionAmounts>
      <postTransactionAmounts><sharesOwnedFollowingTransaction><value>256500000</value></sharesOwnedFollowingTransaction></postTransactionAmounts>
      <ownershipNature><directOrIndirectOwnership><value>D</value></directOrIndirectOwnership></ownershipNature></nonDerivativeTransaction>
  </nonDerivativeTable>
</ownershipDocument>"""


def test_a_form4_becomes_one_whale_row_per_side_and_only_open_market_trades_count():
    rows = whales.whale_rows(FORM4, "https://www.sec.gov/x-index.htm", "2026-11-26")
    assert len(rows) == 1                                   # the gift (code G) is not a trade
    r = rows[0]
    assert (r["side"], r["ticker"], r["company"], r["who"]) == ("buy", "OXY", "Occidental Petroleum Corp", "Berkshire Hathaway Inc")
    assert r["value"] == 1_000_000 * 50 + 500_000 * 52 and r["shares"] == 1_500_000
    assert r["price"] == round(76_000_000 / 1_500_000, 4) and r["date"] == "2026-11-25" and r["famous"] and r["role"] == "10% owner"
    assert whales.whale_rows(FORM4, "u", "2026-11-26", min_value=100_000_000) == []      # under the threshold: not a whale


def test_a_13d_hit_names_the_filer_and_the_listed_company():
    h = {"_id": "0001193125-26-000001:primary_doc.xml",
         "_source": {"form": "SCHEDULE 13D/A", "file_date": "2026-11-26", "adsh": "0001193125-26-000001",
                     "display_names": ["ICAHN CARL C  (CIK 0000921669)", "XYZ CORP  (XYZ, XYZW)  (CIK 0000012345)"]}}
    assert whales.stake_row(h, None) is None                              # no SUBJECT COMPANY read: no row, never a guess
    r = whales.stake_row(h, 12345)
    assert r == {"kind": "stake", "form": "13D", "amended": True, "who": "Icahn Carl C", "famous": True, "ticker": "XYZ",
                 "company": "Xyz Corp", "filed": "2026-11-26", "date": "2026-11-26",
                 "url": "https://www.sec.gov/Archives/edgar/data/12345/000119312526000001/0001193125-26-000001-index.htm"}
    assert whales.stake_row({"_source": {"form": "SC 13G", "display_names": ["SOMEONE  (CIK 0000000001)"]}}, 1) is None   # no listed company


HEADER = """<html><body><pre>&lt;SEC-HEADER&gt;0001193125-26-000001.hdr.sgml : 20261126
&lt;FILED-BY&gt;
&lt;COMPANY-DATA&gt;
&lt;CONFORMED-NAME&gt;BERKSHIRE HATHAWAY INC
&lt;CIK&gt;0001067983
&lt;/COMPANY-DATA&gt;
&lt;/FILED-BY&gt;
&lt;SUBJECT-COMPANY&gt;
&lt;COMPANY-DATA&gt;
&lt;CONFORMED-NAME&gt;OCCIDENTAL PETROLEUM CORP /DE/
&lt;CIK&gt;0000797468
&lt;/COMPANY-DATA&gt;
&lt;/SUBJECT-COMPANY&gt;</pre></body></html>"""


def test_a_listed_filer_is_never_taken_for_the_company_its_stake_is_in():
    # Berkshire has a ticker too: the header's SUBJECT COMPANY decides, not "the name with a ticker"
    h = {"_id": "0001193125-26-000001:x.htm",
         "_source": {"form": "SC 13G", "file_date": "2026-11-26", "adsh": "0001193125-26-000001",
                     "display_names": ["BERKSHIRE HATHAWAY INC  (BRK-B, BRK-A)  (CIK 0001067983)", "OCCIDENTAL PETROLEUM CORP  (OXY)  (CIK 0000797468)"]}}
    assert whales.subject_cik(HEADER) == 797468
    r = whales.stake_row(h, whales.subject_cik(HEADER))
    assert (r["ticker"], r["company"], r["who"], r["famous"]) == ("OXY", "Occidental Petroleum Corp", "Berkshire Hathaway Inc", True)


def test_names_read_well_but_keep_what_a_title_case_would_break():
    n = whales.nice_name
    assert [n("AT&T INC"), n("3M CO"), n("BERKSHIRE HATHAWAY INC"), n("APPLE INC."), n("ABC HOLDINGS LLC"), n("D.E. SHAW & CO"), n("McDonald Jane")] == \
        ["AT&T Inc", "3M Co", "Berkshire Hathaway Inc", "Apple Inc.", "Abc Holdings LLC", "D.E. Shaw & Co", "McDonald Jane"]


def test_well_known_names_match_whole_words_only():
    assert whales.famous("BUFFETT WARREN E") and whales.famous("Bill & Melinda Gates Foundation Trust")
    assert not whales.famous("Melinda Smith") and not whales.famous("Warren Buffetts Cafe LLC") and not whales.famous("Cohen Steven R")


def test_joint_filers_are_all_named_and_one_trade_filed_twice_is_one_row():
    joint = FORM4.replace("</reportingOwner>", "</reportingOwner><reportingOwner><reportingOwnerId><rptOwnerName>BUFFETT WARREN E</rptOwnerName></reportingOwnerId>"
                          "<reportingOwnerRelationship><isOther>1</isOther><otherText>Controlling person</otherText></reportingOwnerRelationship></reportingOwner>", 1)
    r = whales.whale_rows(joint, "u", "2026-11-26")[0]
    assert (r["who"], r["role"], r["joint"], r["value"]) == ("Berkshire Hathaway Inc, Buffett Warren E", "10% owner, Controlling person", True, 76_000_000)
    a, b = dict(r, who="Fund A LP", joint=False, famous=False, url="1"), dict(r, who="Owner B", joint=False, famous=True, url="2")
    m = whales.merged([a, b])
    assert len(m) == 1 and m[0]["who"] == "Fund A LP, Owner B" and m[0]["famous"]


def test_share_classes_are_never_added_together():
    two = FORM4.replace("<value>Common Stock</value></securityTitle>\n      <transactionDate><value>2026-11-25</value></transactionDate><transactionCoding><transactionCode>P",
                        "<value>Class C Stock</value></securityTitle>\n      <transactionDate><value>2026-11-25</value></transactionDate><transactionCoding><transactionCode>P", 1)
    rows = whales.whale_rows(two, "u", "2026-11-26")
    assert sorted((r["security"], r["value"]) for r in rows) == [("Class C Stock", 26_000_000), ("Common Stock", 50_000_000)]


def test_a_partial_search_answer_is_an_error_not_an_empty_day():
    import pytest
    with pytest.raises(RuntimeError):
        whales.hits({"timed_out": True, "hits": {"hits": []}})
    assert whales.hits({"hits": {"total": {"value": 2}, "hits": [{}, {}]}})[0] == 2


def test_business_days_skip_the_weekend():
    assert whales.business_days(dt.date(2026, 11, 30), 3) == ["2026-11-30", "2026-11-27", "2026-11-26"]     # Mon, Fri, Thu


TABLE = """<?xml version="1.0"?>
<informationTable xmlns="http://www.sec.gov/edgar/document/thirteenf/informationtable">
  <infoTable><nameOfIssuer>APPLE INC</nameOfIssuer><titleOfClass>COM</titleOfClass><cusip>037833100</cusip><value>{a}</value>
    <shrsOrPrnAmt><sshPrnamt>{sa}</sshPrnamt><sshPrnamtType>SH</sshPrnamtType></shrsOrPrnAmt></infoTable>
  <infoTable><nameOfIssuer>APPLE INC</nameOfIssuer><titleOfClass>COM</titleOfClass><cusip>037833100</cusip><value>100</value>
    <shrsOrPrnAmt><sshPrnamt>10</sshPrnamt><sshPrnamtType>SH</sshPrnamtType></shrsOrPrnAmt></infoTable>
  <infoTable><nameOfIssuer>BANK AMER CORP</nameOfIssuer><titleOfClass>COM</titleOfClass><cusip>060505104</cusip><value>{b}</value>
    <shrsOrPrnAmt><sshPrnamt>{sb}</sshPrnamt><sshPrnamtType>SH</sshPrnamtType></shrsOrPrnAmt></infoTable>
  {extra}
</informationTable>"""


def test_13f_rows_are_summed_per_security_and_changes_follow_the_shares():
    now = whales.parse_13f(TABLE.format(a=9900, sa=990, b=500, sb=50, extra=
        '<infoTable><nameOfIssuer>NEW CO</nameOfIssuer><titleOfClass>COM</titleOfClass><cusip>111111111</cusip><value>300</value>'
        '<shrsOrPrnAmt><sshPrnamt>30</sshPrnamt><sshPrnamtType>SH</sshPrnamtType></shrsOrPrnAmt><putCall>Put</putCall></infoTable>'))
    apple = next(r for r in now if r["cusip"] == "037833100")
    assert apple["value"] == 10_000 and apple["shares"] == 1000 and apple["name"] == "Apple Inc"
    split = whales.changes([dict(apple, shares=4000, value=11_000)], [apple])[0][0]
    assert (split["change"], split["split"], split["change_pct"]) == ("same", "4:1", None)        # a 4:1 split is not a buy
    bought = whales.changes([dict(apple, shares=4000, value=40_000)], [apple])[0][0]
    assert (bought["change"], bought["split"]) == ("added", None)     # two lines, one holding
    before = whales.parse_13f(TABLE.format(a=8000, sa=800, b=1000, sb=100, extra=
        '<infoTable><nameOfIssuer>OLD CO</nameOfIssuer><titleOfClass>COM</titleOfClass><cusip>222222222</cusip><value>70</value>'
        '<shrsOrPrnAmt><sshPrnamt>7</sshPrnamt><sshPrnamtType>SH</sshPrnamtType></shrsOrPrnAmt></infoTable>'))
    rows, gone = whales.changes(now, before)
    kind = {r["cusip"]: r["change"] for r in rows}
    assert kind == {"037833100": "added", "060505104": "reduced", "111111111": None}       # the put is not a holding change
    assert next(r for r in rows if r["cusip"] == "037833100")["change_pct"] == round((1000 / 810 - 1) * 100, 1)
    assert [g["cusip"] for g in gone] == ["222222222"] and gone[0]["change"] == "sold out"


def test_13f_values_before_2023_were_in_thousands():
    rows = whales.parse_13f(TABLE.format(a=1, sa=1, b=2, sb=1, extra=""), dollars=False)
    assert next(r for r in rows if r["cusip"] == "060505104")["value"] == 2000


def test_whales_need_the_users_own_contact():
    import pytest
    from invest.disclosures import sec
    with pytest.raises(sec.NeedsContact):
        whales.whales({"sources": {}})


def test_a_refresh_opens_only_new_filings_and_forgets_old_ones(monkeypatch):
    from invest.disclosures import sec
    from invest.disclosures.feed import Feed
    day = {"n": ["a1"]}

    def search(ua, forms, d, start):
        if forms != ["4"]:
            return 0, []
        hs = [{"_id": f"{a}:f.xml", "_source": {"form": "4", "ciks": ["1", "797468"], "file_date": d}} for a in day["n"]]
        return len(hs), hs
    opened = []
    monkeypatch.setattr(whales, "_search", search)
    monkeypatch.setattr(sec, "_get", lambda url, ua, kind="json": opened.append(url) or FORM4)
    monkeypatch.setattr(whales, "_f4", {})
    whales._read(Feed("t"), "ua", ["2026-11-26"])
    day["n"] = ["a1", "a2"]
    whales._read(Feed("t"), "ua", ["2026-11-26"])
    assert [u.split("/")[-2] for u in opened] == ["a1", "a2"]              # a1 was opened once
    day["n"] = ["a3"]
    whales._read(Feed("t"), "ua", ["2026-11-26"])
    assert set(whales._f4) == {"a3"}                                         # left the window: forgotten


def _cover(amend="", rows=2, total=0):
    a = f"<amendmentInfo><amendmentType>{amend}</amendmentType></amendmentInfo>" if amend else ""
    return (f'<edgarSubmission xmlns="http://www.sec.gov/edgar/thirteenffiler"><formData><coverPage>{a}</coverPage>'
            f"<summaryPage><tableEntryTotal>{rows}</tableEntryTotal><tableValueTotal>{total}</tableValueTotal></summaryPage></formData></edgarSubmission>")


def _row(name, cusip, value, shares):
    return (f"<infoTable><nameOfIssuer>{name}</nameOfIssuer><titleOfClass>COM</titleOfClass><cusip>{cusip}</cusip><value>{value}</value>"
            f"<shrsOrPrnAmt><sshPrnamt>{shares}</sshPrnamt><sshPrnamtType>SH</sshPrnamtType></shrsOrPrnAmt></infoTable>")


def _table(*rows):
    return '<informationTable xmlns="http://www.sec.gov/edgar/document/thirteenf/informationtable">' + "".join(rows) + "</informationTable>"


def test_a_fund_shows_its_latest_quarter_with_amendments_applied_and_checks_the_totals(monkeypatch):
    from invest.disclosures import sec
    files = {   # accession -> (cover, table file name, table)
        "a-1": (_cover(rows=2, total=30_000), "infotable.xml", _table(_row("APPLE INC", "037833100", 20_000, 100), _row("AT&amp;T INC", "00206R102", 10_000, 500))),
        "a-2": (_cover("NEW HOLDINGS", rows=1, total=5_000), "x1.xml", _table(_row("CHUBB LIMITED", "H1467J104", 5_000, 20))),
        "b-1": (_cover(rows=2, total=99), "t.xml", _table(_row("APPLE INC", "037833100", 15_000, 100), _row("HP INC", "40434L105", 3_000, 100))),
    }
    sub = {"name": "BERKSHIRE HATHAWAY INC", "filings": {"recent": {
        "form": ["13F-HR/A", "13F-HR", "10-K", "13F-HR"], "accessionNumber": ["a-2", "a-1", "k-1", "b-1"],
        "filingDate": ["2026-11-20", "2026-11-14", "2026-02-01", "2026-08-14"], "reportDate": ["2026-09-30", "2026-09-30", "", "2026-06-30"]}}}

    def get(url, ua, kind="json"):
        if "submissions" in url:
            return sub
        adsh = url.split("/")[-2]
        acc = next(a for a in files if a.replace("-", "") == adsh)
        cover, name, table = files[acc]
        if url.endswith("index.json"):
            return {"directory": {"item": [{"name": name}, {"name": "primary_doc.xml"}, {"name": f"{acc}-index.htm"}]}}
        return cover if url.endswith("primary_doc.xml") else table
    monkeypatch.setattr(sec, "_get", get)
    monkeypatch.setattr(sec, "_cached", lambda key, fn: fn())
    monkeypatch.setattr(whales, "_13f", {})
    d = whales.fund(1067983, {"sources": {"sec_contact_name": "Test Person", "sec_contact_email": "test@example.org"}})
    assert (d["name"], d["period"], d["previous_period"], d["filed"]) == ("Berkshire Hathaway Inc", "2026-09-30", "2026-06-30", "2026-11-14")
    assert [(h["name"], h["change"]) for h in d["holdings"]] == [("Apple Inc", "same"), ("AT&T Inc", "new"), ("Chubb Limited", "new")]
    assert d["total"] == 35_000 and d["holdings"][0]["weight"] == round(20_000 / 35_000 * 100, 2)
    assert d["amended_since"] == ["2026-11-20 (new holdings)"] and [g["name"] for g in d["sold_out"]] == ["Hp Inc"]
    assert d["warnings"] == []                    # the quarter before's wrong total is not this quarter's problem
    files["a-1"] = (_cover(rows=3, total=30_000),) + files["a-1"][1:]
    monkeypatch.setattr(whales, "_13f", {})
    assert "says 3 rows but its table has 2" in whales.fund(1067983, {"sources": {"sec_contact_name": "Test Person", "sec_contact_email": "test@example.org"}})["warnings"][0]


def test_stakes_are_read_through_their_header_and_unreadable_filings_are_counted(monkeypatch):
    from invest.disclosures import sec
    from invest.disclosures.feed import Feed
    stake = {"_id": "0001193125-26-000001:x.htm", "_source": {"form": "SC 13G", "file_date": "2026-11-26", "adsh": "0001193125-26-000001",
             "ciks": ["0001067983", "0000797468"],
             "display_names": ["BERKSHIRE HATHAWAY INC  (BRK-B, BRK-A)  (CIK 0001067983)", "OCCIDENTAL PETROLEUM CORP  (OXY)  (CIK 0000797468)"]}}
    broken = {"_id": "0000000002-26-000002:y.xml", "_source": {"form": "4", "ciks": ["2"], "file_date": "2026-11-26"}}
    monkeypatch.setattr(whales, "_search", lambda ua, forms, d, start: (1, [broken]) if forms == ["4"] else (1, [stake]))

    def get(url, ua, kind="json"):
        if url.endswith("-index-headers.html"):
            return HEADER
        raise RuntimeError("network")
    monkeypatch.setattr(sec, "_get", get)
    monkeypatch.setattr(whales, "_f4", {})
    f = Feed("t")
    whales._read(f, "ua", ["2026-11-26"])
    assert [(r["ticker"], r["who"]) for r in f.rows] == [("OXY", "Berkshire Hathaway Inc")]
    assert f.info["failed"] == 1


def test_a_past_day_read_in_full_is_not_searched_again(monkeypatch):
    from invest.disclosures import sec
    from invest.disclosures.feed import Feed
    asked = []
    monkeypatch.setattr(whales, "_search", lambda ua, forms, d, start: asked.append(d) or (0, []))
    monkeypatch.setattr(sec, "_get", lambda *a, **k: FORM4)
    monkeypatch.setattr(whales, "_days", {})
    whales._read(Feed("t"), "ua", ["2026-11-27", "2026-11-26"])
    whales._read(Feed("t"), "ua", ["2026-11-27", "2026-11-26"])
    assert asked.count("2026-11-26") == 2 and asked.count("2026-11-27") == 4        # two searches per day read: stakes, Form 4s
