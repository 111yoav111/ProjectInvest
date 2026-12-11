"""Officials' trade reports: the House PDF text parser and the summaries, offline."""
import threading
import time

import pytest

from invest.disclosures import house, service

# Text as pypdf returns it from real House reports (layouts seen in 2026 filings), with a made-up filer.
PTR = """P\x00\x00\x00 T\x00\x00\x00 R\x00\x00
Clerk of the House of Representatives • Legislative Resource Center • B81 Cannon Building • Washington, DC 20515
F     I
Name: Hon. Test Member
Status: Member
State/District: ZZ01
T
ID Owner Asset Transaction
Type
Date Notification
Date
Amount Cap.
Gains >
$200?
SP Alphabet Inc. - Class A Common
Stock (GOOGL) [ST]
P 01/16/2026 01/16/2026 $500,001 -
$1,000,000
F\x00\x00\x00 S\x00\x00\x00: New
1/16/26.
JT Apple Inc. - Common Stock (AAPL)
[ST]
S (partial) 12/24/2025 01/02/2026 $5,000,001 -
$25,000,000
SP Tempus AI, Inc. - Class A Common P 01/16/2026 01/16/2026 $50,001 -
Stock (TEM) [ST] $100,000
International Business Machines P 06/16/2026 07/02/2026 $15,001 -
Corporation Common Stock (IBM)
[ST]
$50,000
D          : The advisor bought this for a client account and
explained the reasons in a letter that we attach here.
Ichor Holdings - Ordinary Shares
(ICHR) [ST]
S 06/17/2026 07/14/2026 $2,722.50
American US govt money market
fund [OT]
P 05/08/2026 06/02/2026 $1,001 - $15,000
Sony Group Corporation American Depositary Shares (SONY) [ST] P 12/26/2026 01/21/2026 $1,001 - $15,000
* For the complete list of asset type abbreviations, please visit https://fd.house.gov/reference/asset-type-codes.aspx.
Digitally Signed: Hon. Test Member, 07/14/2026
Filing ID #20099999
"""


def test_parses_every_layout_of_a_house_trade_report():
    p = house.parse_ptr(PTR)
    assert (p["name"], p["district"]) == ("Hon. Test Member", "ZZ01")
    rows = [(t["ticker"], t["tx"], t["date"], t["owner"], t["amount_min"], t["amount_max"]) for t in p["trades"]]
    assert rows == [
        ("GOOGL", "buy", "2026-01-16", "spouse", 500001, 1000000),
        ("AAPL", "sell (partial)", "2025-12-24", "joint", 5000001, 25000000),
        ("TEM", "buy", "2026-01-16", "spouse", 50001, 100000),          # columns printed in the middle of the name
        ("IBM", "buy", "2026-06-16", "self", 15001, 50000),             # name over 3 lines, amount's end on its own line
        ("ICHR", "sell", "2026-06-17", "self", 2722, None),             # one exact amount instead of a range
        (None, "buy", "2026-05-08", "self", 1001, 15000),
        ("SONY", "buy", "2026-12-26", "self", 1001, 15000),
    ]
    names = [t["asset"] for t in p["trades"]]
    assert names[0] == "Alphabet Inc. - Class A Common Stock (GOOGL)"            # NUL labels and "1/16/26." comment gone
    assert names[3] == "International Business Machines Corporation Common Stock (IBM)"
    assert names[4] == "Ichor Holdings - Ordinary Shares (ICHR)"                 # the comment above it is not part of the name
    assert names[5] == "American US govt money market fund"                      # lowercase words in a real name are kept


def test_scanned_paper_ids_and_urls():
    assert house.is_paper("9116399") and not house.is_paper("20035691")
    assert house.pdf_url(2026, "20035691").endswith("/ptr-pdfs/2026/20035691.pdf")


