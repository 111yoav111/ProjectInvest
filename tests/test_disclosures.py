"""Officials' trade reports: the House PDF text parser and the summaries, offline."""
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


@pytest.fixture
def year(monkeypatch):
    p = house.parse_ptr(PTR)
    rows = [{**t, "name": "Test Member", "last": "Member", "district": "ZZ01", "filed": "2026-07-14", "doc_id": "20099999",
             "source": house.pdf_url(2026, "20099999"), "date_suspect": t["date"] > t["notified"]} for t in p["trades"]]
    rows.append({**rows[0], "name": "Test J Member Jr", "ticker": "NVDA", "asset": "NVIDIA (NVDA)", "date": "2026-02-01", "notified": "2026-05-01"})
    rows.sort(key=lambda t: min(t["date"], t["notified"]), reverse=True)
    data = {"year": 2026, "filings": 3, "read": 2, "trades": rows, "failed": [], "loaded_at": 1e10,
            "scanned_paper": [{"name": "Other Person", "filed": "2026-03-01", "source": "https://x.test/9.pdf"}]}
    monkeypatch.setitem(service._years, 2026, data)
    return data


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


def test_officials_tool_is_compact(year, monkeypatch):
    from invest.tools import officials
    monkeypatch.setattr(officials, "_api", lambda path, params, timeout=0: None)          # no app running: read directly
    out = officials.run("person", "member", "2026", limit=3)
    y = out["years"][2026]
    assert y["trades"] == 8 and len(y["rows"]) == 3 and y["rows"][0][2] in ("B", "S", "S-part")
    assert len(str(out)) < 2500
