"""The local server only answers its own page on this computer."""
from fastapi.testclient import TestClient

from invest.app import create_app


def _client(tmp_path, **kw):
    from invest.db import DB
    return TestClient(create_app(db=DB(tmp_path / "t.db"), serve_web=False, background=False, **kw))


def test_local_mode_rejects_other_hosts_and_cross_site_requests(tmp_path):
    c = _client(tmp_path)
    assert c.get("/api/health").status_code == 200
    assert "data_dir" not in c.get("/api/health").json()                      # no local path in answers
    # DNS rebinding: a page whose domain points at 127.0.0.1 sends its own name as Host
    assert c.get("/api/settings", headers={"Host": "attacker.example:8765"}).status_code == 403
    # a cross-site page calling the API (fetch or <img>)
    assert c.get("/api/settings", headers={"Origin": "https://attacker.example"}).status_code == 403
    assert c.get("/api/insiders/defaults", headers={"Sec-Fetch-Site": "cross-site"}).status_code == 403
    assert c.patch("/api/settings", json={"base_currency": "EUR"}, headers={"Origin": "null"}).status_code == 403
    # the app's own page, and the dev server on another local port
    assert c.get("/api/settings", headers={"Host": "127.0.0.1:8765", "Origin": "http://127.0.0.1:8765"}).status_code == 200
    assert c.get("/api/settings", headers={"Host": "localhost:8765", "Origin": "http://localhost:5173", "Sec-Fetch-Site": "same-site"}).status_code == 200
    assert c.get("/api/settings", headers={"Host": "[::1]:8765"}).status_code == 200


def test_token_mode_still_needs_the_token(tmp_path):
    c = _client(tmp_path, api_token="secret-token")
    assert c.get("/api/health").status_code == 401
    assert c.get("/api/health", headers={"X-Invest-Token": "secret-token", "Host": "my-pc.example:8765"}).status_code == 200


def test_container_mode_answers_only_this_computer(tmp_path):
    """Docker (`serve --container`): the host's own requests arrive from the container's gateway; a request routed to
    the container from another machine keeps its own address and is refused, page and API, whatever Host it sends."""
    from invest.app import container_clients
    route = tmp_path / "route"
    route.write_text("Iface\tDestination\tGateway\tFlags\n"
                     "eth0\t00000000\t010011AC\t0003\n"          # default route via 172.17.0.1 (little-endian hex)
                     "eth0\t000011AC\t00000000\t0001\n", encoding="utf-8")
    clients = container_clients(str(route))
    assert clients == {"127.0.0.1", "::1", "172.17.0.1"}
    assert container_clients(str(tmp_path / "missing")) == {"127.0.0.1", "::1"}
    from invest.db import DB
    app = create_app(db=DB(tmp_path / "t.db"), serve_web=False, background=False, clients=clients)
    host = TestClient(app, client=("172.17.0.1", 50000))
    assert host.get("/api/health").status_code == 200
    assert host.get("/api/settings", headers={"Host": "127.0.0.1:8765"}).status_code == 200
    other = TestClient(app, client=("203.0.113.20", 50000))
    r = other.get("/api/settings", headers={"Host": "127.0.0.1:8765"})
    assert r.status_code == 403 and "this computer" in r.json()["detail"]
    assert other.get("/").status_code == 403
    # the browser checks still hold for the host's own requests
    assert host.get("/api/settings", headers={"Host": "attacker.example:8765"}).status_code == 403