@pytest.fixture(autouse=True)
def _in_2026():
    """The filings below are from 2026 and the app reads "this year and last": run every test here in 2026,
    on today's month and day (or INVEST_TEST_TODAY's), so the tests keep passing in later years."""
    import datetime as dt
    import os
    import time_machine
    t = dt.date.fromisoformat(os.environ.get("INVEST_TEST_TODAY") or dt.date.today().isoformat())
    day = dt.date(2026, t.month, min(t.day, 28) if t.month == 2 else t.day)
    # noon on the machine's own clock (astimezone() gives a naive time the local zone; time_machine would read it as
    # UTC): 15:00 UTC on Dec 31 is already Jan 1 in Tokyo, and the app's "this year" would then be 2027
    with time_machine.travel(dt.datetime(day.year, day.month, day.day, 12).astimezone(), tick=True):
        yield


@pytest.fixture
def year(monkeypatch):
    p = house.parse_ptr(PTR)
    rows = [{**t, "name": "Test Member", "last": "Member", "district": "ZZ01", "filed": t["notified"], "doc_id": "20099999",
             "source": house.pdf_url(2026, "20099999"), "date_suspect": t["date"] > t["notified"]} for t in p["trades"]]
    # told of the trade the same week, but the report was only filed three months later: late by the filing date
    rows.append({**rows[0], "name": "Test J Member Jr", "ticker": "NVDA", "asset": "NVIDIA (NVDA)", "date": "2026-02-01",
                 "notified": "2026-02-03", "filed": "2026-05-01"})
    rows.sort(key=lambda t: min(t["date"], t["notified"]), reverse=True)
    f = service.feed("house", 2026)
    monkeypatch.setattr(f, "rows", rows)
    monkeypatch.setattr(f, "state", "ready")
    monkeypatch.setattr(f, "loaded_at", time.time())
    monkeypatch.setattr(f, "info", {"filings": 3, "failed": [], "newest": "2026-07-14",
                                    "scanned_paper": [{"name": "Other Person", "filed": "2026-03-01", "source": "https://x.test/9.pdf"}]})
    for other in (service.feed("house", 2025), service.feed("executive")):     # read nothing live: tests stay offline
        monkeypatch.setattr(other, "rows", [])
        monkeypatch.setattr(other, "state", "ready")
        monkeypatch.setattr(other, "loaded_at", time.time())
    return rows


def test_overview_person_and_ticker(year):
    o = service.overview(2026)
    assert o["totals"]["trades"] == 8 and o["totals"]["members"] == 1          # two spellings of one member, same district
    assert o["totals"]["late"] == 1                                             # 89 days for the NVDA trade; the mistyped date is not "late"
    assert o["latest"][0]["ticker"] != "SONY"                                  # a date after its own report does not jump to the top
    assert any(t["date_suspect"] for t in o["latest"] if t["ticker"] == "SONY")
    p = service.person("member", 2026)
    assert set(p["matches"]) == {"Test Member", "Test J Member Jr"} and p["by_stock"][0]["stock"] == "AAPL"
    t = service.ticker("googl", [2026])
    assert t["people"][0]["buys"] == 1 and t["trades"][0]["owner"] == "spouse" and t["loading"] is None
    assert o["partial"] is False and o["progress"][0]["source"] == "House" and o["newest_report"] == "2026-07-14"


def test_rows_show_while_reading_and_amended_reports_are_not_counted_twice(year, monkeypatch):
    f = service.feed("house", 2026)
    base = len(f.rows)
    amended = [{**t, "doc_id": "20100000", "filed": "2026-08-01"} for t in f.rows[:3]]       # an amendment repeats 3 trades
    monkeypatch.setattr(f, "rows", f.rows + amended)
    monkeypatch.setattr(f, "state", "loading")                                               # still reading: data is shown anyway
    monkeypatch.setattr(f, "_thread", object())
    o = service.overview(2026)
    assert o["partial"] is True and o["totals"]["trades"] == base and o["totals"]["amended_duplicates_removed"] == 3
    assert "bought_by_several" in o["signals"]


