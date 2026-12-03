"""The portfolio page's Filings card: recent 8-Ks and open-market insider buys, from an already-read submissions list."""
from invest.disclosures import sec

RECENT = {
    "form": ["8-K", "4", "4", "10-Q", "8-K", "4"],
    "accessionNumber": ["0001-25-000006", "0001-25-000005", "0001-25-000004", "0001-25-000003", "0001-25-000002", "0001-25-000001"],
    "primaryDocument": ["a8k.htm", "x/f4.xml", "x/f4.xml", "q.htm", "b8k.htm", "x/f4.xml"],
    "filingDate": ["2025-03-20", "2025-03-12", "2025-03-11", "2025-03-05", "2025-02-10", "2025-02-01"],
    "items": ["5.02,9.01", "", "", "", "4.02", ""],
}
ROWS = {
    "0001-25-000005": [{"date": "2025-03-10", "name": "Jane Roe", "code": "P", "kind": "buy", "acquired": True, "value": 250_000.0}],
    "0001-25-000004": [{"date": "2025-03-09", "name": "Max Poe", "code": "S", "kind": "sell", "acquired": False, "value": 9e6}],
}


def test_recent_8ks_and_buys_since_the_start_only():
    asked = []

    def read4(acc, doc):
        asked.append(acc)
        return ROWS.get(acc, [])
    d = sec.recent_from("ABC", 42, RECENT, "2025-03-01", read4)
    assert d["filings"] == [{"form": "8-K", "date": "2025-03-20", "items": ["5.02", "9.01"],
                             "url": "https://www.sec.gov/Archives/edgar/data/42/000125000006/a8k.htm"}]
    assert [b["name"] for b in d["buys"]] == ["Jane Roe"]
    assert sorted(asked) == ["0001-25-000004", "0001-25-000005"]            # older Form 4s are not read


def test_at_most_a_few_form4s_are_read():
    asked = []
    sec.recent_from("ABC", 42, RECENT, "2025-01-01", lambda a, d: asked.append(a) or [], max_form4=1)
    assert asked == ["0001-25-000005"]


def test_the_endpoint_asks_nothing_without_the_users_contact(db, provider):
    from fastapi.testclient import TestClient
    from invest.app import create_app
    c = TestClient(create_app(db, provider, serve_web=False, background=False))
    assert "needs_contact" in c.get("/api/sec/filings/AAPL").json()
