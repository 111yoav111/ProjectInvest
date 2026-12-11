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


def test_a_13f_entry_that_cannot_be_read_is_counted_not_dropped_quietly():
    import xml.etree.ElementTree as ET
    bad = ('<infoTable><nameOfIssuer>ODD CO</nameOfIssuer><titleOfClass>COM</titleOfClass><cusip>333333333</cusip><value>n/a</value>'
           '<shrsOrPrnAmt><sshPrnamt>5</sshPrnamt><sshPrnamtType>SH</sshPrnamtType></shrsOrPrnAmt></infoTable>'
           '<infoTable><nameOfIssuer>COMMA CO</nameOfIssuer><titleOfClass>COM</titleOfClass><cusip>444444444</cusip><value>1,250</value>'
           '<shrsOrPrnAmt><sshPrnamt>2,000</sshPrnamt><sshPrnamtType>SH</sshPrnamtType></shrsOrPrnAmt></infoTable>')
    rows, entries, unread = whales.table_rows(ET.fromstring(TABLE.format(a=1, sa=1, b=2, sb=1, extra=bad)))
    assert (entries, unread) == (5, 1) and "333333333" not in {r["cusip"] for r in rows}
    assert next((r["value"], r["shares"]) for r in rows if r["cusip"] == "444444444") == (1250, 2000)   # thousands separators read
    plain = TABLE.format(a=1, sa=1, b=2, sb=1, extra="").replace(' xmlns="http://www.sec.gov/edgar/document/thirteenf/informationtable"', "")
    assert whales.parse_13f(plain) == whales.parse_13f(TABLE.format(a=1, sa=1, b=2, sb=1, extra=""))   # with or without a namespace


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


# ---------------------------------------------------------------- one position over the quarters (mirrored in whales.test.ts)
APPLE = "037833100"


def _pos(shares, value, cusip=APPLE, put_call=None):
    return {"name": "Apple Inc", "class": "COM", "cusip": cusip, "value": value, "shares": shares, "unit": "SH", "put_call": put_call}


HISTORY = [   # period, rows (None: the filing could not be read)
    ("2024-09-30", [_pos(10, 900, cusip="060505104")]),
    ("2024-12-31", [_pos(100, 20_000)]),
    ("2025-03-31", [_pos(150, 27_000)]),
    ("2025-06-30", [_pos(150, 30_000)]),
    ("2025-09-30", [_pos(600, 31_000)]),            # a 4:1 split: four times the shares, about the same value
    ("2025-12-31", None),
    ("2026-03-31", [_pos(450, 25_000)]),
    ("2026-06-30", [_pos(300, 18_000)]),
    ("2026-09-30", [_pos(50, 400, put_call="Put")]),  # only a put left: the shares were sold
]


def test_a_positions_history_marks_new_added_cut_sold_and_splits_and_never_guesses_across_a_gap():
    qs = whales.position_history([{"period": p, "filed": p, "rows": r} for p, r in reversed(HISTORY)], APPLE)
    assert [(q["period"], q["shares"], q["change"], q["change_pct"], q["split"]) for q in qs] == [
        ("2024-12-31", 100, "new", None, None), ("2025-03-31", 150, "added", 50.0, None), ("2025-06-30", 150, "same", None, None),
        ("2025-09-30", 600, "same", None, "4:1"), ("2025-12-31", None, None, None, None), ("2026-03-31", 450, None, None, None),
        ("2026-06-30", 300, "cut", -33.3, None), ("2026-09-30", 0, "sold", None, None)]
    assert [q["value"] for q in qs][-3:] == [25_000, 18_000, 0] and not qs[4]["read"]


def test_a_funds_position_history_is_read_in_the_background_with_amendments_applied(monkeypatch):
    from invest.disclosures import sec
    files = {
        "a-1": (_cover(rows=1, total=20_000), "infotable.xml", _table(_row("APPLE INC", APPLE, 20_000, 100))),
        "a-2": (_cover("RESTATEMENT", rows=1, total=24_000), "x1.xml", _table(_row("APPLE INC", APPLE, 24_000, 120))),
        "b-1": (_cover(rows=1, total=99), "t.xml", _table(_row("APPLE INC", APPLE, 15_000, 80))),
    }
    sub = {"name": "BERKSHIRE HATHAWAY INC", "filings": {"recent": {
        "form": ["13F-HR/A", "13F-HR", "13F-HR"], "accessionNumber": ["a-2", "a-1", "b-1"],
        "filingDate": ["2026-11-20", "2026-11-14", "2026-08-14"], "reportDate": ["2026-09-30", "2026-09-30", "2026-06-30"]}}}
    asked = []

    def get(url, ua, kind="json"):
        asked.append(url)
        if "submissions" in url:
            return sub
        acc = next(a for a in files if a.replace("-", "") == url.split("/")[-2])
        cover, name, table = files[acc]
        if url.endswith("index.json"):
            return {"directory": {"item": [{"name": name}, {"name": "primary_doc.xml"}]}}
        return cover if url.endswith("primary_doc.xml") else table
    monkeypatch.setattr(sec, "_get", get)
    monkeypatch.setattr(sec, "_cached", lambda key, fn: fn())
    monkeypatch.setattr(whales, "_13f", {})
    monkeypatch.setattr(whales, "_hist", {})
    me = {"sources": {"sec_contact_name": "Test Person", "sec_contact_email": "test@example.org"}}
    whales.fund_history(1067983, APPLE, me)
    whales._hist[1067983].wait()
    d = whales.fund_history(1067983, APPLE.lower(), me)
    assert not d["partial"] and (d["done"], d["total"], d["failed"]) == (2, 2, 0)
    assert [(q["period"], q["shares"], q["change"], q["change_pct"]) for q in d["quarters"]] == [
        ("2026-06-30", 80, None, None), ("2026-09-30", 120, "added", 50.0)]       # the restatement replaced the report
    assert d["amended"] == ["2026-11-20 (restatement)"] and "stated total differs" in d["warnings"][0]
    n = len(asked)
    whales.fund_history(1067983, "00206R102", me)                                  # another holding: nothing asked again
    assert len(asked) == n