def test_feed_streams_rows_and_keeps_old_rows_during_a_refresh():
    import threading
    from invest.disclosures.feed import Feed
    f, gate = Feed("House"), threading.Event()

    def reader(feed):
        feed.expect(2)
        feed.add([{"n": 1}])
        gate.wait(5)
        feed.add([{"n": 2}])
    f.start(reader)
    assert _until(lambda: f.status()["done"] == 1)                                  # the reader is held at the gate
    assert f.snapshot()[0] == [{"n": 1}] and f.status()["state"] == "loading"      # the first report is visible before the rest
    gate.set(); f.wait()
    assert len(f.snapshot()[0]) == 2 and f.status()["state"] == "ready"
    gate.clear()
    f.start(reader)                                                                  # a refresh, held after its first report
    assert _until(lambda: f.status()["done"] == 1 and f.status()["state"] == "loading")
    assert len(f.snapshot()[0]) == 2                                                 # old rows stay on screen meanwhile
    gate.set(); f.wait()
    assert len(f.snapshot()[0]) == 2


def test_officials_tool_is_compact(year, monkeypatch):
    from invest.tools import officials
    monkeypatch.setattr(officials, "_api", lambda path, params, timeout=0: None)          # no app running: read directly
    monkeypatch.setattr(officials, "_direct_setup", lambda service: None)                # (offline: no executive-branch download)
    out = officials.run("person", "member", "2026", limit=3)
    y = out["years"][2026]
    assert y["trades"] == 8 and len(y["rows"]) == 3 and y["rows"][0][2] in ("B", "S", "S-part")
    assert len(str(out)) < 2500


FORM4 = """<?xml version="1.0"?>
<ownershipDocument>
  <issuer><issuerCik>0000000001</issuerCik><issuerTradingSymbol>TEST</issuerTradingSymbol></issuer>
  <reportingOwner>
    <reportingOwnerId><rptOwnerCik>0000000002</rptOwnerCik><rptOwnerName>DOE JANE</rptOwnerName></reportingOwnerId>
    <reportingOwnerRelationship><isDirector>0</isDirector><isOfficer>1</isOfficer><officerTitle>Chief Executive Officer</officerTitle></reportingOwnerRelationship>
  </reportingOwner>
  <aff10b5One>1</aff10b5One>
  <nonDerivativeTable>
    <nonDerivativeTransaction>
      <securityTitle><value>Common Stock</value></securityTitle>
      <transactionDate><value>2026-03-02</value></transactionDate>
      <transactionCoding><transactionFormType>4</transactionFormType><transactionCode>S</transactionCode></transactionCoding>
      <transactionAmounts><transactionShares><value>1000</value></transactionShares><transactionPricePerShare><value>12.5</value></transactionPricePerShare>
        <transactionAcquiredDisposedCode><value>D</value></transactionAcquiredDisposedCode></transactionAmounts>
      <postTransactionAmounts><sharesOwnedFollowingTransaction><value>9000</value></sharesOwnedFollowingTransaction></postTransactionAmounts>
      <ownershipNature><directOrIndirectOwnership><value>D</value></directOrIndirectOwnership></ownershipNature>
    </nonDerivativeTransaction>
    <nonDerivativeTransaction>
      <securityTitle><value>Common Stock</value></securityTitle>
      <transactionDate><value>2026-03-01</value></transactionDate>
      <transactionCoding><transactionCode>F</transactionCode></transactionCoding>
      <transactionAmounts><transactionShares><value>200</value></transactionShares><transactionPricePerShare><value>12</value></transactionPricePerShare>
        <transactionAcquiredDisposedCode><value>D</value></transactionAcquiredDisposedCode></transactionAmounts>
      <ownershipNature><directOrIndirectOwnership><value>I</value></directOrIndirectOwnership></ownershipNature>
    </nonDerivativeTransaction>
  </nonDerivativeTable>
</ownershipDocument>"""


