"""The local server's own defences: who may call the API, what a request may send, and what answers carry."""
import os
import stat

import pytest
from fastapi.testclient import TestClient

from invest import app as app_mod
from invest.app import MAX_BODY, create_app

TOKEN = "a-long-enough-test-token"


def _client(db, provider, **kw):
    return TestClient(create_app(db, provider, serve_web=False, background=False, **kw))


@pytest.fixture
def client(db, provider):
    return _client(db, provider)


# ---------------------------------------------------------------- who may call (local mode)
def test_other_local_programs_pages_are_refused(client):
    # a page served by another program on this computer (same-site, other port) is not this app
    assert client.get("/api/settings", headers={"Host": "127.0.0.1:8765", "Origin": "http://127.0.0.1:3000"}).status_code == 403
    assert client.post("/api/chats/abc/stop", headers={"Host": "localhost:8765", "Origin": "http://localhost:8888"}).status_code == 403
    # <img src> from such a page sends no Origin, only Sec-Fetch-Site: same-site
    assert client.get("/api/portfolio", headers={"Host": "127.0.0.1:8765", "Sec-Fetch-Site": "same-site"}).status_code == 403
    # an Origin that is not a web page's
    assert client.get("/api/settings", headers={"Host": "127.0.0.1:8765", "Origin": "file://127.0.0.1"}).status_code == 403
    # the app's own page, the dev server (vite forwards the page's Host) and programs without a page still work
    own = {"Host": "127.0.0.1:8765", "Origin": "http://127.0.0.1:8765", "Sec-Fetch-Site": "same-origin"}
    assert client.get("/api/settings", headers=own).status_code == 200
    assert client.get("/api/settings", headers={"Host": "127.0.0.1:5173", "Origin": "http://127.0.0.1:5173"}).status_code == 200
    assert client.get("/api/settings", headers={"Host": "127.0.0.1:8765"}).status_code == 200
    assert client.get("/api/settings", headers={"Host": "127.0.0.1:8765", "Sec-Fetch-Site": "none"}).status_code == 200


def test_rebinding_host_is_refused_even_with_a_local_origin(client):
    assert client.get("/api/portfolio", headers={"Host": "evil.example", "Origin": "http://127.0.0.1:8765"}).status_code == 403


# ---------------------------------------------------------------- what a write may send
def test_form_and_text_posts_are_refused(client):
    # what a cross-site <form> or a no-preflight fetch can send
    r = client.post("/api/chats/abc/stop", content="x=1", headers={"Content-Type": "application/x-www-form-urlencoded"})
    assert r.status_code == 415
    assert client.post("/api/watchlist", content='{"ticker":"AAPL"}', headers={"Content-Type": "text/plain"}).status_code == 415
    assert client.patch("/api/settings", content="{}", headers={"Content-Type": "multipart/form-data; boundary=x"}).status_code == 415
    # JSON, and writes without a body (stop, delete), still work
    assert client.post("/api/watchlist", json={"ticker": "AAPL"}).status_code == 200
    assert client.post("/api/chats/abc/stop").status_code == 200
    assert client.delete("/api/watchlist/AAPL").status_code == 200


def test_oversized_body_and_query_are_refused(client):
    big = '{"title":"t","body":{"x":"' + "a" * (MAX_BODY + 10) + '"}}'
    assert client.post("/api/reports", content=big, headers={"Content-Type": "application/json"}).status_code == 413
    assert client.get("/api/lookup", params={"q": "a" * 5000}).status_code == 414


def test_numbers_must_be_finite_and_texts_short(client, db):
    for bad in ("NaN", "Infinity", "-Infinity"):
        r = client.put("/api/cash", content='{"currency":"USD","amount":%s}' % bad, headers={"Content-Type": "application/json"})
        assert r.status_code == 422, bad
    r = client.post("/api/transactions", content='{"ticker":"AAPL","side":"buy","shares":Infinity,"price":1}',
                    headers={"Content-Type": "application/json"})
    assert r.status_code == 422
    assert client.post("/api/watchlist", json={"ticker": "A" * 25}).status_code == 422
    assert client.post("/api/watchlist", json={"ticker": "AAPL", "note": "n" * 1001}).status_code == 422
    assert client.post("/api/reports", json={"title": "t" * 301, "body": {}}).status_code == 422
    assert client.get("/api/reports", params={"limit": 10_000}).status_code == 422
    assert client.get("/api/quotes", params={"tickers": "AAPL,../../x"}).status_code == 400
    assert db.all("SELECT * FROM cash") == []


def test_ai_read_takes_only_official_https_links(client):
    assert client.post("/api/insiders/ai-read", json={"url": "http://169.254.169.254/latest.pdf"}).status_code == 400
    assert client.post("/api/insiders/ai-read", json={"url": "file:///etc/passwd"}).status_code == 400
    assert client.post("/api/insiders/ai-read", json={"url": "https://x/" + "a" * 700}).status_code == 422
    # an https link the app did not list is refused too (service.ai_read_report)
    assert client.post("/api/insiders/ai-read", json={"url": "https://attacker.example/r.pdf"}).status_code == 400


