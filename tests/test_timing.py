"""Time-of-day page: bars -> full days -> packages/intraday_timing, offline."""
import numpy as np
from fastapi.testclient import TestClient

from invest import timing
from invest.app import create_app


def fake_bars(days=30, slots=13, half_day=5, today_bars=4, seed=1):
    rng = np.random.default_rng(seed)
    b = {k: [] for k in ("t", "minute", "date", "o", "h", "l", "c")}
    t0 = 1_790_000_000
    for d in range(days + 1):
        n = today_bars if d == days else 7 if d == half_day else slots
        p = 100.0
        for s in range(n):
            q = p * (1 + rng.normal(0, 0.003))
            b["t"].append(t0 + d * 86400 + s * 1800); b["minute"].append(570 + 30 * s); b["date"].append(f"2026-09-{d + 1:02d}" if d < 30 else "2026-10-01")
            b["o"].append(p); b["c"].append(q); b["h"].append(max(p, q) * 1.001); b["l"].append(min(p, q) * 0.999)
            p = q
    b["close_min"] = 960
    b["tz"] = "America/New_York"
    return b


def test_to_days_drops_half_days_and_keeps_today():
    b = fake_bars()
    d = timing.to_days(b, 30, now=b["t"][-1] + 60)
    assert len(d["dates"]) == 29 and d["dropped_days"] == 1            # the 7-bar half day is out
    assert d["today"]["date"] == "2026-10-01" and len(d["today"]["open"]) == 4
    assert d["slot_starts"][0] == 570 and len(d["slot_starts"]) == 13 and d["close_min"] == 960
    # an odd "right now" bar after the grid bars is ignored
    b["t"].append(b["t"][-1] + 400); b["minute"].append(697); b["date"].append("2026-10-01")
    for k in "ohlc":
        b[k].append(100.0)
    assert len(timing.to_days(b, 30, now=b["t"][-1] + 60)["today"]["open"]) == 4


def test_timing_endpoint_and_tool(db, provider, monkeypatch, tmp_path):
    monkeypatch.setattr(timing, "fetch_bars", lambda t, v: fake_bars())
    rng = np.random.default_rng(3)
    closes = 100 * np.exp(np.cumsum(rng.normal(0.001, 0.01, 300)))
    monkeypatch.setattr(timing, "fetch_daily", lambda t: {"dates": [f"2025-{1 + i // 28:02d}-{1 + i % 28:02d}" for i in range(300)],
                                                          "open": (closes * 0.999).tolist(), "close": closes.tolist()})
    monkeypatch.setattr(timing.time, "time", lambda: fake_bars()["t"][-1] + 60)
    timing._cache.clear(); timing._daily.clear()
    c = TestClient(create_app(db=db, provider=provider, serve_web=False, background=False))
    r = c.get("/api/timing/aapl?view=30m").json()
    assert r["ticker"] == "AAPL" and r["days"] == 29 and r["n_slots"] == 13 and len(r["slots"]) == 13
    assert r["verdict"]["level"] in ("none", "weak", "tendency") and 0 < r["most_common"]["share"] <= 1
    assert r["most_common"]["minutes"] == 120 and r["today"]["bars"] == 4
    assert r["overnight"]["nights"] == 299 and r["overnight"]["level"] in ("none", "weak", "tendency")
    assert c.get("/api/timing/AAPL?view=2m").status_code == 400
    from invest.tools.__main__ import cmd_timing
    out = cmd_timing("AAPL", "30m")
    assert out["plain"] and out["verdict"]["level"] == r["verdict"]["level"] and "slots" not in out and out["close_vs_next_open"]["nights"] == 299