def test_sec_form4_parser_and_contact_rule():
    import pytest
    from invest.disclosures import sec
    rows = sec.parse_form4(FORM4, "src")
    assert [r["kind"] for r in rows] == ["sell", "tax withholding"]
    r = rows[0]
    assert r["name"] == "Doe Jane" and r["role"] == "Chief Executive Officer" and r["value"] == 12500
    assert r["planned_10b5_1"] and r["direct"] and r["owned_after"] == 9000
    assert rows[1]["direct"] is False
    with pytest.raises(sec.NeedsContact):          # nothing is sent to the SEC without the user's own contact
        sec.user_agent({"sources": {"sec_contact_name": "", "sec_contact_email": ""}})
    assert sec.user_agent({"sources": {"sec_contact_name": "App", "sec_contact_email": "a@example.org"}}) == "App a@example.org"


SENATE_PTR = """<html><body><table class="table"><thead><tr><th>#</th><th>Transaction Date</th></tr></thead><tbody>
<tr><td>1</td><td>03/04/2026</td><td>Spouse</td><td><a href="https://finance.yahoo.com/quote/NVDA">NVDA</a></td>
<td>NVIDIA Corporation - Common Stock</td><td>Stock</td><td>Purchase</td><td>$15,001 - $50,000</td><td>--</td></tr>
<tr><td>2</td><td>03/05/2026</td><td>Self</td><td>--</td><td>US Treasury Bill</td><td>Other Securities</td><td>Sale (Partial)</td><td>$1,001 - $15,000</td><td>matured</td></tr>
</tbody></table></body></html>"""


def test_senate_parsers_and_terms_gate():
    import pytest
    from invest.disclosures import senate
    t = senate.parse_ptr(SENATE_PTR)
    assert t[0] == {"date": "2026-03-04", "owner": "spouse", "ticker": "NVDA", "asset": "NVIDIA Corporation - Common Stock",
                    "type": "stock", "tx": "buy", "amount": "$15,001 - $50,000", "amount_min": 15001, "amount_max": 50000, "comment": None}
    assert t[1]["ticker"] is None and t[1]["tx"] == "sell (partial)" and t[1]["comment"] == "matured"
    f = senate.parse_results([["Jane", "Roe", "Roe, Jane (Senator)",
                               '<a href="/search/view/ptr/abc-123/" target="_blank">Periodic Transaction Report for 03/10/2026</a>', "03/12/2026"],
                              ["Jo", "Poe", "Poe, Jo (Senator)", '<a href="/search/view/paper/x1/" target="_blank">Paper</a>', "01/02/2026"]])
    assert f[0]["url"].endswith("/search/view/ptr/abc-123/") and not f[0]["paper"] and f[0]["notified"] == "2026-03-12"
    assert f[1]["paper"]
    with pytest.raises(senate.NeedsTerms):        # the site is never contacted unless the user accepted its terms
        senate.stream(2026, {"sources": {"senate_terms_accepted": False}}, None)


OGE_TEXT = """Kupor, Scott - Page 1
Periodic Transaction Report (OGE Form 278-T)
/s/ Kupor, Scott [electronically signed on 09/21/2026 by Kupor, Scott in Integrity.gov]
Transactions
# DESCRIPTION TYPE DATE NOTIFICATION
RECEIVED OVER
30 DAYS AGO
AMOUNT
1 Airbnb Inc. Class A Common Stock (ABNB) See Endnote Sale 09/02/2026 No $250,001 - $500,000
2 Vanguard Total Stock Market Index Fund ETF
Class Shares (VTI)
Purchase 09/03/2026 Yes $1,000,001 -
$5,000,000
Endnotes
Summary of Contents
The 278-T discloses purchases, sales, or exchanges of securities in excess of $1,000 made on behalf of the filer.
Kupor, Scott - Page 2
# DESCRIPTION TYPE DATE NOTIFICATION
3 Example Fund LP Sale (Partial) 09/04/2026 No Over $50,000,000
PART # ENDNOTE
Transactions 1 Sold to comply with an ethics agreement.
5 U.S.C. § 13101 et seq."""


