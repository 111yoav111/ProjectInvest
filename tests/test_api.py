import pytest
from fastapi.testclient import TestClient

from invest.app import create_app


@pytest.fixture
def client(db, provider):
    return TestClient(create_app(db, provider, serve_web=False, background=False))


def test_holdings_flow(client):
    assert client.post("/api/holdings", json={"mode": "shares", "ticker": "AAPL", "shares": 3, "avg_cost": 100}).status_code == 200
    assert client.post("/api/holdings", json={"mode": "amount", "ticker": "NVDA", "amount": 1000}).status_code == 200
    assert client.put("/api/cash", json={"currency": "USD", "amount": 400}).status_code == 200
    s = client.get("/api/portfolio").json()
    assert s["total_value"] == pytest.approx(600 + 1000 + 400)
    assert [h["ticker"] for h in s["holdings"]] == ["NVDA", "AAPL"]
    assert client.delete("/api/holdings/NVDA").json()["deleted"] == 1


def test_validation_errors_are_400(client):
    r = client.post("/api/holdings", json={"mode": "shares", "ticker": "NOPE", "shares": 1})
    assert r.status_code == 400 and "No price" in r.json()["detail"]
    assert client.post("/api/holdings", json={"mode": "shares", "ticker": "AAPL"}).status_code == 400
    assert client.post("/api/transactions", json={"ticker": "AAPL", "side": "sell", "shares": 1, "price": 1}).status_code == 400
    assert client.get("/api/history?range=forever").status_code == 400
    assert client.get("/api/history?range=7Y").status_code == 200          # a typed span


def test_trades_endpoints(client):
    r = client.post("/api/transactions", json={"ticker": "AAPL", "side": "buy", "shares": 2, "price": 150, "date": "2026-01-02"})
    tid = r.json()["id"]
    assert client.get("/api/transactions?ticker=AAPL").json()[0]["id"] == tid
    assert client.delete(f"/api/transactions/{tid}").status_code == 200


def test_settings_profile_starts_unconfigured(client):
    s = client.get("/api/settings").json()
    assert s["profile"]["configured"] is False and s["profile"]["risk_tolerance"] is None
    s = client.patch("/api/settings", json={"profile": {"risk_tolerance": "medium", "configured": True},
                                            "base_currency": "ils"}).json()
    assert s["profile"]["risk_tolerance"] == "medium" and s["base_currency"] == "ILS"
    assert s["layout"]["show_table"] is True        # untouched defaults survive a patch
    assert client.patch("/api/settings", json={"refresh_seconds": 1}).status_code == 400
    assert client.patch("/api/settings", json={"bogus": 1}).status_code == 400


def test_reports_roundtrip(client):
    body = {"summary": "NVDA: strong data, crowded trade.", "tickers": ["NVDA"],
            "sections": [{"id": "insiders", "title": "Insiders", "signal": "bearish",
                          "points": ["CFO sold 10k shares"], "sources": [{"title": "SEC", "url": "https://sec.gov"}]}]}
    rid = client.post("/api/reports", json={"title": "NVDA check", "tickers": ["nvda"], "body": body}).json()["id"]
    lst = client.get("/api/reports?ticker=NVDA").json()
    assert lst[0]["id"] == rid and lst[0]["summary"].startswith("NVDA")
    assert client.get(f"/api/reports/{rid}").json()["body"]["sections"][0]["signal"] == "bearish"
    bad = dict(body, sections=[{"title": "x", "signal": "moon"}])
    assert client.post("/api/reports", json={"title": "x", "body": bad}).status_code == 400


def test_watchlist_and_lookup(client):
    assert client.post("/api/watchlist", json={"ticker": "nvda"}).json()["ticker"] == "NVDA"
    w = client.get("/api/watchlist").json()
    assert w[0]["ticker"] == "NVDA" and w[0]["quote"]["price"] == 100
    assert client.get("/api/lookup?q=apple").json()[0]["ticker"] == "AAPL"


def test_app_starts_with_background_jobs(db, provider):
    # Runs the real lifespan (scheduler task start/stop); catches startup API breakage.
    with TestClient(create_app(db, provider, serve_web=False)) as c:
        assert c.get("/api/health").json()["ok"] is True


def test_token_protects_api_and_allows_app_origin(db, provider):
    c = TestClient(create_app(db, provider, serve_web=False, background=False, api_token="s3cret-token"))
    assert c.get("/api/portfolio").status_code == 401
    assert c.get("/api/portfolio", headers={"X-Invest-Token": "wrong"}).status_code == 401
    assert c.get("/api/portfolio", headers={"X-Invest-Token": "s3cret-token"}).status_code == 200
    pre = c.options("/api/portfolio", headers={"Origin": "https://localhost", "Access-Control-Request-Method": "GET",
                                               "Access-Control-Request-Headers": "x-invest-token"})
    assert pre.status_code == 200 and pre.headers["access-control-allow-origin"] == "https://localhost"
    evil = c.options("/api/portfolio", headers={"Origin": "https://evil.example", "Access-Control-Request-Method": "GET"})
    assert evil.headers.get("access-control-allow-origin") is None


