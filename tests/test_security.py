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