# ---------------------------------------------------------------- answers
def test_security_headers_on_api_answers_and_refusals(client):
    for r in (client.get("/api/health"), client.get("/api/health", headers={"Host": "evil.example"})):
        h = r.headers
        assert h["x-content-type-options"] == "nosniff" and h["x-frame-options"] == "DENY"
        assert h["referrer-policy"] == "no-referrer" and h["cache-control"] == "no-store"
        assert h["cross-origin-resource-policy"] == "same-origin"
        # the camera only for the app's own page (Import > Scan QR code); no other site, no microphone or location
        assert h["permissions-policy"].startswith("camera=(self), microphone=(), geolocation=()")
        assert "frame-ancestors 'none'" in h["content-security-policy"]


def test_page_csp_allows_only_its_own_files(db, provider, tmp_path, monkeypatch):
    dist = tmp_path / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text("<!doctype html><title>t</title>", encoding="utf-8")
    (dist / "assets" / "a.js").write_text("1", encoding="utf-8")
    (tmp_path / "secret.txt").write_text("private", encoding="utf-8")
    monkeypatch.setattr(app_mod.config, "web_dist", lambda: dist)
    c = TestClient(create_app(db, provider, serve_web=True, background=False))
    r = c.get("/")
    csp = r.headers["content-security-policy"]
    assert "script-src 'self';" in csp and "connect-src 'self'" in csp and "unsafe-eval" not in csp
    assert c.get("/assets/a.js").headers["x-content-type-options"] == "nosniff"
    # no file outside the built app, and an unknown API address is a 404, not the page
    for path in ("/..%2fsecret.txt", "/%2e%2e/secret.txt", "/assets/..%2f..%2fsecret.txt"):
        assert "private" not in c.get(path).text
    r = c.get("/api/nope")
    assert r.status_code == 404 and r.json()["detail"] == "Not found"
    assert "content-security-policy" not in c.get("/api/docs").headers     # the API page loads its CDN scripts


def test_errors_carry_no_stack_trace_or_path(db, provider, monkeypatch):
    c = TestClient(create_app(db, provider, serve_web=False, background=False), raise_server_exceptions=False)
    monkeypatch.setattr(type(provider), "name", property(lambda self: (_ for _ in ()).throw(RuntimeError(f"boom in {__file__}"))),
                        raising=False)
    r = c.get("/api/health")
    assert r.status_code == 500
    assert "Traceback" not in r.text and __file__ not in r.text and "boom" not in r.text
    assert r.json()["detail"].startswith("Internal error")


def test_saved_api_keys_are_never_sent_back(client):
    client.patch("/api/settings", json={"agent": {"keys": {"openai_api": "sk-test-1234567890abcd"}}})
    body = client.get("/api/settings").text
    assert "sk-test-1234567890abcd" not in body and "abcd" in body


# ---------------------------------------------------------------- token mode (phone app over the network)
def test_token_mode_limits_wrong_guesses(db, provider):
    c = _client(db, provider, api_token=TOKEN)
    for _ in range(app_mod.MAX_FAILS):
        r = c.get("/api/health", headers={"X-Invest-Token": "guess"})
        assert r.status_code == 401 and r.headers["x-frame-options"] == "DENY"
    assert c.get("/api/health", headers={"X-Invest-Token": "guess"}).status_code == 429
    assert c.get("/api/health", headers={"X-Invest-Token": TOKEN}).status_code == 429     # until the minute is over


def test_token_mode_cors_only_for_the_app(db, provider):
    c = _client(db, provider, api_token=TOKEN)
    ok = c.get("/api/health", headers={"X-Invest-Token": TOKEN, "Origin": "https://localhost"})
    assert ok.status_code == 200 and ok.headers["access-control-allow-origin"] == "https://localhost"
    assert "access-control-allow-credentials" not in ok.headers
    evil = c.options("/api/settings", headers={"Origin": "https://evil.example", "Access-Control-Request-Method": "PATCH",
                                               "Access-Control-Request-Headers": "x-invest-token,content-type"})
    assert "access-control-allow-origin" not in evil.headers
    # the phone's JSON writes still work with the token
    r = c.post("/api/watchlist", json={"ticker": "AAPL"}, headers={"X-Invest-Token": TOKEN, "Origin": "https://localhost"})
    assert r.status_code == 200


def test_serve_needs_a_long_token_and_honest_client_addresses(monkeypatch, capsys, tmp_path):
    from invest import __main__ as cli
    monkeypatch.setenv("INVEST_DATA_DIR", str(tmp_path))
    monkeypatch.delenv("INVEST_API_TOKEN", raising=False)
    assert cli.main(["serve", "--host", "0.0.0.0", "--token", "short"]) == 2
    assert "too short" in capsys.readouterr().err
    seen = {}
    import uvicorn
    monkeypatch.setattr(uvicorn, "run", lambda app, **kw: seen.update(kw))
    assert cli.main(["serve", "--host", "0.0.0.0", "--token", TOKEN]) == 0
    assert seen["host"] == "0.0.0.0" and seen["proxy_headers"] is False and seen["server_header"] is False
    assert cli.main(["serve"]) == 0 and seen["host"] == "127.0.0.1"


@pytest.mark.skipif(os.name == "nt", reason="POSIX file modes")
def test_database_file_is_private(tmp_path):
    from invest.db import DB
    d = DB(tmp_path / "p.db")
    d.set_json("x", 1)
    for f in tmp_path.iterdir():
        assert stat.S_IMODE(f.stat().st_mode) & 0o077 == 0, f.name
    d.close()