def test_a_stocks_cusip_comes_from_the_13f_tables_only_when_the_name_is_unambiguous():
    rows = [_pos(1, 1), {**_pos(1, 1, cusip="060505104"), "name": "Bank Amer Corp"}]
    assert whales.issuer_key("Apple Inc.") == whales.issuer_key("APPLE INC") == "APPLE"
    assert whales.issuer_key("MOODYS CORP /DE/") == "MOODYS"
    assert whales.cusip_for("AAPL", "Apple Inc.", ["AAPL"], rows) == (APPLE, "")
    assert whales.cusip_for("BAC", "BANK OF AMERICA CORP /DE/", ["BAC", "BAC-PB", "BAC-WT"], rows)[0] is None   # abbreviated: no guess
    assert whales.cusip_for("GOOGL", "Alphabet Inc.", ["GOOGL", "GOOG"], [{**_pos(1, 1, cusip="02079K305"), "name": "Alphabet Inc"}])[1] == "several share classes"
    two = [_pos(1, 1), _pos(1, 1, cusip="037833999")]
    assert whales.cusip_for("AAPL", "Apple Inc.", ["AAPL"], two) == (None, "the filings disagree")
    for r in (rows, two):                                                   # the index built once gives the same answers
        assert whales.cusip_for("AAPL", "Apple Inc.", ["AAPL"], whales.by_issuer(r)) == whales.cusip_for("AAPL", "Apple Inc.", ["AAPL"], r)


def test_famous_funds_holding_a_stock_are_matched_by_cusip(monkeypatch):
    from invest.disclosures import sec
    tables = {1: [_pos(100, 20_000), {**_pos(5, 500, cusip="88160R101"), "name": "Tesla Inc"}], 2: [{**_pos(9, 90, cusip=APPLE), "name": "APPLE INC COM"}], 3: None}

    def fake_fund(cik, settings):
        if tables[cik] is None:
            raise RuntimeError("network")
        hs = [{**r, "weight": 50.0, "change": "new", "change_pct": None, "split": None} for r in tables[cik]]
        return {"cik": cik, "name": f"Fund {cik}", "period": "2026-09-30", "filed": "2026-11-14", "url": f"u{cik}", "holdings": hs}
    monkeypatch.setattr(whales, "fund", fake_fund)
    monkeypatch.setattr(sec, "_cached", lambda key, fn: {"0": {"cik_str": 320193, "ticker": "AAPL", "title": "Apple Inc."},
                                                         "1": {"cik_str": 1318605, "ticker": "TSLA", "title": "Tesla, Inc."}})
    monkeypatch.setattr(whales, "_fam", whales.Feed("t"))
    me = {"sources": {"sec_contact_name": "Test Person", "sec_contact_email": "test@example.org"}}
    whales.famous_holders("AAPL", [1, 2, 3], me)
    whales._fam.wait()
    d = whales.famous_holders("AAPL", [1, 2, 3], me)
    assert d["cusip"] == APPLE and [(h["cik"], h["value"], h["change"]) for h in d["holders"]] == [(1, 20_000, "new"), (2, 90, "new")]
    assert d["progress"] == {"done": 3, "total": 3, "failed": 1} and not d["partial"]
    monkeypatch.setattr(whales, "_fam", whales.Feed("t"))
    assert whales.famous_holders("BTC-USD", [1, 2, 3], me)["holders"] == []    # not in the company list: no fund is read
    assert whales._fam.state == "idle"


def test_the_history_and_famous_funds_endpoints_ask_nothing_without_the_users_contact(db, provider):
    from fastapi.testclient import TestClient
    from invest.app import create_app
    c = TestClient(create_app(db, provider, serve_web=False, background=False))
    assert "needs_contact" in c.get("/api/insiders/fund/1067983/history?cusip=037833100").json()
    assert "needs_contact" in c.get("/api/insiders/famous-funds/AAPL?ciks=1067983,1336528").json()
    assert c.get("/api/insiders/famous-funds/AAPL?ciks=1;2").status_code == 422
    assert c.get("/api/insiders/fund/1/history?cusip=bad!cusip").status_code == 422