def test_oge_278t_parser():
    from invest.disclosures import oge
    r = oge.parse_278t(OGE_TEXT)
    assert r["electronic"] and r["unread_rows"] == 0
    a, b, c = r["trades"]
    assert (a["ticker"], a["tx"], a["date"], a["amount_min"], a["amount_max"]) == ("ABNB", "sell", "2026-09-02", 250001, 500000)
    assert a["asset"] == "Airbnb Inc. Class A Common Stock (ABNB)" and a["comment"] == "Sold to comply with an ethics agreement."
    assert b["ticker"] == "VTI" and b["notified_late"] and (b["amount_min"], b["amount_max"]) == (1000001, 5000000)
    assert c["tx"] == "sell (partial)" and c["amount_min"] == 50000000 and c["amount_max"] is None
    assert oge.parse_278t("OGE Form 278-T scanned ourchoao $1 001")["electronic"] is False     # scanned: linked, never guessed
    rows = oge.parse_rows([{"type": "<a href='https:\\/\\/x\\/$FILE\\/a.pdf'>278 Transaction<\\/a>", "name": "Doe, Jane",
                            "title": "Secretary", "agency": "Dept", "docDate": "2026-10-01T04:00:00"},
                           {"type": "<a href='https://x/201%20Request?OpenForm'>278 Transaction (Request this Document)</a>",
                            "name": "Roe, Jo", "title": "Director", "agency": "Agency", "docDate": "2026-09-01T00:00:00"}])
    assert rows[0]["name"] == "Jane Doe" and rows[0]["direct"] and rows[0]["url"] == "https://x/$FILE/a.pdf"
    assert not rows[1]["direct"] and rows[1]["kind"] == "278 Transaction"


def test_eu_parsers():
    from invest.disclosures import eu
    m = eu.parse_meps([{"identifier": "1294", "label": "Elio DI RUPO", "givenName": "Elio", "familyName": "Di Rupo",
                        "api:country-of-representation": "BE", "api:political-group": "S&D"}])
    assert m[0]["page"].endswith("/meps/en/1294/ELIO_DI_RUPO/declarations") and m[0]["name"] == "Elio Di Rupo"
    links = eu.declaration_links('<a href="https://www.europarl.europa.eu/erpl-app-public/mep-documents/DPI/10/a.pdf"><span>Original declaration - 16-07-2024 <i>(84 KB)</i></span></a>'
                                 '<a href="https://www.europarl.europa.eu/erpl-app-public/mep-documents/DPI/10/b.pdf"><span>Revision no 1 - 28-07-2025</span></a>'
                                 '<a href="/other.pdf">CV</a><a href="https://evil.example/DPI/x.pdf">x</a>')
    assert [(x["title"], x["date"]) for x in links] == [("Revision no 1 - 28-07-2025", "2025-07-28"), ("Original declaration - 16-07-2024", "2024-07-16")]
    d = eu.parse_declaration("""FR
(A) «activités professionnelles durant les trois années:»
1. Ministre 2000 EUR Annuelle
(B) «activité rémunérée:»
(C) «participation à tout comité:»
1. Conseiller communal 788 EUR
(D) «participation dans toute société de capitaux:»
Participation dans une société
1. ACME SA, 10 % des parts
énergie renouvelable
2. Example Holding BV
FR
(E) soutien:
(F) autre intérêt:
(G) Informations complémentaires:
date: 12/06/2024""")
    assert d["found"] and d["holdings"] == ["ACME SA, 10 % des parts énergie renouvelable", "Example Holding BV"]
    assert d["boards"] == ["Conseiller communal 788 EUR"] and d["paid_work"] == [] and d["declared"] == "2024-06-12"
    assert eu.parse_declaration("scanned, nothing readable")["found"] is False
    with pytest.raises(ValueError):                       # only the Parliament's own addresses are ever fetched
        eu._site("https://example.org/x.pdf")


def test_two_senators_with_one_surname_stay_two_people(monkeypatch):
    base = {"asset": "Example Corp (EXM)", "ticker": "EXM", "type": "stock", "tx": "buy", "date": "2026-03-02", "notified": "2026-03-20",
            "filed": "2026-03-20", "owner": "self", "amount": "$1,001 - $15,000", "amount_min": 1001, "amount_max": 15000,
            "district": "Senate", "chamber": "senate", "date_suspect": False}
    rows = [{**base, "name": "Rick Scott", "last": "Scott", "doc_id": "a", "source": "a"},
            {**base, "name": "Tim Scott", "last": "Scott", "doc_id": "b", "source": "b"}]
    kept, dup = service._dedupe(rows)
    assert len(kept) == 2 and dup == 0 and len({service._who(t) for t in rows}) == 2


