"""Phone -> PC by QR code: the one-time address (qr_receive.py). Offline: it listens on 127.0.0.1 here.

No sleeps: a test that closes an address waits for the close to finish (Receiver.settle), then checks once."""
import json
import socket
import threading
import urllib.error
import urllib.request

import pytest
from fastapi.testclient import TestClient

from invest import qr_receive
from invest.app import create_app

CODE = "PIE1:" + "Ab_-9" * 20                   # the phone's encrypted transfer code (the server never decrypts it)


def post(url, body, raw=None, method="POST"):
    data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
    r = urllib.request.Request(url, data=data, method=method, headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(r, timeout=5) as res:
            return res.status
    except urllib.error.HTTPError as e:
        return e.code
    except (urllib.error.URLError, ConnectionError):
        return None                             # closed


def closed(rx, url):
    rx.settle()
    return post(url, {"code": CODE}) is None


@pytest.fixture(autouse=True)
def _any_port(monkeypatch):
    monkeypatch.setattr(qr_receive, "PORT", 0)      # most tests: any free port (the fixed one has its own tests)


@pytest.fixture
def rx():
    r = qr_receive.Receiver()
    yield r
    r.stop(wait=True)
    r.settle()


def test_one_upload_then_closed(rx):
    s = rx.start(host="127.0.0.1")
    assert s["url"].startswith("http://127.0.0.1:") and "/r/" in s["url"] and s["host"] == "127.0.0.1"
    assert rx.poll(s["id"]) == {"state": "waiting", "seen": False}
    assert post(s["url"], {"code": CODE}) == 200
    assert rx.poll(s["id"]) == {"state": "received", "code": CODE, "seen": True}
    assert rx.poll(s["id"])["state"] == "done"          # handed over once, then forgotten
    assert closed(rx, s["url"])


def test_wrong_token_path_or_body_refused_and_closes(rx):
    s = rx.start(host="127.0.0.1")
    base = s["url"].rsplit("/", 1)[0]
    for _ in range(8):                                    # GETs (a web page's <img>) are refused but never close it
        assert post(s["url"], None, method="GET") == 404
    assert post(base + "/wrong", {"code": CODE}) == 404
    assert post(s["url"], {"code": "not a code"}) == 404
    assert post(s["url"], None, raw=b"{bad json") == 404
    assert post(s["url"], {"code": "PIT1:" + "a" * 60}) == 404     # plain (unencrypted) codes are refused
    assert rx.poll(s["id"])["state"] == "waiting"
    assert post(s["url"], {"code": "x"}) == 404           # the fifth wrong POST closes it
    assert rx.poll(s["id"])["state"] == "closed"
    assert closed(rx, s["url"])


def test_too_large_refused(rx, monkeypatch):
    monkeypatch.setattr(qr_receive, "MAX_BODY", 100)
    s = rx.start(host="127.0.0.1")
    assert post(s["url"], {"code": "PIE1:" + "a" * 200}) == 404
    assert rx.poll(s["id"])["state"] == "waiting"


def test_silent_connection_dropped(rx, monkeypatch):
    monkeypatch.setattr(qr_receive, "IDLE", 0.5)
    s = rx.start(host="127.0.0.1")
    with socket.create_connection(("127.0.0.1", s["port"]), timeout=30) as c:
        c.sendall(b"POST /r/x HTTP/1.1\r\n")              # then nothing: the server must hang up on its own
        assert c.recv(100) == b""
    assert rx.poll(s["id"])["state"] == "waiting"


def test_expires(rx):
    clock = [1000.0]
    s = rx.start(host="127.0.0.1", now=lambda: clock[0])
    clock[0] += qr_receive.TTL + 1
    assert rx.poll(s["id"])["state"] == "expired"
    assert closed(rx, s["url"])


def test_new_address_closes_old_and_wrong_id(rx):
    a = rx.start(host="127.0.0.1")
    b = rx.start(host="127.0.0.1")
    assert a["url"] != b["url"]
    assert closed(rx, a["url"])
    assert rx.poll(a["id"])["state"] == "closed"
    rx.stop("0" * 16)                                     # someone else's id: no effect
    assert rx.poll(b["id"])["state"] == "waiting"
    rx.stop(b["id"])
    assert closed(rx, b["url"])


def test_two_starts_at_once_leave_one_open_address(rx):
    got, go = [], threading.Barrier(2)

    def start():
        go.wait()
        got.append(rx.start(host="127.0.0.1"))
    ts = [threading.Thread(target=start) for _ in range(2)]
    for t in ts:
        t.start()
    for t in ts:
        t.join(10)
    first, last = sorted(got, key=lambda s: rx.poll(s["id"])["state"] == "waiting")
    assert rx.poll(last["id"])["state"] == "waiting"    # the newer one is open, the older one closed
    assert rx.poll(first["id"])["state"] == "closed"
    assert closed(rx, first["url"])
    assert post(last["url"], {"code": CODE}) == 200


def test_home_network_only(monkeypatch):
    ip = lambda *n: ".".join(map(str, n))                # built from numbers: no network address written out in the repo
    for a in (ip(192, 168, 1, 20), ip(10, 0, 0, 5), ip(172, 20, 3, 4)):
        assert qr_receive.home_ip(a)
    for a in (ip(8, 8, 8, 8), ip(100, 100, 1, 1), ip(172, 32, 0, 1), ip(127, 0, 0, 1), ip(169, 254, 1, 1), "nonsense"):
        assert not qr_receive.home_ip(a)


def test_no_network(rx, monkeypatch):
    monkeypatch.setattr(qr_receive, "lan_ips", lambda: [])
    with pytest.raises(RuntimeError):
        rx.start()


def test_api(db, provider, monkeypatch):
    monkeypatch.setattr(qr_receive, "lan_ips", lambda: ["127.0.0.1"])
    c = TestClient(create_app(db, provider, serve_web=False, background=False))
    s = c.post("/api/qr/receive").json()
    try:
        assert c.get(f"/api/qr/receive/{s['id']}").json() == {"state": "waiting", "seen": False}
        assert post(s["url"], {"code": CODE}) == 200
        assert c.get(f"/api/qr/receive/{s['id']}").json() == {"state": "received", "code": CODE, "seen": True}
        assert c.get("/api/qr/receive/nothex").status_code == 422
        assert c.delete(f"/api/qr/receive/{s['id']}").json() == {"ok": True}
    finally:
        qr_receive.RECEIVER.stop(wait=True)
        qr_receive.RECEIVER.settle()
    monkeypatch.setattr(qr_receive, "lan_ips", lambda: [])
    assert c.post("/api/qr/receive").status_code == 400


def test_fixed_port_kept_across_new_codes(rx):
    a = rx.start(host="127.0.0.1")                       # take any free port, then ask for it as the fixed one
    p = a["port"]
    b = rx.start(host="127.0.0.1", port=p)               # "New code": the old address lets go first, the port stays
    assert b["port"] == p and b["fixed"] and f":{p}/r/" in b["url"]
    c = rx.start(host="127.0.0.1", port=p)
    assert c["port"] == p and c["fixed"]
    assert post(c["url"], {"code": CODE}) == 200


def test_busy_fixed_port_falls_back(rx):
    with socket.socket() as other:
        other.bind(("127.0.0.1", 0))
        other.listen()
        p = other.getsockname()[1]
        s = rx.start(host="127.0.0.1", port=p)
        assert s["port"] != p and not s["fixed"]
        assert post(s["url"], {"code": CODE}) == 200


def test_vpn_and_docker_addresses_go_last(monkeypatch):
    ip = lambda *n: ".".join(map(str, n))
    vpn, dock, wifi, lan = ip(10, 8, 0, 2), ip(172, 17, 0, 1), ip(192, 168, 1, 20), ip(10, 0, 0, 7)
    monkeypatch.setattr(qr_receive, "_route_ip", lambda: vpn)        # a VPN is on: the internet goes through it
    monkeypatch.setattr(qr_receive, "_interfaces", lambda: [("lo", "127.0.0.1"), ("tun0", vpn), ("docker0", dock), ("wlan0", wifi)])
    assert qr_receive.lan_ips() == [wifi, vpn, dock] and qr_receive.lan_ip() == wifi
    monkeypatch.setattr(qr_receive, "_route_ip", lambda: lan)
    monkeypatch.setattr(qr_receive, "_interfaces", lambda: [])       # no list on this system: the route's address alone
    assert qr_receive.lan_ips() == [lan]
    monkeypatch.setattr(qr_receive, "_route_ip", lambda: ip(8, 8, 8, 8))
    assert qr_receive.lan_ips() == []


def test_window_learns_that_something_arrived(rx):
    s = rx.start(host="127.0.0.1")
    assert rx.poll(s["id"])["seen"] is False
    assert post(s["url"], {"code": "nonsense"}) == 404
    assert rx.poll(s["id"]) == {"state": "waiting", "seen": True}


def test_api_picks_only_this_pcs_addresses(db, provider, monkeypatch):
    monkeypatch.setattr(qr_receive, "lan_ips", lambda: ["127.0.0.1"])
    c = TestClient(create_app(db, provider, serve_web=False, background=False))
    try:
        assert c.post("/api/qr/receive", json={"host": "127.0.0.1"}).json()["host"] == "127.0.0.1"
        assert c.post("/api/qr/receive", json={"host": "0.0.0.0"}).status_code == 400
    finally:
        qr_receive.RECEIVER.stop(wait=True)
        qr_receive.RECEIVER.settle()
    docker = TestClient(create_app(db, provider, serve_web=False, background=False, clients=frozenset({"testclient"})))
    r = docker.post("/api/qr/receive")
    assert r.status_code == 400 and "Docker" in r.json()["detail"]
