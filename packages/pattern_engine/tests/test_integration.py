"""Tests for the integration surface: service, agent tool, HTTP API, CLI."""
import json
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor

import numpy as np
import pytest

from pattern_engine import TOOL, PatternService, run_tool
from synthetic import make_store


@pytest.fixture(scope="module")
def saved(tmp_path_factory):
    st = make_store(n_tickers=200, n_days=3000, seed=5)
    path = str(tmp_path_factory.mktemp("data") / "stocks")
    st.save(path)
    full = np.where(~np.isnan(st.log_close).any(axis=1))[0]
    return path, st, str(st.tickers[full[0]])


@pytest.fixture(scope="module")
def svc(saved):
    return PatternService(saved[0]).start()


def _q(st, tk, a=2800, b=2880):
    return dict(ticker=tk, start=str(st.dates[a]), end=str(st.dates[b]))


def test_service_roundtrip_and_types(saved, svc):
    path, st, tk = saved
    full = svc.search(**_q(st, tk))
    json.dumps(full)
    assert full["matches"] and full["stats"]
    small = svc.summary(**_q(st, tk))
    assert len(json.dumps(small)) < len(json.dumps(full)) / 5     # agents get far fewer tokens
    assert small["top_matches"][0]["news_lookup_window"][0] == small["top_matches"][0]["period"][0]


def test_service_rejects_unknown_params(saved, svc):
    with pytest.raises(ValueError, match="Unknown parameter"):
        svc.search(**_q(saved[1], saved[2]), tickr="x")


def test_agent_tool(saved, svc):
    path, st, tk = saved
    assert set(TOOL["input_schema"]["required"]) == {"ticker", "start", "end"}
    out = run_tool(_q(st, tk), service=svc)
    assert "outcomes_by_horizon" in out and len(out["top_matches"]) == 5
    err = run_tool({"ticker": "NOPE", "start": "2000-01-01", "end": "2000-03-01"}, service=svc)
    assert "error" in err                                           # errors returned, not raised


def test_concurrent_searches_and_hot_reload(saved, svc):
    path, st, tk = saved
    full = np.where(~np.isnan(st.log_close).any(axis=1))[0]
    qs = [_q(st, str(st.tickers[full[i]]), 2700, 2780 + i) for i in range(12)]
    with ThreadPoolExecutor(6) as ex:
        futs = [ex.submit(svc.search, **q) for q in qs]
        svc.reload()                                                # swap engine mid-traffic
        res = [f.result() for f in futs]
    assert all(r["matches"] for r in res)


def test_http_api(saved, svc):
    pytest.importorskip("fastapi")
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from pattern_engine.api import create_router
    app = FastAPI(); app.include_router(create_router(svc), prefix="/patterns")
    c = TestClient(app)
    path, st, tk = saved
    assert c.post("/patterns/search", json=_q(st, tk)).status_code == 200
    r = c.post("/patterns/summary", json=_q(st, tk)).json()
    assert "interpretation" in r
    assert c.post("/patterns/search", json={**_q(st, tk), "ticker": "NOPE"}).status_code == 400
    assert c.get("/patterns/health").json()["tickers"] == 200


def test_cli_search(saved):
    path, st, tk = saved
    out = subprocess.run([sys.executable, "-m", "pattern_engine", "search", "--data", path, tk,
                          str(st.dates[2800]), str(st.dates[2880])], capture_output=True, text=True, check=True)
    assert json.loads(out.stdout)["query"]["ticker"] == tk