def _until(ok, limit=10.0) -> bool:
    """Waits for a state another thread sets (a deadline, not a sleep the result depends on)."""
    end = time.monotonic() + limit
    while not ok():
        if time.monotonic() > end:
            return False
        threading.Event().wait(0.005)
    return True


def test_settings_swap_is_atomic_and_uk_is_read_once(monkeypatch):
    service.use_settings({"sources": {"senate_terms_accepted": True}})
    assert service.senate.accepted(service._settings)
    service.use_settings(None)
    assert service._settings == {}
    calls, gate, started = [], threading.Event(), []
    real = threading.Thread
    monkeypatch.setattr(service.threading, "Thread", lambda *a, **k: started.append(real(*a, **k)) or started[-1])
    monkeypatch.setattr(service.uk, "cached", lambda: None)
    monkeypatch.setattr(service.uk, "shareholdings", lambda: (calls.append(1), gate.wait(10), [])[2])
    monkeypatch.setitem(service._uk, "busy", False)
    monkeypatch.setitem(service._uk, "failed_at", 0.0)
    assert service.warm_uk() and service.warm_uk() and service.warm_uk()      # three page refreshes while it reads ...
    gate.set()
    for t in started:
        t.join()
    assert calls == [1] and len(started) == 1                                # ... one download


def test_eu_part_letters_and_sec_plan_flag():
    from invest.disclosures import eu, sec
    d = eu.parse_declaration("(A) a:\n(B) b:\n(C) c:\n1. Board X\n(i) a sub-point inside C\n(D) d:\n1. ACME SA\n(E) e:\n(F) f:\n(G) g:")
    assert d["boards"][0].startswith("Board X") and d["holdings"] == ["ACME SA"]
    not_planned = FORM4.replace("<aff10b5One>1</aff10b5One>", "<footnotes><footnote id='F1'>This sale was not made pursuant to a Rule 10b5-1 plan.</footnote></footnotes>")
    assert [r["planned_10b5_1"] for r in sec.parse_form4(not_planned)] == [False, False]
    planned = FORM4.replace("<aff10b5One>1</aff10b5One>", "<footnotes><footnote id='F1'>Effected under a Rule 10b5-1 trading plan.</footnote></footnotes>")
    assert all(r["planned_10b5_1"] for r in sec.parse_form4(planned))


def test_chart_marks_group_trades_by_day(year, monkeypatch):
    from invest.disclosures import insiders
    monkeypatch.setattr(insiders, "company", lambda s, settings=None: {"insider_source": "test", "insider_trades": [
        {"kind": "sell", "date": "2026-03-02", "name": "Jane Doe", "value": 12500.0},
        {"kind": "sell", "date": "2026-03-02", "name": "John Roe", "value": 7500.0},
        {"kind": "award", "date": "2026-03-03", "name": "Jane Doe", "value": 999.0}]})       # pay, not a decision: no mark
    monkeypatch.setattr(service.house, "stream", lambda y, f, workers=8: None)                # last year: nothing, and no download
    m = service.marks("nvda")
    import datetime as dt
    service.feed("house", dt.date.today().year - 1).wait()                                  # last year's (empty) read
    m = service.marks("nvda")
    ins = [x for x in m["marks"] if x["group"] == "insiders"]
    assert len(ins) == 1 and ins[0]["n"] == 2 and ins[0]["min"] == 20000 and ins[0]["who"] == ["Jane Doe", "John Roe"]
    off = [x for x in m["marks"] if x["group"] == "officials"]
    assert off and off[0]["side"] in ("buy", "sell") and off[0]["reported"] == "2026-05-01" and m["partial"] is False