def test_13f_reports_kept_in_memory_are_bounded(monkeypatch):
    from invest.disclosures import sec

    def get(url, ua, kind="json"):
        if url.endswith("index.json"):
            return {"directory": {"item": [{"name": "primary_doc.xml"}, {"name": "t.xml"}]}}
        return _cover(rows=1, total=5) if url.endswith("primary_doc.xml") else _table(_row("APPLE INC", "037833100", 5, 1))
    monkeypatch.setattr(sec, "_get", get)
    monkeypatch.setattr(whales, "_13f", {})
    monkeypatch.setattr(whales, "MAX_13F", 4)
    for i in range(6):
        whales._report(1, f"0001-26-00000{i}", "2026-11-14", "ua")
    assert 0 < len(whales._13f) <= 4 and "0001-26-000005" in whales._13f       # the newest stays


def test_a_fund_with_no_13f_is_a_404(db, provider, monkeypatch):
    from fastapi.testclient import TestClient
    from invest.app import create_app

    def fund(cik, settings):
        raise KeyError(f"No 13F filed by CIK {cik}")
    monkeypatch.setattr(whales, "fund", fund)
    c = TestClient(create_app(db, provider, serve_web=False, background=False))
    r = c.get("/api/insiders/fund/42")
    assert r.status_code == 404 and r.json()["detail"] == "No 13F filed by CIK 42"


def test_a_nan_or_infinite_13f_value_is_counted_as_unreadable_like_on_the_phone():
    import xml.etree.ElementTree as ET
    odd = ''.join(f'<infoTable><nameOfIssuer>ODD {i}</nameOfIssuer><titleOfClass>COM</titleOfClass><cusip>55555555{i}</cusip><value>{v}</value>'
                  f'<shrsOrPrnAmt><sshPrnamt>5</sshPrnamt><sshPrnamtType>SH</sshPrnamtType></shrsOrPrnAmt></infoTable>' for i, v in enumerate(("NaN", "inf")))
    rows, entries, unread = whales.table_rows(ET.fromstring(TABLE.format(a=1, sa=1, b=2, sb=1, extra=odd)))
    assert (entries, unread) == (5, 2) and all(r["value"] == r["value"] for r in rows)


def _reports(monkeypatch, reports: dict):
    def fake(cik, adsh, filed, ua):
        r = reports[adsh]
        if isinstance(r, Exception):
            raise r
        return r
    monkeypatch.setattr(whales, "_report", fake)


def test_a_restatement_drops_the_replaced_filings_warnings_and_an_unreadable_amendment_is_shown(monkeypatch):
    row = lambda v: {"cusip": "111", "put_call": None, "value": v, "shares": 1.0, "name": "A", "class": "COM", "unit": "SH"}
    _reports(monkeypatch, {
        "a1": {"rows": [row(1)], "warnings": ["the 2024-02-10 filing's stated total differs from its table's sum"], "type": ""},
        "a2": {"rows": [row(2)], "warnings": [], "type": "RESTATEMENT"},
        "a3": RuntimeError("HTTP 404")})
    filings = [("13F-HR", "a1", "2024-02-10", "2023-12-31"), ("13F-HR/A", "a2", "2024-03-01", "2023-12-31"),
               ("13F-HR/A", "a3", "2024-03-05", "2023-12-31")]
    rows, applied, warn = whales._quarter(1, filings, "2023-12-31", "ua")
    assert [r["value"] for r in rows] == [2] and applied == ["2024-03-01 (restatement)"]
    assert len(warn) == 1 and "2024-03-05 could not be read" in warn[0]


def test_a_fund_page_survives_an_unreadable_quarter_before(monkeypatch):
    row = {"cusip": "111", "put_call": None, "value": 5.0, "shares": 1.0, "name": "A", "class": "COM", "unit": "SH"}
    _reports(monkeypatch, {"new": {"rows": [row], "warnings": [], "type": ""}, "old": RuntimeError("no information table")})
    filings = [("13F-HR", "new", "2024-05-10", "2024-03-31"), ("13F-HR", "old", "2024-02-10", "2023-12-31")]
    monkeypatch.setattr(whales, "_filings", lambda cik, ua, need=2: ("Some Fund", filings))
    monkeypatch.setattr(whales.sec, "user_agent", lambda s: "ua")
    d = whales.fund(1, {})
    assert [h["value"] for h in d["holdings"]] == [5.0] and d["holdings"][0]["change"] is None and d["sold_out"] == []
    assert any("quarter before could not be read" in w for w in d["warnings"])
    _reports(monkeypatch, {"new": RuntimeError("HTTP 500"), "old": {"rows": [row], "warnings": [], "type": ""}})
    import pytest
    with pytest.raises(ValueError, match="could not be read"):
        whales.fund(1, {})


def test_fund_search_opens_a_filer_number_directly(monkeypatch):
    monkeypatch.setattr(whales.sec, "user_agent", lambda s: "ua")
    d = whales.fund_search(" 1067983 ", {})
    assert d["matches"] == [{"cik": 1067983, "name": "CIK 1067983", "last_filed": None}]
