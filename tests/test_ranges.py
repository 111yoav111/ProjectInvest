import datetime as dt

import pytest

from invest import ranges


def test_typed_ranges_and_fixed_buttons():
    assert [ranges.parse(r) for r in ("18M", "2Y", "6W", "90D", "abc", "0D", "60Y")] == [548, 731, 42, 90, None, None, None]
    assert ranges.normalize("18 m") == "18M" and ranges.normalize("ytd") == "YTD"
    today = dt.date(2026, 11, 20)
    fixed = {"1Y": 366, "YTD": None}
    assert ranges.start_date("1Y", fixed, today) == dt.date(2025, 11, 19)
    assert ranges.start_date("YTD", fixed, today) == dt.date(2026, 1, 1)
    assert ranges.start_date("18m", fixed, today) == today - dt.timedelta(days=548)
    with pytest.raises(ValueError):
        ranges.start_date("forever", fixed, today)
    assert ranges.fetch_for(90) == ("3mo", "1d") and ranges.fetch_for(548) == ("2y", "1d") and ranges.fetch_for(4000) == ("max", "1mo")


def test_history_accepts_a_typed_range(tmp_path):
    from fastapi.testclient import TestClient
    from invest.app import create_app
    from invest.db import DB
    c = TestClient(create_app(db=DB(tmp_path / "t.db"), serve_web=False, background=False))
    assert c.get("/api/history?range=18m&mode=current").status_code == 200
    assert c.get("/api/history?range=forever").status_code == 400


def test_history_falls_back_to_the_direct_route(monkeypatch):
    """When the bulk download gives nothing (Yahoo refusing that endpoint), each ticker is asked for on its own."""
    import pandas as pd
    import yfinance as yf
    from invest import prices, yahoo_direct
    monkeypatch.setattr(yf, "download", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("blocked")))
    ts = [int(pd.Timestamp(d).timestamp()) for d in ("2026-01-05", "2026-01-06", "2026-01-07")]
    monkeypatch.setattr(yahoo_direct, "chart", lambda t, rng="1d", interval="1d", prepost=False, period1=None, period2=None: {
        "meta": {"gmtoffset": 0}, "timestamp": ts, "indicators": {"quote": [{"close": [10.0, None, 12.0]}]}})
    p = prices.YFinanceProvider()
    monkeypatch.setitem(p._cur_cache, "AAA", "USD")
    df = p.history(["AAA"], "2026-01-06")
    assert list(df["AAA"].dropna()) == [12.0] and str(df.index[-1].date()) == "2026-01-07"


def test_long_series_are_thinned_but_keep_the_last_day():
    from invest.portfolio import MAX_POINTS, thin
    pts = [{"date": str(i), "value": float(i)} for i in range(10097)]
    out = thin(pts)
    assert len(out) <= MAX_POINTS + 1 and out[0] is pts[0] and out[-1] is pts[-1]
    assert thin(pts[:200]) == pts[:200]