def test_stock_box_groups_by_person_and_keeps_both_groups(year, monkeypatch):
    from invest.disclosures import insiders
    today = __import__("datetime").date.today()
    d = lambda n: (today - __import__("datetime").timedelta(days=n)).isoformat()      # noqa: E731
    monkeypatch.setattr(insiders, "company", lambda s, settings=None: {"insider_source": "test", "gaps": [], "insider_trades": [
        {"kind": "sell", "date": d(10), "name": "Big Seller", "role": "Director", "value": 3e8},
        {"kind": "sell", "date": d(20), "name": "Big Seller", "role": "Director", "value": 2e8},
        {"kind": "sell", "date": d(30), "name": "Big Seller", "role": "Director", "value": 4e8},
        {"kind": "buy", "date": d(40), "name": "Jane Chief", "role": "Chief Executive Officer", "value": 5e5},
        {"kind": "award", "date": d(5), "name": "Jane Chief", "role": "Chief Executive Officer", "value": 9e6}]})
    monkeypatch.setattr(service.house, "stream", lambda y, f, workers=8: None)
    f = service.feed("house", 2026)
    recent = [{**f.rows[0], "ticker": "NVDA", "type": "stock", "tx": "buy", "date": d(15), "notified": d(3), "filed": d(3),
               "date_suspect": False, "amount_min": 15001, "amount_max": 50000}]
    monkeypatch.setattr(f, "rows", f.rows + recent)
    service.stock_summary("nvda"); service.feed("house", today.year - 1).wait()
    s = service.stock_summary("nvda")
    assert s["insiders"]["d90"] == {"buys": 1, "sells": 3, "buyers": 1, "sellers": 1, "buy_amount": 5e5, "sell_amount": 9e8}
    assert s["insiders"]["line"] == "1 insider bought and 1 sold in the last 90 days."
    ins = [n for n in s["notable"] if n["group"] == "insider"]
    assert len(ins) == 2 and {n["who"]: n["n"] for n in ins} == {"Big Seller": 3, "Jane Chief": 1}       # one row per person; the award is not a trade
    assert any(n["group"] == "official" and n["side"] == "buy" for n in s["notable"])                    # officials always get a place
    assert s["officials"]["d90"]["buys"] >= 1 and "advice" in s["how_to_read"]


DATASET = [
    {"id": "house_9116403_g6", "source_id": "house_clerk", "transaction_date": "2026-10-22", "filing_date": "2026-11-10", "owner": "JT",
     "ticker": None, "asset_name": "Example Energy Fund (XLE)", "asset_type": None, "transaction_type": "Sale (Full)", "amount_range_low": 1001,
     "amount_range_high": 15000, "amount_range_label": "$1,001 - $15,000", "filer_name": 'Charles J. "Chuck" Member', "branch": "congress",
     "chamber": "house", "office": "U.S. Representative · ZZ-01", "doc_url": "https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/2026/9116403.pdf"},
    {"id": "house_20099999_g1", "source_id": "house_clerk", "transaction_date": "2026-03-02", "filing_date": "2026-03-10", "owner": None,
     "ticker": "AAPL", "asset_name": "Apple", "asset_type": "ST", "transaction_type": "Purchase", "amount_range_low": 1001, "amount_range_high": 15000,
     "amount_range_label": "$1,001 - $15,000", "filer_name": "Test Member", "office": "U.S. Representative · ZZ-01",
     "doc_url": "https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/2026/20099999.pdf"},
    {"id": "senate_x_t1", "source_id": "senate_efd", "transaction_date": "2026-10-21", "filing_date": "2026-11-04", "owner": "Spouse", "ticker": "AAPL",
     "asset_name": "Apple Inc. - Common Stock", "asset_type": "Stock", "transaction_type": "Sale (Partial)", "amount_range_low": 1001,
     "amount_range_high": 15000, "amount_range_label": "$1,001 - $15,000", "filer_name": "Jane Roe", "chamber": "senate",
     "doc_url": "https://efdsearch.senate.gov/search/view/ptr/x/"},
    {"id": "oge_x_g1", "source_id": "oge_executive", "transaction_date": "2026-08-31", "filing_date": "2026-10-08", "owner": None, "ticker": "EPAM",
     "asset_name": "EPAM SYS INC", "asset_type": None, "transaction_type": "Purchase", "amount_range_low": 50001, "amount_range_high": 100000,
     "amount_range_label": "$50,001 - $100,000", "filer_name": "Donald J Trump", "office": "President", "notification_received_over_30d": 0,
     "doc_url": "https://extapps2.oge.gov/201/Presiden.nsf/PAS+Index/X/$FILE/scan.pdf"}]


