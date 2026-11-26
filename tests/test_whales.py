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
    assert (r["side"], r["ticker"], r["company"], r["who"]) == ("buy", "OXY", "OCCIDENTAL PETROLEUM CORP", "Berkshire Hathaway Inc")
    assert r["value"] == 1_000_000 * 50 + 500_000 * 52 and r["shares"] == 1_500_000
    assert r["price"] == round(76_000_000 / 1_500_000, 4) and r["date"] == "2026-11-25" and r["famous"] and r["role"] == "10% owner"
    assert whales.whale_rows(FORM4, "u", "2026-11-26", min_value=100_000_000) == []      # under the threshold: not a whale


def test_a_13d_hit_names_the_filer_and_the_listed_company():
    h = {"_id": "0001193125-26-000001:primary_doc.xml",
         "_source": {"form": "SCHEDULE 13D/A", "file_date": "2026-11-26", "adsh": "0001193125-26-000001",
                     "display_names": ["ICAHN CARL C  (CIK 0000921669)", "XYZ CORP  (XYZ, XYZW)  (CIK 0000012345)"]}}
    r = whales.stake_row(h)
    assert r == {"kind": "stake", "form": "13D", "amended": True, "who": "Icahn Carl C", "famous": True, "ticker": "XYZ",
                 "company": "Xyz Corp", "filed": "2026-11-26", "date": "2026-11-26",
                 "url": "https://www.sec.gov/Archives/edgar/data/12345/000119312526000001/0001193125-26-000001-index.htm"}
    assert whales.stake_row({"_source": {"form": "SC 13G", "display_names": ["SOMEONE  (CIK 0000000001)"]}}) is None   # no listed company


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
    assert apple["value"] == 10_000 and apple["shares"] == 1000 and apple["name"] == "Apple Inc"     # two lines, one holding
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