def test_serve_refuses_network_without_token(capsys, monkeypatch):
    from invest.__main__ import main
    monkeypatch.delenv("INVEST_API_TOKEN", raising=False)
    assert main(["serve", "--host", "0.0.0.0"]) == 2
    assert "--token" in capsys.readouterr().err


def test_serve_container_listens_on_the_container_only_for_this_computer(monkeypatch, capsys):
    import uvicorn
    from invest.__main__ import main
    monkeypatch.delenv("INVEST_API_TOKEN", raising=False)
    from invest import app as app_mod
    seen = {}
    monkeypatch.setattr(app_mod, "create_app", lambda **kw: seen.update(kw) or "app")     # no real server or data folder
    monkeypatch.setattr(uvicorn, "run", lambda app, **kw: seen.update(kw))
    assert main(["serve", "--container", "--port", "8799"]) == 0
    assert seen["host"] == "0.0.0.0" and seen["port"] == 8799
    assert seen["api_token"] is None and {"127.0.0.1", "::1"} <= seen["clients"]
    assert "answers only" in capsys.readouterr().out


def test_stock_page_endpoints(client, monkeypatch):
    from invest import stock
    seen = {}
    monkeypatch.setattr(stock, "detail", lambda t, cache: seen.setdefault("d", {"ticker": t, "quote": {"price": 1}, "news": []}))
    monkeypatch.setattr(stock, "series", lambda t, r: {"range": r, "currency": "USD", "prev_close": None, "points": [{"t": 1, "p": 2}]})
    assert client.get("/api/stock/aapl").json()["ticker"] == "AAPL"
    assert client.get("/api/stock/AAPL/series?range=1y").json()["range"] == "1Y"
    assert client.get("/api/stock/AA PL").status_code == 400
    monkeypatch.setattr(stock, "series", lambda t, r: (_ for _ in ()).throw(ValueError("range must be one of")))
    assert client.get("/api/stock/AAPL/series?range=forever").status_code == 400


def test_ext_from_info():
    from invest.stock import ext_from_info
    assert ext_from_info({"marketState": "PRE", "preMarketPrice": 101, "preMarketTime": 5}, 100, 1)["session"] == "pre"
    post = ext_from_info({"marketState": "CLOSED", "postMarketPrice": 99}, 100, 1)
    assert post["session"] == "post" and abs(post["change_pct"] + 0.01) < 1e-12
    assert ext_from_info({"marketState": "REGULAR", "postMarketPrice": 99}, 100, 1) is None
    assert ext_from_info({"marketState": "PRE", "preMarketPrice": 13300}, 130, 100)["price"] == 133   # agorot


def test_sector_table_is_consistent():
    from invest import sector
    t = sector.table()
    assert t["benchmark"] == "SPY"
    for name, cfg in t["sectors"].items():
        assert cfg["etf"] and cfg["leaders"] and len(set(cfg["leaders"])) == len(cfg["leaders"]), name


def test_sector_member_stats():
    import numpy as np
    import pandas as pd
    from invest.sector import member_stats
    px = pd.Series(np.linspace(100, 200, 300))
    s = member_stats(px)
    assert abs(s["ret_1y"] - (200 / px.iloc[-253] - 1)) < 1e-9 and s["change_pct"] > 0 and s["volatility"] is not None
    assert member_stats(pd.Series([5.0]))["change_pct"] is None


def test_sector_endpoint_passes_my_holdings(client, monkeypatch):
    from invest import sector
    client.post("/api/holdings", json={"mode": "shares", "ticker": "AAPL", "shares": 1, "avg_cost": 1})
    got = {}
    monkeypatch.setattr(sector, "detail", lambda n, c, mine: got.update(n=n, mine=mine) or {"sector": n, "members": [], "news": []})
    assert client.get("/api/sector/Technology").json()["sector"] == "Technology"
    assert got == {"n": "Technology", "mine": ["AAPL"]}


def test_technicals_same_rules_as_phone():
    from invest.stock import technicals
    up = [100 + i for i in range(260)]
    t = technicals(up)
    assert t["trend"] == "up" and t["rsi14"] == 100.0 and t["vs_sma50"] > 0 and t["vs_sma200"] > t["vs_sma50"]
    down = list(reversed(up))
    assert technicals(down)["trend"] == "down" and technicals(down)["rsi14"] < 1
    assert technicals(up[:20])["sma50"] is None