def test_open_dataset_fills_only_what_the_app_cannot_read(year, monkeypatch):
    from invest.disclosures import opendata
    rows = [opendata.to_row(r) for r in DATASET]
    assert rows[0]["district"] == "ZZ01" and rows[0]["owner"] == "joint" and rows[0]["ticker"] == "XLE" and rows[0]["tx"] == "sell"
    assert rows[2]["owner"] == "spouse" and rows[2]["tx"] == "sell (partial)" and rows[3]["chamber"] == "executive"
    assert opendata.is_paper(rows[0]["source"]) and not opendata.is_paper(rows[1]["source"])
    monkeypatch.setitem(opendata._cache, "rows", rows)
    o = service.overview(2026)
    vias = {(t["chamber"], t.get("via")) for t in o["latest"]}
    assert ("house", "kadoa open dataset") in vias and ("senate", "kadoa open dataset") in vias      # paper House + Senate
    assert not any(t["source"].endswith("20099999.pdf") and t.get("via") for t in o["latest"])       # electronic House: the app's own copy only
    assert "Senate" in o["chambers"] and o["senate_via_dataset"]
    e = service.executive()
    assert any(t["name"] == "Donald J Trump" and t["via"] == "kadoa open dataset" for t in e["trades"])


def test_ai_rows_are_checked_and_never_guessed():
    from invest.disclosures import ai_read
    rows, dropped = ai_read.check([
        {"asset": "ARGAN INC (AGX)", "ticker": "agx", "type": "sale", "date": "8/31/2026", "amount": "$15,001 - $50,000", "unclear": False, "owner": "SP"},
        {"asset": "Something", "type": "purchase", "date": "13/40/2026", "amount": "$1,001 - $15,000", "unclear": False},      # impossible date
        {"asset": "Other", "type": "purchase", "date": "08/31/2026", "amount": "about $5k", "unclear": False},              # not a range
        {"asset": "Blurry", "type": "sale", "date": "08/31/2026", "amount": "$1,001 - $15,000", "unclear": True},          # unclear: dropped
        {"asset": "Backwards", "type": "sale", "date": "08/31/2026", "amount": "$50,000 - $15,001", "unclear": False}], "2026-10-08")
    assert dropped == 4 and len(rows) == 1
    r = rows[0]
    assert (r["ticker"], r["tx"], r["date"], r["owner"], r["amount_min"], r["amount_max"], r["via"]) == ("AGX", "sell", "2026-08-31", "spouse", 15001, 50000, ai_read.VIA)
    import pytest
    with pytest.raises(ValueError):                 # only official report PDFs
        ai_read.start("https://example.org/x.pdf", {"name": "x", "filed": "2026-01-01", "chamber": "house"})


def test_house_and_oge_reports_share_one_kept_alive_connection_pool(monkeypatch):
    import httpx
    from invest.disclosures import house, oge
    made = []

    class Client:
        def __init__(self, **kw):
            made.append(kw)

        def get(self, url, timeout=None):
            return httpx.Response(200, content=b"%PDF", request=httpx.Request("GET", url))
    monkeypatch.setattr(httpx, "Client", Client)
    monkeypatch.setattr(house, "_client", [])
    monkeypatch.setattr(oge, "_reader", [])
    assert [house._http(f"https://x.test/{i}.pdf") for i in range(3)] == [b"%PDF"] * 3
    assert oge._reports_client() is oge._reports_client()
    assert len(made) == 2 and all(k["headers"]["User-Agent"] == house.UA for k in made)    # says what it is, no browser disguise
