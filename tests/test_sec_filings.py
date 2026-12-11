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


def test_the_sec_gate_spaces_requests_and_never_blocks_a_filing_read_before(monkeypatch):
    import threading
    import time
    import types

    waits: list[float] = []
    release = threading.Event()
    # a still clock: the gate's spacing shows in the waits it asks for, whatever the machine's speed (no stopwatch)
    clock = types.SimpleNamespace(monotonic=lambda: 1000.0, sleep=lambda s: waits.append(round(s, 6)), time=time.time)
    monkeypatch.setattr(sec, "time", clock)

    class Client:
        def get(self, url, headers=None):
            release.wait(10)                      # the queue is stuck until the memory read below is done

            class R:
                status_code, text = 200, "x"

                def raise_for_status(self):
                    pass
            return R()
    monkeypatch.setattr(sec, "_client", [Client()])
    monkeypatch.setattr(sec, "_slot", [0.0])
    monkeypatch.setitem(sec._f4, "0001-25-999999", [{"from": "memory"}])
    ths = [threading.Thread(target=sec._get, args=("u", "ua", "text")) for _ in range(6)]
    for t in ths:
        t.start()
    got: list = []
    mem = threading.Thread(target=lambda: got.append(sec._form4_rows(1, "0001-25-999999", "f.xml", "ua")))
    mem.start()
    mem.join(10)
    assert got == [[{"from": "memory"}]]                 # a filing read before does not wait behind the stuck queue
    release.set()
    for t in ths:
        t.join()
    # one slot each, 1/8 s apart: at most 8 a second (the first goes at once, so it asks for no wait)
    assert sorted(waits) == [round(k * sec.GAP, 6) for k in range(1, 6)]
