"""Phone -> PC by QR code: the one-time address (qr_receive.py). Offline: it listens on 127.0.0.1 here."""
import json
import time
import urllib.error
import urllib.request

import pytest
from fastapi.testclient import TestClient

from invest import qr_receive
from invest.app import create_app

CODE = "PIT1:" + "Ab_-9" * 20


def post(url, body, raw=None):
    data = raw if raw is not None else json.dumps(body).encode()
    r = urllib.request.Request(url, data=data, method="POST", headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(r, timeout=5) as res:
            return res.status
    except urllib.error.HTTPError as e:
        return e.code
    except (urllib.error.URLError, ConnectionError):
        return None                             # closed


def wait_closed(url):
    for _ in range(40):
        if post(url, {"code": CODE}) is None:
            return True
        time.sleep(0.05)
    return False


@pytest.fixture
def rx():
    r = qr_receive.Receiver()
    yield r
    r.stop()


def test_one_upload_then_closed(rx):
    s = rx.start(host="127.0.0.1")
    assert s["url"].startswith("http://127.0.0.1:") and "/r/" in s["url"]
    assert rx.poll(s["id"]) == {"state": "waiting"}
    assert post(s["url"], {"code": CODE}) == 200
    assert rx.poll(s["id"]) == {"state": "received", "code": CODE}
    assert rx.poll(s["id"]) == {"state": "done"}          # handed over once, then forgotten
    assert wait_closed(s["url"])


def test_wrong_token_path_or_body_refused_and_closes(rx):
    s = rx.start(host="127.0.0.1")
    base = s["url"].rsplit("/", 1)[0]
    assert post(base + "/wrong", {"code": CODE}) == 404
    assert post(s["url"], {"code": "not a code"}) == 404
    assert post(s["url"], None, raw=b"{bad json") == 404
    assert post(s["url"], {"code": CODE + "<script>"}) == 404
    assert rx.poll(s["id"]) == {"state": "waiting"}
    assert post(s["url"], {"code": "x"}) == 404           # the fifth wrong try closes it
    assert rx.poll(s["id"])["state"] == "closed"
    assert wait_closed(s["url"])


def test_too_large_refused(rx, monkeypatch):
    monkeypatch.setattr(qr_receive, "MAX_BODY", 100)
    s = rx.start(host="127.0.0.1")
    assert post(s["url"], {"code": "PIT1:" + "a" * 200}) == 404
    assert rx.poll(s["id"]) == {"state": "waiting"}


def test_expires(rx):
    clock = [1000.0]
    s = rx.start(host="127.0.0.1", now=lambda: clock[0])
    clock[0] += qr_receive.TTL + 1
    assert rx.poll(s["id"]) == {"state": "expired"}
    assert wait_closed(s["url"])


def test_new_address_closes_old_and_wrong_id(rx):
    a = rx.start(host="127.0.0.1")
    b = rx.start(host="127.0.0.1")
    assert a["url"] != b["url"]
    assert wait_closed(a["url"])
    assert rx.poll(a["id"]) == {"state": "closed"}
    rx.stop("0" * 16)                                     # someone else's id: no effect
    assert rx.poll(b["id"]) == {"state": "waiting"}
    rx.stop(b["id"])
    assert wait_closed(b["url"])


def test_no_network(rx, monkeypatch):
    monkeypatch.setattr(qr_receive, "lan_ip", lambda: None)
    with pytest.raises(RuntimeError):
        rx.start()


def test_api(db, provider, monkeypatch):
    monkeypatch.setattr(qr_receive, "lan_ip", lambda: "127.0.0.1")
    c = TestClient(create_app(db, provider, serve_web=False, background=False))
    s = c.post("/api/qr/receive").json()
    try:
        assert c.get(f"/api/qr/receive/{s['id']}").json() == {"state": "waiting"}
        assert post(s["url"], {"code": CODE}) == 200
        assert c.get(f"/api/qr/receive/{s['id']}").json() == {"state": "received", "code": CODE}
        assert c.get("/api/qr/receive/nothex").status_code == 422
        assert c.delete(f"/api/qr/receive/{s['id']}").json() == {"ok": True}
    finally:
        qr_receive.RECEIVER.stop()
    monkeypatch.setattr(qr_receive, "lan_ip", lambda: None)
    assert c.post("/api/qr/receive").status_code == 400
